import { CommandId, MessageId, ThreadId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  PtsError,
  type PtsCrossProjectMessage,
  type PtsListCrossProjectMessages,
  type PtsProjectSendInput,
  type PtsProjectSendResult,
  type PtsProjectUsageSummary,
  type PtsRestartCoordinator,
  type PtsSendCrossProjectMessage,
} from "@t3tools/contracts/pts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { DispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { GetProjectChatPolicy } from "./ProjectRuntimePolicy.ts";
import { PtsProjectMetaService } from "./PtsProjectMetaService.ts";
import { PtsSettingsService } from "./PtsSettingsService.ts";

type Source = Pick<
  OrchestrationV2ThreadShell,
  "id" | "projectId" | "title" | "modelSelection" | "runtimeMode" | "interactionMode"
>;
interface Direction {
  sourceProjectId: ProjectId;
  targetProjectId: ProjectId;
  createdBy: "agent" | "user";
  messageId?: MessageId;
}
interface Project {
  projectId: ProjectId;
  title: string;
  selection: string | null;
}
const fail = (message: string) => new PtsError({ message });
const isPtsError = Schema.is(PtsError);
const chatError = (cause: unknown) =>
  isPtsError(cause) ? cause : new PtsError({ message: "Project chat operation failed.", cause });
