import * as Settings from "./PtsSettingsService.ts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type { PtsThreadScale, PtsWorkScale } from "@t3tools/contracts/pts";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Policy from "./ProjectRuntimePolicy.ts";
import {
  PtsProjectOptions,
  PtsError,
  PtsProjectMeta,
  type PtsPatchProjectMeta,
} from "@t3tools/contracts/pts";
import { setMarkdownTaskChecked } from "@t3tools/shared/markdownTaskEdits";
import { listMarkdownTasks } from "@t3tools/shared/markdownTaskItems";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

type MetaResult = Effect.Effect<PtsProjectMeta, PtsError>;
export class PtsProjectMetaService extends Context.Service<
  PtsProjectMetaService,
  {
    readonly resolveWorktreeMode: (
      projectId: ProjectId,
    ) => Effect.Effect<"branch" | "share", PtsError>;
    readonly getThreadScale: (id: ThreadId) => Effect.Effect<PtsThreadScale, PtsError>;
    readonly setThreadScale: (input: PtsThreadScale) => Effect.Effect<PtsThreadScale, PtsError>;
    readonly get: (projectId: ProjectId) => MetaResult;
    readonly patch: (input: PtsPatchProjectMeta) => MetaResult;
  }
>()("t3/pts/PtsProjectMetaService") {}

