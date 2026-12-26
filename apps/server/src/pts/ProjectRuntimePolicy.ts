import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Settings from "./PtsSettingsService.ts";
import { PtsProjectOptions, type PtsWorkScale } from "@t3tools/contracts/pts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as DueHint from "../scheduling/DueHint.ts";

type Lookup<A> = (projectId: ProjectId) => Effect.Effect<A>;
export interface SessionBudgetInput {
  readonly threadId: ThreadId | null;
  readonly driver: string;
  readonly model: string;
}
export const CheckSessionResourceBudget = Context.Reference<
  (input: SessionBudgetInput) => Effect.Effect<{
    readonly allowed: boolean;
    readonly warnings: ReadonlyArray<string>;
    readonly release?: Effect.Effect<void>;
    readonly settle?: Effect.Effect<void>;
  }>
>("t3/pts/CheckSessionResourceBudget", {
  defaultValue: () => () => Effect.succeed({ allowed: true, warnings: [] }),
});
export const GetProjectTurnContext = Context.Reference<
  (projectId: ProjectId, threadId: ThreadId) => Effect.Effect<string>
>("t3/pts/GetProjectTurnContext", { defaultValue: () => () => Effect.succeed("") });
export const layerTurnContext = Layer.effect(
  GetProjectTurnContext,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const settings = yield* Settings.PtsSettingsService;
    return Effect.fn("ProjectRuntimePolicy.getProjectTurnContext")(
      function* (projectId: ProjectId, threadId: ThreadId) {
        const [row] = yield* sql<{
          instructions: string | null;
          goal: string | null;
          scale: PtsWorkScale | null;
        }>`SELECT p.instructions,p.initial_goal AS goal,o.work_scale AS scale FROM orchestration_v2_projection_threads t LEFT JOIN pts_projects p ON p.project_id=t.project_id LEFT JOIN pts_thread_options o ON o.thread_id=t.thread_id WHERE t.thread_id=${threadId} AND t.project_id=${projectId}`.pipe(
          NodeSqliteClient.readOnly,
        );
        if (!row) return "";
        const scale = row.scale ?? (yield* settings.get()).defaultScale;
        return [
          "<project-context>",
          row.instructions?.trim(),
          row.goal?.trim() ? "Initial goal: " + row.goal.trim() : "",
          "Work scale: " + scale,
          "</project-context>",
        ]
          .filter(Boolean)
          .join("\n");
      },
      Effect.catch(() => Effect.logWarning("Cannot load project context.").pipe(Effect.as(""))),
    );
  }),
);
export const IsProjectPaused = Context.Reference<Lookup<boolean>>("t3/pts/IsProjectPaused", {
  defaultValue: () => () => Effect.succeed(false),
});
export const GetProjectLimitPolicy = Context.Reference<
  Lookup<{ paused: boolean; autoResumeOnLimitReset: boolean | null }>
>("t3/pts/GetProjectLimitPolicy", {
  defaultValue: () => () => Effect.succeed({ paused: false, autoResumeOnLimitReset: null }),
});
export const GetProjectChatPolicy = Context.Reference<
  Lookup<{ paused: boolean; allowCrossProjectChat: boolean }>
>("t3/pts/GetProjectChatPolicy", {
  defaultValue: () => () => Effect.succeed({ paused: false, allowCrossProjectChat: true }),
});
const makeHints = () => ({
  recovery: DueHint.make(),
  tasks: DueHint.make(),
  webhooks: DueHint.make(),
});
export const ProjectDueHints = Context.Reference<ReturnType<typeof makeHints> | undefined>(
  "t3/pts/ProjectDueHints",
  { defaultValue: () => undefined },
);
export const NotifyPtsProjectPolicyChanged = Context.Reference<Effect.Effect<void>>(
  "t3/pts/NotifyPtsProjectPolicyChanged",
  { defaultValue: () => Effect.void },
);

const decode = Schema.decodeEffect(Schema.fromJsonString(PtsProjectOptions));
export const defaultOptions = Schema.decodeSync(PtsProjectOptions)({});
export const readOptions = (json: string) =>
  decode(json).pipe(
    Effect.catch(() =>
      Effect.logWarning("Ignoring invalid PTS project options").pipe(Effect.as(defaultOptions)),
    ),
  );

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const hints = makeHints();
    const lookup = Effect.fn("ProjectRuntimePolicy.lookup")(
      function* (projectId: ProjectId) {
        const [row] = yield* sql<{
          paused_at: string | null;
          options_json: string;
        }>`SELECT paused_at,options_json FROM pts_projects WHERE project_id=${projectId}`.pipe(
          NodeSqliteClient.readOnly,
        );
        const options = row ? yield* readOptions(row.options_json) : defaultOptions;
        return {
          paused: row?.paused_at != null,
          autoResumeOnLimitReset: options.autoResumeOnLimitReset,
          allowCrossProjectChat: options.allowCrossProjectChat,
        };
      },
      Effect.catch((cause) =>
        Effect.logWarning("Could not load project policy", cause).pipe(
          Effect.as({ paused: true, autoResumeOnLimitReset: false, allowCrossProjectChat: false }),
        ),
      ),
    );
    return Context.make(ProjectDueHints, hints).pipe(
      Context.add(
        NotifyPtsProjectPolicyChanged,
        Effect.all([hints.tasks.invalidate, hints.webhooks.invalidate, hints.recovery.invalidate], {
          discard: true,
        }),
      ),
      Context.add(IsProjectPaused, (id: ProjectId) => lookup(id).pipe(Effect.map((p) => p.paused))),
      Context.add(GetProjectLimitPolicy, lookup),
      Context.add(GetProjectChatPolicy, lookup),
    );
  }),
);