const decodeModel = Schema.decodeEffect(Schema.fromJsonString(ModelSelection));
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* PtsSettingsService;
  const meta = yield* PtsProjectMetaService;
  const server = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const policy = yield* GetProjectChatPolicy;
  const coordinators = yield* KeyedLock.make<ProjectId>();
  const pairs = yield* KeyedLock.make<string>();
  const withPair = <A, E, R>(a: ProjectId, b: ProjectId, effect: Effect.Effect<A, E, R>) =>
    pairs.withLock([encodeURIComponent(a), encodeURIComponent(b)].sort().join(":"), effect);
  const uid = sql<{ id: string }>`SELECT lower(hex(randomblob(16))) AS id`.pipe(
    Effect.map((rows) => rows[0]!.id),
  );
  const project = Effect.fn("PtsProjectChatService.project")(function* (
    id?: ProjectId,
    name?: string,
  ) {
    if (!id && !name) return yield* fail("Specify a target project ID or name.");
    const rows =
      yield* sql<Project>`SELECT project_id AS projectId,title,default_model_selection_json AS selection
      FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL
      AND ${id ? sql`project_id=${id}` : sql`title=${name!}`} LIMIT 2`.pipe(
        NodeSqliteClient.readOnly,
      );
    if (!rows[0] || (name && name !== rows[0].title)) return yield* fail("Project not found.");
    if (rows.length > 1) return yield* fail("Ambiguous project name. Specify a project ID.");
    return rows[0];
  });
  const checkCrossProjectSendAllowed = Effect.fn(
    "PtsProjectChatService.checkCrossProjectSendAllowed",
  )(function* ({ sourceProjectId: a, targetProjectId: b, createdBy, messageId }: Direction) {
    if (a === b) return;
    const target = yield* policy(b);
    if (!target.allowCrossProjectChat)
      return yield* fail("Target project has cross-project chat disabled.");
    if (target.paused) return yield* fail("Target project is paused.");
    if (createdBy === "user") return;
    const max = 2 * (yield* settings.get()).pingPongLimit;
    // Only agent messages have a provider. A user reply in either direction resets this pair.
    const recent = yield* sql<{
      provider: string | null;
      messageId: MessageId;
    }>`SELECT sender_provider_instance_id AS provider,message_id AS messageId
      FROM pts_cross_project_messages WHERE (source_project_id=${a} AND target_project_id=${b})
      OR (source_project_id=${b} AND target_project_id=${a})
      ORDER BY created_at DESC,rowid DESC LIMIT ${max}`.pipe(NodeSqliteClient.readOnly);
    if (
      recent.length === max &&
      recent.every((row) => row.provider !== null && row.messageId !== messageId)
    )
      return yield* fail("Cross-project ping-pong limit reached. Ask the user to confirm.");
  }, Effect.mapError(chatError));

  const recordCrossProjectMessage = Effect.fn("PtsProjectChatService.recordCrossProjectMessage")(
    function* (input: {
      source: Source;
      targetProjectId: ProjectId;
      targetThreadId: ThreadId;
      messageId: MessageId;
      createdBy: "agent" | "user";
      message: string;
    }) {
      const { source, targetProjectId, targetThreadId, messageId, createdBy, message } = input;
      if (source.projectId === targetProjectId) return;
      const agent = createdBy === "agent";
      const model = agent ? source.modelSelection.model : null;
      const instance = agent ? source.modelSelection.instanceId : null;
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`INSERT OR IGNORE INTO pts_cross_project_messages
      (id,target_project_id,target_thread_id,message_id,source_project_id,source_project_title,source_thread_id,
       source_thread_title,sender_provider_instance_id,sender_model,sender_label,body_preview,created_at)
       VALUES(lower(hex(randomblob(16))),${targetProjectId},${targetThreadId},${messageId},${source.projectId},
       COALESCE((SELECT title FROM projection_projects WHERE project_id=${source.projectId}),''),${source.id},${source.title},
       ${instance},${model},${model ?? "User"},${Array.from(message.trim()).slice(0, 280).join("")},${now})`;
    },
    Effect.mapError(chatError),
  );

  const coordinator = Effect.fn("PtsProjectChatService.coordinator")(
    function* (target: Project, restart: boolean, caller?: Source) {
      const { projectId } = target;
      const current = yield* meta.get(projectId);
      if (!restart && current.coordinatorThreadId)
        return { coordinatorThreadId: current.coordinatorThreadId, meta: current };
      const [latest] = yield* threads.listProjectThreads({ projectId, includeSubagents: false });
      let id = restart ? undefined : latest?.id;
      if (!id) {
        const defaults = server
          ? resolveProjectSettings(yield* server.getSettings, projectId).settings
          : undefined;
        const modelSelection =
          current.options.coordinatorModel ??
          defaults?.defaultModelSelection ??
          (target.selection ? yield* decodeModel(target.selection) : null) ??
          defaults?.fallbackModelSelection ??
          (latest ? (yield* threads.getThreadShell(latest.id))?.modelSelection : undefined);
        if (!modelSelection)
          return yield* fail("Choose a default model for the project coordinator.");
        id = ThreadId.make("pts-coordinator:" + (yield* uid));
        yield* threads.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:" + id),
          threadId: id,
          projectId,
          title: "Coordinator",
          modelSelection,
          runtimeMode: caller
            ? "approval-required"
            : (defaults?.defaultRuntimeMode ?? "approval-required"),
          interactionMode: caller?.interactionMode ?? "default",
          branch: null,
          worktreePath: null,
          createdBy: caller ? "agent" : "user",
          creationSource: caller ? "mcp" : "web",
        });
      }
      return {
        coordinatorThreadId: id,
        meta: yield* meta.patch({ projectId, coordinatorThreadId: id }),
      };
    },
    (effect, target) => coordinators.withLock(target.projectId, effect),
  );
  const restartCoordinator = Effect.fn("PtsProjectChatService.restartCoordinator")(function* ({
    projectId,
  }: PtsRestartCoordinator) {
    return yield* coordinator(yield* project(projectId), true);
  }, Effect.mapError(chatError));

  const send = Effect.fn("PtsProjectChatService.send")(
    function* (
      source: Source,
      target: Project,
      input: PtsProjectSendInput,
      createdBy: "agent" | "user",
    ) {
      if (!input.message.trim()) return yield* fail("A message is required.");
      const targetProjectId = target.projectId;
      const key = ["pts", source.id, targetProjectId, input.clientRequestId ?? (yield* uid)]
        .map(encodeURIComponent)
        .join(":");
      const messageId = MessageId.make("message:" + key);
      yield* checkCrossProjectSendAllowed({
        sourceProjectId: source.projectId,
        targetProjectId,
        createdBy,
        messageId,
      });
      const agent = createdBy === "agent";
      const { coordinatorThreadId: threadId } = yield* coordinator(
        target,
        false,
        agent ? source : undefined,
      );
      const sent = yield* threads.sendToThread({
        commandId: CommandId.make("command:" + key),
        messageId,
        threadId,
        projectId: targetProjectId,
        text: input.message,
        attachments: [],
        senderThreadId: source.id,
        mode: input.mode ?? "auto",
        createdBy,
        creationSource: agent ? "mcp" : "web",
      });
      if (sent.dispatch.replayed && sent.message.text !== input.message)
        return yield* fail("clientRequestId already used for another message.");
      yield* recordCrossProjectMessage({
        source,
        targetProjectId,
        targetThreadId: threadId,
        messageId,
        createdBy,
        message: input.message,
      });
      return {
        targetProjectId,
        threadId,
        messageId,
        runId: sent.run.id,
        delivery: sent.delivery,
      } satisfies PtsProjectSendResult;
    },
    (effect, source, target) => withPair(source.projectId, target.projectId, effect),
    Effect.mapError(chatError),
  );
  const sendToProject = Effect.fn("PtsProjectChatService.sendToProject")(function* ({
    caller,
    ...input
  }: PtsProjectSendInput & { caller: Source }) {
    const target = yield* project(input.targetProjectId, input.targetProjectName);
    return yield* send(caller, target, input, "agent").pipe(
      Effect.provideService(DispatchModeLimit, {
        runtimeMode: caller.runtimeMode,
        interactionMode: caller.interactionMode,
      }),
    );
  }, Effect.mapError(chatError));
  const sendUserCrossProjectReply = Effect.fn("PtsProjectChatService.sendUserCrossProjectReply")(
    function* (input: PtsSendCrossProjectMessage) {
      const source = yield* threads.getThreadShell(input.sourceThreadId);
      if (
        !source ||
        source.deletedAt !== null ||
        source.archivedAt !== null ||
        source.projectId !== input.sourceProjectId
      )
        return yield* fail("Source thread not found in this project.");
      yield* project(input.sourceProjectId);
      return yield* send(source, yield* project(input.targetProjectId), input, "user");
    },
    Effect.mapError(chatError),
  );
  const listCrossProjectMessages = Effect.fn("PtsProjectChatService.listCrossProjectMessages")(
    function* ({ projectId, targetThreadId, limit }: PtsListCrossProjectMessages) {
      return yield* sql<PtsCrossProjectMessage>`SELECT id,target_project_id AS targetProjectId,target_thread_id AS targetThreadId,
      message_id AS messageId,source_project_id AS sourceProjectId,source_project_title AS sourceProjectTitle,
      source_thread_id AS sourceThreadId,source_thread_title AS sourceThreadTitle,sender_provider_instance_id AS senderProviderInstanceId,
      sender_model AS senderModel,sender_label AS senderLabel,body_preview AS bodyPreview,created_at AS createdAt
      FROM pts_cross_project_messages WHERE target_project_id=${projectId}
      ${targetThreadId ? sql`AND target_thread_id=${targetThreadId}` : sql``}
      ORDER BY created_at DESC,rowid DESC LIMIT ${Math.max(1, Math.min(50, limit ?? 20))}`;
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(chatError),
  );

  const getProjectUsage = Effect.fn("PtsProjectChatService.getProjectUsage")(
    function* (projectId: ProjectId) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* sql<{
        threadId: ThreadId | null;
        title: string;
        updatedAt: string;
        tokens: number;
        projectWeeklyTokens: number;
        totalWeeklyTokens: number;
      }>`
        WITH turns AS (
          SELECT thread_id,
            json_extract(payload_json,'$.turnTokenUsage.inputTokens') AS input,
            json_extract(payload_json,'$.turnTokenUsage.outputTokens') AS output,
            json_extract(payload_json,'$.tokenUsage.usedTokens') AS used,
            json_extract(payload_json,'$.tokenUsage.inputTokens') AS fallback_input,
            json_extract(payload_json,'$.tokenUsage.outputTokens') AS fallback_output
          FROM orchestration_v2_projection_provider_turns
          WHERE julianday(COALESCE(completed_at,started_at)) BETWEEN julianday(${now},'-7 days') AND julianday(${now})
            AND json_valid(payload_json)
        ), usage AS (
          SELECT t.project_id,t.thread_id,
            SUM(CASE WHEN input IS NOT NULL OR output IS NOT NULL
              THEN COALESCE(input,0) + COALESCE(output,0)
              ELSE COALESCE(used,COALESCE(fallback_input,0) + COALESCE(fallback_output,0)) END) AS tokens
          FROM turns JOIN orchestration_v2_projection_threads t USING(thread_id)
          WHERE t.deleted_at IS NULL GROUP BY t.thread_id HAVING tokens>0
        ), totals AS (
          SELECT COALESCE(SUM(tokens),0) AS totalWeeklyTokens,
            COALESCE(SUM(tokens) FILTER (WHERE project_id=${projectId}),0) AS projectWeeklyTokens
          FROM usage
        ), ranked AS (
          SELECT thread_id,tokens FROM usage WHERE project_id=${projectId}
          ORDER BY tokens DESC,thread_id LIMIT 3
        )
        SELECT totals.*,r.thread_id AS threadId,r.tokens,t.title,t.updated_at AS updatedAt
        FROM totals LEFT JOIN ranked r ON 1
        LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
        ORDER BY r.tokens DESC,r.thread_id`;
      const { projectWeeklyTokens, totalWeeklyTokens } = rows[0]!;
      return {
        projectWeeklyTokens,
        totalWeeklyTokens,
        weeklySharePercent: totalWeeklyTokens ? (100 * projectWeeklyTokens) / totalWeeklyTokens : 0,
        topThreads: rows.flatMap(({ threadId, title, tokens, updatedAt }) =>
          threadId === null ? [] : [{ threadId, title, tokens, updatedAt }],
        ),
      } satisfies PtsProjectUsageSummary;
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(chatError),
  );
  return {
    checkCrossProjectSendAllowed,
    recordCrossProjectMessage,
    withPair,
    sendToProject,
    sendUserCrossProjectReply,
    restartCoordinator,
    listCrossProjectMessages,
    getProjectUsage,
  };
});

export class PtsProjectChatService extends Context.Service<
  PtsProjectChatService,
  Effect.Success<typeof make>
>()("t3/pts/PtsProjectChatService") {}
export const layer = Layer.effect(PtsProjectChatService, make);