const encodeOptions = Schema.encodeEffect(Schema.fromJsonString(PtsProjectOptions));
const files = Schema.fromJsonString(PtsProjectMeta.fields.pinnedFiles);
const artifacts = Schema.fromJsonString(PtsProjectMeta.fields.pinnedArtifacts);
const decodeFiles = Schema.decodeEffect(files);
const decodeArtifacts = Schema.decodeEffect(artifacts);
const encodeFiles = Schema.encodeEffect(files);
const encodeArtifacts = Schema.encodeEffect(artifacts);
const isPtsError = Schema.is(PtsError);
const metaError = (cause: unknown) =>
  isPtsError(cause)
    ? cause
    : new PtsError({ message: "Project metadata operation failed.", cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(Settings.PtsSettingsService));
  const getThreadScale = Effect.fn("PtsProjectMetaService.getThreadScale")(function* (
    threadId: ThreadId,
  ) {
    const [row] = yield* sql<{
      scale: PtsWorkScale | null;
    }>`SELECT o.work_scale AS scale FROM orchestration_v2_projection_threads t LEFT JOIN pts_thread_options o USING(thread_id) WHERE thread_id=${threadId} AND deleted_at IS NULL`;
    if (!row) return yield* new PtsError({ message: "Thread not found." });
    return {
      threadId,
      scale: row.scale ?? (settings ? (yield* settings.get()).defaultScale : ("auto" as const)),
    };
  }, Effect.mapError(metaError));
  const setThreadScale = Effect.fn("PtsProjectMetaService.setThreadScale")(function* (
    input: PtsThreadScale,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql`INSERT INTO pts_thread_options(thread_id,work_scale,updated_at)
 SELECT ${input.threadId},${input.scale},${now}
 WHERE NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${input.threadId} AND deleted_at IS NOT NULL)
 ON CONFLICT(thread_id) DO UPDATE SET work_scale=excluded.work_scale,updated_at=excluded.updated_at RETURNING thread_id`;
    if (!rows.length) return yield* new PtsError({ message: "Thread not found." });
    return input;
  }, Effect.mapError(metaError));
  const notify = yield* Policy.NotifyPtsProjectPolicyChanged;
  const get = Effect.fn("PtsProjectMetaService.get")(function* (projectId: ProjectId) {
    const [row] = yield* sql<{
      coordinatorThreadId: ThreadId | null;
      instructions: string;
      initialGoal: string;
      options: string;
      pinnedFiles: string;
      pinnedArtifacts: string;
      pausedAt: string | null;
    }>`SELECT t.thread_id AS coordinatorThreadId, p.instructions, p.initial_goal AS initialGoal,
        p.options_json AS options,p.pinned_files_json AS pinnedFiles, p.pinned_artifacts_json AS pinnedArtifacts, p.paused_at AS pausedAt
      FROM pts_projects p LEFT JOIN orchestration_v2_projection_threads t
        ON t.thread_id=p.coordinator_thread_id AND t.project_id=p.project_id
        AND t.deleted_at IS NULL AND t.archived_at IS NULL
      WHERE p.project_id=${projectId}`;
    const invalid = (field: string) => () =>
      Effect.logWarning("Ignoring invalid PTS project metadata", { projectId, field }).pipe(
        Effect.as([]),
      );
    return {
      projectId,
      options: row ? yield* Policy.readOptions(row.options) : Policy.defaultOptions,
      coordinatorThreadId: row?.coordinatorThreadId ?? null,
      instructions: row?.instructions ?? "",
      initialGoal: row?.initialGoal ?? "",
      pinnedFiles: row
        ? yield* decodeFiles(row.pinnedFiles).pipe(Effect.catch(invalid("pinnedFiles")))
        : [],
      pinnedArtifacts: row
        ? yield* decodeArtifacts(row.pinnedArtifacts).pipe(Effect.catch(invalid("pinnedArtifacts")))
        : [],
      pausedAt: row?.pausedAt ?? null,
    };
  }, Effect.mapError(metaError));
  const patch = Effect.fn("PtsProjectMetaService.patch")(
    function* (input: PtsPatchProjectMeta) {
      const {
        projectId,
        coordinatorThreadId,
        instructions,
        initialGoal,
        addPinnedFile,
        removePinnedFilePath,
        upsertPinnedArtifact,
        removePinnedArtifactId,
        updatePinnedArtifactContent,
        togglePinnedArtifactTask,
        pausedAt,
      } = input;
      const project =
        yield* sql`SELECT 1 FROM projection_projects WHERE project_id=${projectId} AND deleted_at IS NULL`;
      if (!project.length) return yield* new PtsError({ message: "Project not found." });
      if (coordinatorThreadId != null) {
        const thread = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id=${coordinatorThreadId} AND project_id=${projectId}
          AND deleted_at IS NULL AND archived_at IS NULL`;
        if (!thread.length)
          return yield* new PtsError({ message: "Coordinator thread not found in this project." });
      }
      let { pinnedFiles, pinnedArtifacts } = input;
      const editFiles = addPinnedFile || removePinnedFilePath;
      const editArtifacts =
        upsertPinnedArtifact ||
        removePinnedArtifactId ||
        updatePinnedArtifactContent ||
        togglePinnedArtifactTask;
      let optionsJson: string | undefined;
      if (editFiles || editArtifacts || input.options) {
        const current = yield* get(projectId);
        if (input.options) {
          optionsJson = yield* encodeOptions({
            ...current.options,
            ...input.options,
            notifications: { ...current.options.notifications, ...input.options.notifications },
          });
        }
        if (editFiles) {
          const byPath = new Map(
            (pinnedFiles ?? current.pinnedFiles).map((file) => [file.path, file]),
          );
          if (addPinnedFile)
            byPath.set(addPinnedFile.path, { ...byPath.get(addPinnedFile.path), ...addPinnedFile });
          if (removePinnedFilePath) byPath.delete(removePinnedFilePath);
          pinnedFiles = [...byPath.values()];
        }
        if (editArtifacts) {
          const byId = new Map(
            (pinnedArtifacts ?? current.pinnedArtifacts).map((item) => [item.id, item]),
          );
          if (upsertPinnedArtifact) byId.set(upsertPinnedArtifact.id, upsertPinnedArtifact);
          if (updatePinnedArtifactContent) {
            const { id, content } = updatePinnedArtifactContent;
            const existing = byId.get(id);
            if (existing) byId.set(id, { ...existing, content });
          }
          if (togglePinnedArtifactTask) {
            const { id, markerOffset, checked, expectedLabel } = togglePinnedArtifactTask;
            const existing = byId.get(id);
            const task = existing
              ? listMarkdownTasks(existing.content).find(
                  (item) => item.markerOffset === markerOffset,
                )
              : undefined;
            if (
              existing &&
              task !== undefined &&
              (expectedLabel === undefined || task.label === expectedLabel)
            ) {
              byId.set(id, {
                ...existing,
                content: setMarkdownTaskChecked(existing.content, markerOffset, checked),
              });
            }
          }
          if (removePinnedArtifactId) byId.delete(removePinnedArtifactId);
          pinnedArtifacts = [...byId.values()];
        }
      }
      if (pinnedFiles && pinnedFiles.length > 100)
        return yield* new PtsError({ message: "A project can pin at most 100 files." });
      if (pinnedArtifacts && pinnedArtifacts.length > 50)
        return yield* new PtsError({ message: "A project can pin at most 50 artifacts." });
      const updates = {
        ...(optionsJson === undefined ? {} : { options_json: optionsJson }),
        ...(coordinatorThreadId === undefined
          ? {}
          : { coordinator_thread_id: coordinatorThreadId }),
        ...(instructions === undefined ? {} : { instructions }),
        ...(initialGoal === undefined ? {} : { initial_goal: initialGoal }),
        ...(pinnedFiles === undefined
          ? {}
          : { pinned_files_json: yield* encodeFiles(pinnedFiles) }),
        ...(pinnedArtifacts === undefined
          ? {}
          : { pinned_artifacts_json: yield* encodeArtifacts(pinnedArtifacts) }),
        ...(pausedAt === undefined ? {} : { paused_at: pausedAt }),
      };
      yield* sql`INSERT INTO pts_projects(project_id) VALUES(${projectId}) ON CONFLICT(project_id) DO NOTHING`;
      if (Object.keys(updates).length)
        yield* sql`UPDATE pts_projects SET ${sql.update(updates)} WHERE project_id=${projectId}`;
      return yield* get(projectId);
    },
    sql.withTransaction,
    (effect, input) =>
      input.pausedAt !== undefined || input.options?.autoResumeOnLimitReset !== undefined
        ? Effect.tap(effect, () => notify)
        : effect,
    Effect.mapError(metaError),
  );
  const resolveWorktreeMode = Effect.fn("PtsProjectMetaService.resolveWorktreeMode")(function* (
    projectId: ProjectId,
  ) {
    const mode = (yield* get(projectId)).options.defaultWorktreeMode;
    return mode === "inherit"
      ? settings
        ? (yield* settings.get()).worktree
        : ("share" as const)
      : mode;
  });
  return PtsProjectMetaService.of({
    resolveWorktreeMode,
    get,
    patch,
    getThreadScale,
    setThreadScale,
  });
});
export const layer = Layer.effect(PtsProjectMetaService, make);
