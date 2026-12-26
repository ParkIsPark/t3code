import {
  CommandId,
  type EnvironmentId,
  MessageId,
  ThreadId,
  ProjectId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import { THREAD_MOVE_MESSAGE_ID_PATTERN } from "@t3tools/contracts/orchestratorMcp";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2LinkedSender,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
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
import { GetProjectChatPolicy, IsProjectPaused } from "./ProjectRuntimePolicy.ts";
import { PtsProjectMetaService } from "./PtsProjectMetaService.ts";
import { PtsSettingsService } from "./PtsSettingsService.ts";

type Source = Pick<
  OrchestrationV2ThreadShell,
  "id" | "projectId" | "title" | "modelSelection" | "runtimeMode" | "interactionMode"
>;
type MessageSource = Pick<Source, "projectId" | "id" | "title"> & {
  modelSelection: { model: string; instanceId: string };
};
function linkedKey(environmentId: EnvironmentId, threadId: ThreadId) {
  return "linked:" + environmentId.replaceAll("%", "%25").replaceAll(":", "%3A") + ":" + threadId;
}
function linkedSource(sender: OrchestrationV2LinkedSender): MessageSource {
  const key = linkedKey(sender.environmentId, sender.threadId);
  return {
    projectId: ProjectId.make(key),
    id: ThreadId.make(key),
    title: sender.title,
    modelSelection: { instanceId: "linked", model: "Linked agent" },
  };
}
interface Direction {
  sourceProjectId: ProjectId;
  targetProjectId: ProjectId;
  linkedTargetThreadId?: ThreadId;
  createdBy: "agent" | "user";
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
  const paused = yield* IsProjectPaused;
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
  const checkTarget = Effect.fn("PtsProjectChatService.checkTarget")(function* (id: ProjectId) {
    const target = yield* policy(id);
    if (!target.allowCrossProjectChat)
      return yield* fail("Target project has cross-project chat disabled.");
    if (target.paused) return yield* fail("Target project is paused.");
  });
  // The message projection commits first. A cancelled sender may never write its metadata.
  const linkedThreadId = sql`json_extract(m.payload_json,'$.linkedSender.threadId')`;
  const linkedEnvironmentId = sql`json_extract(m.payload_json,'$.linkedSender.environmentId')`;
  const projectedLinkedKey = sql`'linked:'||replace(replace(${linkedEnvironmentId},'%','%25'),':','%3A')||':'||${linkedThreadId}`;
  const sourceId = sql`coalesce(${projectedLinkedKey},c.source_project_id,s.project_id)`;
  const provider = sql`CASE WHEN c.id IS NOT NULL THEN c.sender_provider_instance_id
    WHEN json_extract(m.payload_json,'$.linkedSender.threadId') IS NOT NULL THEN 'linked'
    WHEN json_extract(m.payload_json,'$.createdBy')='agent' THEN coalesce(json_extract(s.payload_json,'$.modelSelection.instanceId'),'agent') END`;
  const projectedMessages = sql`FROM orchestration_v2_projection_threads t JOIN orchestration_v2_projection_messages m ON m.thread_id=t.thread_id
    LEFT JOIN pts_cross_project_messages c ON c.target_thread_id=m.thread_id AND c.message_id=m.message_id
    LEFT JOIN orchestration_v2_projection_threads s ON s.thread_id=json_extract(m.payload_json,'$.senderThreadId')
    LEFT JOIN projection_projects p ON p.project_id=s.project_id
    WHERE t.deleted_at IS NULL AND m.role='user' AND m.message_id NOT LIKE ${THREAD_MOVE_MESSAGE_ID_PATTERN} AND ${sourceId}<>t.project_id`;
  const checkCrossProjectSendAllowed = Effect.fn(
    "PtsProjectChatService.checkCrossProjectSendAllowed",
  )(function* ({
    sourceProjectId: a,
    targetProjectId: b,
    linkedTargetThreadId,
    createdBy,
  }: Direction) {
    if (a === b) return;
    yield* checkTarget(b);
    if (createdBy === "user") return;
    const limit = (yield* settings.get()).pingPongLimit;
    // Repeated progress reports in one direction are a single leg. A user reply ends the chain.
    const legs = yield* sql`
      WITH messages AS (
        SELECT ${sourceId} AS src, ${provider} AS provider, m.created_at AS at,
          CASE WHEN ${linkedThreadId} IS NOT NULL THEN coalesce(c.rowid,m.rowid) ELSE m.rowid END AS ordinal
        ${projectedMessages}
        AND ((t.project_id=${b} AND ${sourceId}=${a}) OR (t.project_id=${a} AND ${sourceId}=${b}))
        UNION ALL
        SELECT ${b},sender_provider_instance_id,created_at,rowid
        FROM pts_cross_project_messages
        WHERE target_project_id=${a} AND source_project_id=${b} AND target_thread_id=${a}
          AND target_project_id LIKE 'linked:%' AND message_id NOT LIKE ${THREAD_MOVE_MESSAGE_ID_PATTERN}
        ${
          linkedTargetThreadId
            ? sql`UNION ALL
          SELECT ${b},NULL,m.created_at,m.rowid
          FROM orchestration_v2_projection_messages m
          WHERE m.thread_id=${linkedTargetThreadId} AND m.role='user'
            AND json_extract(m.payload_json,'$.createdBy')='user'
            AND json_extract(m.payload_json,'$.senderThreadId') IS NULL
            AND json_extract(m.payload_json,'$.linkedSender') IS NULL
            AND m.message_id NOT LIKE ${THREAD_MOVE_MESSAGE_ID_PATTERN}
            AND NOT EXISTS(SELECT 1 FROM pts_cross_project_messages c
              WHERE c.target_thread_id=m.thread_id AND c.message_id=m.message_id)`
            : sql``
        }
      ), pair AS (
        SELECT src,provider,row_number() OVER (ORDER BY at,ordinal) AS n FROM messages
      ), recent AS (
        SELECT src,lag(src) OVER (ORDER BY n) AS prev FROM pair
        WHERE n > (SELECT coalesce(max(n),0) FROM pair WHERE provider IS NULL)
      )
      SELECT 1 FROM recent WHERE src IS NOT prev LIMIT ${2 * limit}`.pipe(
      NodeSqliteClient.readOnly,
    );
    if (legs.length === 2 * limit)
      return yield* fail("Cross-project ping-pong limit reached. Ask the user to confirm.");
  }, Effect.mapError(chatError));

  const recordCrossProjectMessage = Effect.fn("PtsProjectChatService.recordCrossProjectMessage")(
    function* (input: {
      source: MessageSource;
      targetProjectId: ProjectId;
      targetThreadId: ThreadId;
      messageId: MessageId;
      createdBy: "agent" | "user";
      sentAt?: string;
      message: string;
    }) {
      const { source, targetProjectId, targetThreadId, messageId, createdBy, message } = input;
      if (source.projectId === targetProjectId) return;
      const agent = createdBy === "agent";
      const model = agent ? source.modelSelection.model : null;
      const instance = agent ? source.modelSelection.instanceId : null;
      const now = input.sentAt ?? DateTime.formatIso(yield* DateTime.now);
      yield* sql`INSERT OR IGNORE INTO pts_cross_project_messages
      (id,target_project_id,target_thread_id,message_id,source_project_id,source_project_title,source_thread_id,
       source_thread_title,sender_provider_instance_id,sender_model,sender_label,body_preview,created_at)
       VALUES(lower(hex(randomblob(16))),${targetProjectId},${targetThreadId},${messageId},${source.projectId},
       COALESCE((SELECT title FROM projection_projects WHERE project_id=${source.projectId}),''),${source.id},${source.title},
       ${instance},${model},${model ?? "User"},${Array.from(message.trim()).slice(0, 280).join("")},${now})`;
    },
    Effect.mapError(chatError),
  );

  const recordLinkedOutbound = Effect.fn("PtsProjectChatService.recordLinkedOutbound")(
    function* (input: {
      localThreadId: ThreadId;
      sentAt: string;
      environmentId: EnvironmentId;
      targetThreadId: ThreadId;
      messageId: MessageId;
      message: string;
    }) {
      const source = yield* threads.getThreadShell(input.localThreadId);
      if (!source) return yield* fail("Source thread not found.");
      const key = linkedKey(input.environmentId, input.targetThreadId);
      const targetProjectId = ProjectId.make(key);
      yield* withPair(
        targetProjectId,
        source.projectId,
        recordCrossProjectMessage({
          source,
          targetProjectId,
          targetThreadId: ThreadId.make(key),
          sentAt: input.sentAt,
          messageId: input.messageId,
          message: input.message,
          createdBy: "agent",
        }),
      );
    },
    Effect.mapError(chatError),
  );

  const withAgentSend = Effect.fn("PtsProjectChatService.withAgentSend")(function* <A, E, R>(
    input: {
      source: Source | undefined;
      linked: boolean;
      linkedSender: OrchestrationV2LinkedSender | undefined;
      targetProjectId: ProjectId;
      targetThreadId: ThreadId;
      messageId: MessageId;
      message: string;
      commandId: CommandId;
      retryable: boolean;
    },
    dispatch: Effect.Effect<A, E, R>,
  ) {
    const { targetProjectId } = input;
    const source = input.source ?? (input.linkedSender && linkedSource(input.linkedSender));
    if ((!source && !input.linked) || source?.projectId === targetProjectId) return yield* dispatch;
    const guarded = Effect.gen(function* () {
      const replay = input.retryable && (yield* threads.hasAcceptedReceipt(input.commandId));
      if (!replay) {
        if (source)
          yield* checkCrossProjectSendAllowed({
            sourceProjectId: source.projectId,
            targetProjectId,
            ...(input.linkedSender ? { linkedTargetThreadId: input.targetThreadId } : {}),
            createdBy: "agent",
          });
        else yield* checkTarget(targetProjectId);
      }
      const result = yield* dispatch;
      if (source) yield* recordCrossProjectMessage({ ...input, source, createdBy: "agent" });
      return result;
    });
    return yield* source ? withPair(source.projectId, targetProjectId, guarded) : guarded;
  });
  const coordinator = Effect.fn("PtsProjectChatService.coordinator")(
    function* (target: Project, restart: boolean, caller?: Source) {
      const { projectId } = target;
      if (yield* paused(projectId)) return yield* fail("Target project is paused.");
      const current = yield* meta.get(projectId);
      if (!restart && current.coordinatorThreadId)
        return { coordinatorThreadId: current.coordinatorThreadId, meta: current };
      const defaults = server
        ? resolveProjectSettings(yield* server.getSettings, projectId).settings
        : undefined;
      const modelSelection =
        current.options.coordinatorModel ??
        (target.selection ? yield* decodeModel(target.selection) : null) ??
        defaults?.defaultModelSelection ??
        defaults?.fallbackModelSelection;
      if (!modelSelection)
        return yield* fail("Choose a default model for the project coordinator.");
      const id = ThreadId.make("pts-coordinator:" + (yield* uid));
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
      const commandId = CommandId.make("command:" + key);
      if (input.clientRequestId !== undefined) {
        const [prior] = yield* sql<{
          threadId: ThreadId;
          runId: RunId | null;
          text: string | null;
          intent: string | null;
          restarted: number;
        }>`
          WITH original AS (
            SELECT payload_json FROM orchestration_events
            WHERE command_id=${commandId} AND event_type='message.updated'
              AND json_extract(payload_json,'$.id')=${messageId}
            ORDER BY sequence LIMIT 1
          )
          SELECT r.aggregate_id AS threadId,
            coalesce(json_extract(o.payload_json,'$.runId'),m.run_id) AS runId,
            json_extract(coalesce(o.payload_json,m.payload_json),'$.text') AS text,
            CASE WHEN o.payload_json IS NOT NULL THEN (
              SELECT json_extract(payload_json,'$.inputIntent') FROM orchestration_events
              WHERE command_id=${commandId} AND event_type='turn-item.updated'
                AND json_extract(payload_json,'$.messageId')=${messageId}
              ORDER BY sequence LIMIT 1
            ) ELSE (
              SELECT json_extract(payload_json,'$.inputIntent') FROM orchestration_v2_projection_turn_items
              WHERE thread_id=m.thread_id AND run_id=m.run_id AND type='user_message'
                AND json_extract(payload_json,'$.messageId')=m.message_id LIMIT 1
            ) END AS intent,
            EXISTS(SELECT 1 FROM orchestration_events i WHERE i.command_id=r.command_id AND i.event_type='turn-item.updated'
              AND json_extract(i.payload_json,'$.type')='run_interrupt_request'
              AND json_extract(i.payload_json,'$.runId')<>coalesce(json_extract(o.payload_json,'$.runId'),m.run_id)) AS restarted
          FROM orchestration_command_receipts r
          LEFT JOIN original o ON 1
          LEFT JOIN orchestration_v2_projection_messages m ON m.thread_id=r.aggregate_id AND m.message_id=${messageId}
          WHERE r.command_id=${commandId} AND r.status='accepted'`.pipe(NodeSqliteClient.readOnly);
        if (prior) {
          if (!prior.runId) return yield* fail("Original project message no longer available.");
          if (prior.text !== input.message)
            return yield* fail("clientRequestId already used for another message.");
          return {
            targetProjectId,
            threadId: prior.threadId,
            messageId,
            runId: prior.runId,
            delivery: ThreadManagement.sendDelivery(
              input.mode ?? "auto",
              prior.intent,
              prior.restarted === 1,
            ),
          } satisfies PtsProjectSendResult;
        }
      }
      yield* checkCrossProjectSendAllowed({
        sourceProjectId: source.projectId,
        targetProjectId,
        createdBy,
      });
      const agent = createdBy === "agent";
      const { coordinatorThreadId: threadId } = yield* coordinator(
        target,
        false,
        agent ? source : undefined,
      );
      const sent = yield* threads.sendToThread({
        commandId,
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
      return yield* sql<PtsCrossProjectMessage>`SELECT coalesce(c.id,m.message_id) AS id,t.project_id AS targetProjectId,t.thread_id AS targetThreadId,
 m.message_id AS messageId,
 CASE WHEN ${linkedThreadId} IS NOT NULL THEN NULL ELSE coalesce(c.source_project_id,s.project_id) END AS sourceProjectId,
 ${linkedEnvironmentId} AS sourceEnvironmentId,
 CASE WHEN ${linkedThreadId} IS NOT NULL THEN '' ELSE coalesce(c.source_project_title,p.title,'') END AS sourceProjectTitle,
 coalesce(${linkedThreadId},c.source_thread_id,s.thread_id) AS sourceThreadId,
 coalesce(json_extract(m.payload_json,'$.linkedSender.title'),c.source_thread_title,s.title,'') AS sourceThreadTitle,
 ${provider} AS senderProviderInstanceId,
 CASE WHEN c.id IS NOT NULL THEN c.sender_model WHEN json_extract(m.payload_json,'$.createdBy')='agent' THEN json_extract(s.payload_json,'$.modelSelection.model') END AS senderModel,
 coalesce(c.sender_label,CASE WHEN json_extract(m.payload_json,'$.createdBy')='agent' THEN json_extract(s.payload_json,'$.modelSelection.model') END,CASE WHEN ${linkedThreadId} IS NOT NULL THEN 'Linked agent' ELSE 'User' END) AS senderLabel,
 substr(trim(json_extract(m.payload_json,'$.text')),1,280) AS bodyPreview,m.created_at AS createdAt
 ${projectedMessages} AND t.project_id=${projectId}
 ${targetThreadId ? sql`AND t.thread_id=${targetThreadId}` : sql``}
 ORDER BY m.created_at DESC,m.rowid DESC LIMIT ${Math.max(1, Math.min(50, limit ?? 20))}`;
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
    withAgentSend,
    recordLinkedOutbound,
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
