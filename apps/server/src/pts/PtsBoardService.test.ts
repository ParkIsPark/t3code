import { PtsProjectChatService } from "./PtsProjectChatService.ts";
import * as Policy from "./ProjectRuntimePolicy.ts";
import { defaultOptions } from "./ProjectRuntimePolicy.ts";
import { assert, it } from "@effect/vitest";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { makeProviderSession } from "../../testkit/PersistenceFixtures.ts";
import { vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { ThreadCommandExecutor } from "../orchestration-v2/ThreadCommandExecutor.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as Handlers from "../mcp/toolkits/pts/handlers.ts";
import { PtsToolkit } from "../mcp/toolkits/pts/tools.ts";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Replay from "../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Registry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Board from "./PtsBoardService.ts";
import * as Items from "./PtsProjectItemService.ts";
import { PtsError, PtsCrossProjectMessage } from "@t3tools/contracts/pts";
import { threadMoveMessageId } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { isModelResident, makeTranslator, PtsPostTranslator } from "./PtsPostTranslator.ts";
import { TextGeneratorRequestError } from "../textGeneration/textGeneratorDrivers.ts";
import { PtsProjectMetaService } from "./PtsProjectMetaService.ts";
import { PtsSettingsService } from "./PtsSettingsService.ts";
import * as Pts from "./layer.ts";

const projectId = ProjectId.make("project:wake");
const parentThreadId = ThreadId.make("thread:wake-parent");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider calls during board waits"),
} as ProviderAdapter.ProviderAdapter["Service"];

const runtime = (config: ServerConfig.ServerConfig["Service"]) => {
  const databaseLayer = Sqlite.layerFromPath(config.dbPath).pipe(Layer.provide(NodeServices.layer));
  const replay = Replay.layerWithRegistry({ name: "pts" }, Registry.layerFromAdapters([adapter]), {
    databaseLayer,
    runEffectWorker: false,
  });
  return Pts.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        replay.pipe(Layer.provide(Policy.layer.pipe(Layer.provide(databaseLayer)))),
        databaseLayer,
        ServerConfig.layer(config),
        NodeServices.layer,
      ),
    ),
  );
};

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES (${projectId},'Board',${process.cwd()},'[]',${now},${now})`;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const events = yield* EventSink.EventSinkV2;
  const board = yield* Board.PtsBoardService;
  const items = yield* Items.PtsProjectItemService;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-wake-parent"),
    threadId: parentThreadId,
    projectId,
    title: "Parent",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("start-wake-parent"),
    threadId: parentThreadId,
    messageId: MessageId.make("message:wake-parent"),
    text: "Delegate the work",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const parentRun = (yield* orchestrator.getThreadRecords(parentThreadId, ["runs"])).runs[0]!;

  const lead = (yield* orchestrator.getThreadShell(parentThreadId))!;
  const tasks = orchestrator
    .getThreadRecords(parentThreadId, ["subagents"])
    .pipe(Effect.map((r) => r.subagents));
  const spawn = Effect.fn("test.spawn")(function* (
    handle: string,
    { register = true, restricted = false } = {},
  ) {
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("spawn-" + handle),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: handle,
      completionWake: "always",
      modelSelection,
      runtimeMode: restricted ? "approval-required" : "full-access",
      interactionMode: restricted ? "plan" : "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const id = (yield* tasks).find((task) => task.prompt === handle)!.childThreadId!;
    if (register)
      yield* board.post(lead, {
        kind: "spawn",
        body: handle,
        payload: { handle, childThreadId: id },
      });
    return (yield* orchestrator.getThreadShell(id))!;
  });
  const finish = Effect.fn("test.finish")(function* (
    threadId: ThreadId,
    status: "completed" | "failed" | "cancelled" | "interrupted",
  ) {
    const now = yield* DateTime.now;
    const latest = (yield* orchestrator.getThreadShell(threadId))!.latestRunId;
    const run = (yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs.find(
      (r) => r.id === latest,
    )!;
    yield* events.write({
      commandId: CommandId.make("command:runtime-reconcile:" + run.id),
      events: [
        {
          id: EventId.make("event:end:" + run.id),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status, startedAt: now, completedAt: now },
        },
      ],
    });
    yield* orchestrator.recoverDelegatedTask(threadId);
  });
  return { board, items, spawn, finish, tasks, orchestrator, lead };
});

const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "pts-test-" }).pipe(
  Layer.provide(NodeServices.layer),
);
const testLayer = Layer.unwrap(Effect.map(ServerConfig.ServerConfig, runtime)).pipe(
  Layer.provide(configLayer),
);

it.effect("summarizes live project boards with active swarms first, then newest posts", () =>
  Effect.gen(function* () {
    const { board, lead, spawn, orchestrator } = yield* setup;
    const sql = yield* SqlClient.SqlClient;
    const waiting = yield* spawn("waiting");
    const done = yield* spawn("done");
    const retired = yield* spawn("retired");
    const working = yield* spawn("working");
    yield* board.wait(waiting, {});
    yield* board.post(done, { kind: "done", body: "Ready" });
    yield* board.post(lead, {
      kind: "retire",
      payload: { handle: "retired" },
      toHandles: ["all"],
      body: "Retired",
    });
    const latestPost = (yield* board.listPosts(parentThreadId)).at(-1)!;
    for (const title of ["older", "newer", "archived", "deleted", "other"]) {
      const threadId = ThreadId.make("thread:" + title);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-" + title),
        threadId,
        projectId: title === "other" ? ProjectId.make("other") : projectId,
        title,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const thread = (yield* orchestrator.getThreadShell(threadId))!;
      yield* board.post(thread, { kind: "message", body: title });
      yield* sql`UPDATE pts_board_posts SET created_at=${title === "older" ? "2099-01-01" : "2099-02-01"} WHERE thread_id=${threadId}`;
      if (title === "archived" || title === "deleted")
        yield* orchestrator.dispatch({
          type: title === "archived" ? "thread.archive" : "thread.delete",
          commandId: CommandId.make(title),
          threadId,
        });
    }
    const summaries = yield* board.listProjectSwarms(projectId);
    assert.deepEqual(
      summaries.map((s) => s.title),
      ["Parent", "newer", "older"],
    );
    assert.deepEqual(summaries[0], {
      threadId: parentThreadId,
      title: "Parent",
      postCount: 7,
      totalWorkers: 4,
      workingWorkers: 1,
      waitingWorkers: 1,
      activeWaitChildThreadIds: [waiting.id],
      workerStatuses: {
        [waiting.id]: "waiting",
        [done.id]: "done",
        [retired.id]: "retired",
        [working.id]: "working",
      },
      doneWorkers: 1,
      retiredWorkers: 1,
      hasActiveSwarm: true,
      latestPost,
      updatedAt: latestPost.createdAt,
    });
    assert.isFalse(summaries[1]!.hasActiveSwarm);
    yield* board.post(lead, { kind: "message", body: "Resume", toHandles: ["all"] });
    const [resumed] = yield* board.listProjectSwarms(projectId);
    assert.equal(resumed!.workingWorkers, 2);
    assert.equal(resumed!.workerStatuses[waiting.id], "working");
    assert.isEmpty(resumed!.activeWaitChildThreadIds);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("reads committed board summaries while the writer holds a transaction", () =>
  Effect.gen(function* () {
    const { board, lead } = yield* setup;
    yield* board.post(lead, { kind: "message", body: "Committed" });
    const sql = yield* SqlClient.SqlClient;
    const started = yield* Deferred.make<void>();
    const commit = yield* Deferred.make<void>();
    const writer = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE pts_board_posts SET body='Edited' WHERE thread_id=${parentThreadId}`;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(commit);
        }),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(started);
    const [snapshot] = yield* board
      .listProjectSwarms(projectId)
      .pipe(Effect.ensuring(Deferred.succeed(commit, undefined)));
    yield* Fiber.join(writer);
    assert.equal(snapshot!.latestPost?.body, "Committed");
    assert.equal((yield* board.listProjectSwarms(projectId))[0]!.latestPost?.body, "Edited");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("isolates corrupt activity and latest post data in project summaries", () =>
  Effect.gen(function* () {
    const { board, lead, spawn } = yield* setup;
    const sql = yield* SqlClient.SqlClient;
    yield* spawn("one");
    yield* spawn("two");
    yield* board.post(lead, { kind: "message", body: "Old" });
    yield* board.post(lead, { kind: "decision", body: "Latest" });
    yield* sql`UPDATE pts_board_posts SET translation_json='{' WHERE seq=1`;
    yield* sql`UPDATE pts_board_posts SET payload_json='{' WHERE seq=2`;
    yield* sql`UPDATE pts_board_posts SET to_json='{' WHERE seq=3`;
    const [summary] = yield* board.listProjectSwarms(projectId);
    assert.equal(summary!.postCount, 4);
    assert.equal(summary!.workingWorkers, 1);
    assert.equal(summary!.latestPost?.body, "Latest");
    yield* sql`UPDATE pts_board_posts SET translation_json='{' WHERE seq=4`;
    assert.isNull((yield* board.listProjectSwarms(projectId))[0]!.latestPost);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "persists Korean translations once, skips Korean posts and keeps originals on failure",
  () =>
    Effect.gen(function* () {
      const { board, lead } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const settings = yield* PtsSettingsService;
      const { seq } = yield* board.post(lead, { kind: "finding", body: "A result" });
      yield* board.post(lead, { kind: "artifact", lang: "ko", body: "원문" });
      yield* sql`UPDATE pts_board_posts SET translation_json='{"fr":{"body":"Résultat","model":"test","at":"now"}}'
      WHERE thread_id=${parentThreadId} AND seq=${seq}`;
      let calls = 0;
      const translate = board.translatePosts({ threadId: parentThreadId }).pipe(
        Effect.provideService(PtsPostTranslator, ({ body, model }) =>
          Effect.sync(() => {
            calls++;
            assert.equal(body, "A result");
            assert.equal(model, "gemma-26b");
            return "결과";
          }),
        ),
      );
      const first = yield* translate;
      assert.equal(first.translatedCount, 1);
      assert.equal(first.skippedCount, 1);
      assert.equal(first.posts[0]!.translation?.ko?.body, "결과");
      assert.equal(first.posts[0]!.translation?.fr?.body, "Résultat");
      assert.deepEqual(yield* board.listPosts(parentThreadId), first.posts);
      const second = yield* translate;
      assert.equal(calls, 1);
      assert.equal(second.cachedCount, 1);
      assert.equal(second.translatedCount, 0);
      assert.isNull(second.unavailableReason);
      const next = yield* board.post(lead, { kind: "message", body: "Still English" });
      const request = { threadId: parentThreadId, seqs: [next.seq] };
      yield* settings.patch({ translate: { when: "off" } });
      const localCalls: string[] = [];
      const local = (online: boolean, loaded: boolean) =>
        makeTranslator({
          modelLoaded: (_port, id) =>
            Effect.sync(() => {
              localCalls.push("probe " + id);
              return loaded;
            }),
          resources: {
            checkLocalModelBudget: (mb) =>
              Effect.sync(() => {
                localCalls.push("budget " + (mb ?? "default"));
                return { allowed: false, warnings: ["Projected VRAM exceeds limit."] };
              }),
          },
          bus: {
            withLocalGpu: (task) =>
              Effect.gen(function* () {
                localCalls.push("lock");
                if (!online) return yield* new PtsError({ message: "Agent bus is offline." });
                return yield* task;
              }),
          },
        });
      const localRequest = board.translatePosts({ ...request, modelOverride: "ollama:test" });
      assert.equal(
        (yield* localRequest.pipe(Effect.provideService(PtsPostTranslator, local(false, false))))
          .unavailableReason,
        "Agent bus is offline.",
      );
      assert.deepEqual(localCalls, ["lock"]);
      for (const loaded of [true, false]) {
        assert.equal(
          (yield* localRequest.pipe(Effect.provideService(PtsPostTranslator, local(true, loaded))))
            .unavailableReason,
          "Projected VRAM exceeds limit.",
        );
        assert.deepEqual(localCalls.slice(-3), [
          "lock",
          "probe test",
          loaded ? "budget 0" : "budget default",
        ]);
      }
      assert.isTrue(
        isModelResident(11434, "test", { models: [{ name: "test:latest", size_vram: 100 }] }),
      );
      assert.isFalse(isModelResident(11434, "test", { models: [{ name: "test", size_vram: 0 }] }));
      assert.isTrue(isModelResident(11500, "test", { data: [{ id: "test" }] }));
      const off = yield* board
        .translatePosts(request)
        .pipe(
          Effect.provideService(PtsPostTranslator, () => Effect.die("Translation is disabled")),
        );
      assert.equal(off.unavailableReason, "Translation is turned off in Swarm settings.");
      const unavailable = yield* board
        .translatePosts({ ...request, modelOverride: "ollama:test" })
        .pipe(
          Effect.provideService(PtsPostTranslator, () =>
            Effect.fail(new TextGeneratorRequestError({ detail: "Offline" })),
          ),
        );
      assert.equal(
        unavailable.unavailableReason,
        "Translation model 'ollama:test' is not currently reachable or configured.",
      );
      assert.lengthOf(unavailable.posts, 1);
      assert.equal(unavailable.posts[0]!.body, "Still English");
      assert.isNull(unavailable.posts[0]!.translation);
      assert.equal(unavailable.translatedCount, 0);
    }).pipe(Effect.provide(testLayer)),
);

const decodeChatMessage = Schema.decodeUnknownSync(PtsCrossProjectMessage);
it.effect("counts linked round trips once, hides outbound rows and skips move dividers", () =>
  Effect.gen(function* () {
    const { orchestrator } = yield* setup;
    const chat = yield* PtsProjectChatService;
    const sql = yield* SqlClient.SqlClient;
    yield* (yield* PtsSettingsService).patch({ pingPongLimit: 2 });
    const linkedSender = {
      environmentId: EnvironmentId.make("peer:west%1"),
      threadId: ThreadId.make("thread:remote"),
      title: "Remote worker",
    };
    const outbound = Effect.fn("test.outbound")(function* (key: string) {
      yield* chat.recordLinkedOutbound({
        sentAt: DateTime.formatIso(yield* DateTime.now),
        localThreadId: parentThreadId,
        environmentId: linkedSender.environmentId,
        targetThreadId: linkedSender.threadId,
        messageId: MessageId.make(key),
        message: "Progress",
      });
    });
    const incoming = (messageId: MessageId) => {
      const commandId = CommandId.make("receive:" + messageId);
      return chat.withAgentSend(
        {
          source: undefined,
          linked: true,
          linkedSender,
          targetProjectId: projectId,
          targetThreadId: parentThreadId,
          commandId,
          messageId,
          message: "Reply",
          retryable: false,
        },
        orchestrator.dispatch({
          type: "message.dispatch",
          threadId: parentThreadId,
          commandId,
          messageId,
          text: "Reply",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          linkedSender,
          createdBy: "agent",
          creationSource: "mcp",
        }),
      );
    };
    const history = chat.listCrossProjectMessages({ projectId });
    yield* outbound("first");
    yield* outbound("first");
    const internal = "linked:peer%3Awest%251:thread:remote";
    assert.deepEqual(
      yield* sql`SELECT source_project_id,source_thread_id,target_project_id,target_thread_id FROM pts_cross_project_messages`,
      [
        {
          source_project_id: projectId,
          source_thread_id: parentThreadId,
          target_project_id: internal,
          target_thread_id: internal,
        },
      ],
    );
    yield* incoming(threadMoveMessageId(ThreadId.make("thread:import:a2")));
    yield* outbound("progress");
    assert.isEmpty(yield* history);
    yield* TestClock.adjust("1 millis");
    yield* incoming(MessageId.make("reply1"));
    const [reply] = yield* history;
    assert.deepInclude(reply!, {
      sourceProjectId: null,
      sourceThreadId: linkedSender.threadId,
      sourceEnvironmentId: linkedSender.environmentId,
      sourceThreadTitle: linkedSender.title,
    });
    assert.notInclude(JSON.stringify(reply), "linked:");
    const { sourceEnvironmentId, ...legacy } = reply!;
    assert.equal(sourceEnvironmentId, linkedSender.environmentId);
    assert.isNull(decodeChatMessage(legacy).sourceEnvironmentId);
    yield* sql`DELETE FROM pts_cross_project_messages WHERE message_id='reply1'`;
    assert.deepInclude((yield* history)[0]!, {
      sourceProjectId: null,
      sourceEnvironmentId: linkedSender.environmentId,
      sourceThreadId: linkedSender.threadId,
    });
    yield* TestClock.adjust("1 millis");
    yield* outbound("second");
    yield* incoming(MessageId.make("reply2"));
    assert.include((yield* Effect.flip(incoming(MessageId.make("reply3")))).message, "ping-pong");
    assert.deepEqual(
      (yield* history).map((row) => row.messageId),
      ["reply2", "reply1"],
    );
    yield* TestClock.adjust("1 millis");
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      threadId: parentThreadId,
      commandId: CommandId.make("user-confirm"),
      messageId: MessageId.make("user-confirm"),
      text: "Please continue",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* TestClock.adjust("1 millis");
    yield* incoming(MessageId.make("reply3"));
    assert.equal((yield* history)[0]?.messageId, "reply3");
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "routes project messages, enforces target policy and resets the pair limit on user replies",
  () =>
    Effect.gen(function* () {
      const { lead, orchestrator } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const meta = yield* PtsProjectMetaService;
      const chat = yield* PtsProjectChatService;
      const other = ProjectId.make("project:other");
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES(${other},'Other','other','[]','now','now')`;
      yield* sql`INSERT INTO pts_projects(project_id,options_json) VALUES(${other},'{')`;
      assert.deepEqual((yield* meta.get(other)).options, defaultOptions);
      yield* meta.patch({
        projectId: other,
        options: {
          coordinatorModel: modelSelection,
          notifications: { threads: "off" },
          allowCrossProjectChat: false,
        },
      });
      const send = (key: string) =>
        chat.sendToProject({
          caller: lead,
          targetProjectName: "Other",
          message: "Check project",
          clientRequestId: key,
          mode: "queue",
        });
      assert.equal(
        (yield* Effect.flip(send("a"))).message,
        "Target project has cross-project chat disabled.",
      );
      const paused = yield* meta.patch({
        projectId: other,
        pausedAt: "now",
        options: { notifications: { project: "mentions" }, allowCrossProjectChat: true },
      });
      assert.deepEqual(paused.options.notifications, {
        threads: "off",
        coordinator: "all",
        project: "mentions",
      });
      assert.equal((yield* Effect.flip(send("a"))).message, "Target project is paused.");
      yield* meta.patch({ projectId: other, pausedAt: null });
      const ordinary = ThreadId.make("other-ordinary");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("other-create"),
        threadId: ordinary,
        projectId: other,
        title: "Ordinary",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const toolkit = yield* PtsToolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(Handlers.layer)),
      );
      const response = yield* toolkit
        .handle("pts_project_send", {
          targetProjectName: "Other",
          message: "Check project",
          mode: "queue",
          clientRequestId: "a",
        })
        .pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideService(McpInvocationContext, {
            environmentId: EnvironmentId.make("local"),
            requestNamespace: "test",
            thread: {
              threadId: lead.id,
              providerInstanceId: instanceId,
              providerSessionId: "test",
            },
            client: undefined,
            capabilities: new Set(["orchestration"] as const),
            issuedAt: 0,
          }),
        );
      const sent = yield* send("a");
      assert.notEqual(sent.threadId, ordinary);
      assert.deepInclude(response.at(-1)?.result, {
        threadId: sent.threadId,
        messageId: sent.messageId,
      });
      assert.equal((yield* meta.get(other)).coordinatorThreadId, sent.threadId);

      const messages = yield* chat.listCrossProjectMessages({
        projectId: other,
        targetThreadId: sent.threadId,
      });
      assert.lengthOf(messages, 1);
      assert.deepInclude(messages[0]!, {
        sourceProjectId: projectId,
        sourceThreadId: parentThreadId,
        sourceEnvironmentId: null,
        sourceProjectTitle: "Board",
        bodyPreview: "Check project",
        senderModel: modelSelection.model,
      });
      const remote = (yield* orchestrator.getThreadShell(sent.threadId))!;
      yield* meta.patch({ projectId, coordinatorThreadId: parentThreadId });
      yield* (yield* PtsSettingsService).patch({ pingPongLimit: 2 });
      const back = (key: string) =>
        chat.sendToProject({
          caller: remote,
          targetProjectId: projectId,
          message: "Reply",
          mode: "queue",
          clientRequestId: key,
        });
      yield* Effect.flip(back("denied"));
      const local = ThreadId.make("local-coordinator");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-local-coordinator"),
        threadId: local,
        projectId,
        title: "Local",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* meta.patch({ projectId, coordinatorThreadId: local });
      for (let i = 0; i < 5; i++) yield* send("progress" + i);
      yield* back("b");
      yield* send("c");
      const lost = yield* back("d");
      yield* sql`DELETE FROM pts_cross_project_messages WHERE message_id=${lost.messageId}`;
      assert.include((yield* Effect.flip(send("e"))).message, "ping-pong");
      const reset = yield* chat.sendUserCrossProjectReply({
        sourceProjectId: projectId,
        sourceThreadId: parentThreadId,
        targetProjectId: other,
        message: "Please continue",
      });
      yield* sql`DELETE FROM pts_cross_project_messages WHERE message_id=${reset.messageId}`;
      assert.equal(
        (yield* chat.listCrossProjectMessages({ projectId: other, limit: 1 }))[0]?.senderLabel,
        "User",
      );
      yield* send("e");
      const { threadId } = sent;
      const run = (yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs.find(
        (item) => item.activeAttemptId !== null,
      )!;
      const startedAt = yield* DateTime.now;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make("project-run-running"),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: startedAt,
            payload: { ...run, status: "running", startedAt },
          },
          {
            id: EventId.make("project-turn-running"),
            type: "provider-turn.updated",
            threadId,
            runId: run.id,
            occurredAt: startedAt,
            payload: {
              id: ProviderTurnId.make("project-turn"),
              providerThreadId: run.providerThreadId ?? ProviderThreadId.make("project-provider"),
              nodeId: run.rootNodeId!,
              runAttemptId: run.activeAttemptId,
              nativeTurnRef: null,
              ordinal: 1,
              status: "running",
              startedAt,
              completedAt: null,
            },
          },
        ],
      });
      const retry = chat.sendToProject({
        caller: lead,
        targetProjectId: other,
        message: "Restart this",
        clientRequestId: "restart",
        mode: "restart",
      });
      const sessions = yield* ProviderSessionManagerV2;
      const active = vi.spyOn(sessions, "get").mockImplementation((id) =>
        Effect.succeedSome({
          providerSession: makeProviderSession(id, startedAt),
        } as ProviderAdapter.ProviderAdapterSessionRuntime),
      );
      const restartedTurn = yield* retry.pipe(
        Effect.ensuring(Effect.sync(() => active.mockRestore())),
      );
      assert.equal(restartedTurn.delivery, "restarted");
      const restarted = yield* chat.restartCoordinator({ projectId: other });
      assert.notEqual(restarted.coordinatorThreadId, sent.threadId);
      assert.equal(restarted.meta.coordinatorThreadId, restarted.coordinatorThreadId);
      const last = yield* send("f");
      assert.equal(last.threadId, restarted.coordinatorThreadId);
      yield* meta.patch({
        projectId: other,
        pausedAt: "now",
        options: { allowCrossProjectChat: false },
      });
      yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json=json_set(payload_json,'$.text','Updated') WHERE message_id=${sent.messageId}`;
      assert.deepEqual(yield* send("a"), sent);
      assert.deepEqual(yield* retry, restartedTurn);
      assert.equal(
        (yield* chat.listCrossProjectMessages({
          projectId: other,
          targetThreadId: sent.threadId,
        })).find((m) => m.messageId === sent.messageId)?.bodyPreview,
        "Updated",
      );
      yield* Effect.flip(
        chat.sendToProject({
          caller: lead,
          targetProjectId: other,
          message: "Conflict",
          clientRequestId: "a",
        }),
      );
      yield* Effect.flip(chat.restartCoordinator({ projectId: other }));
      yield* sql`DELETE FROM pts_cross_project_messages WHERE message_id=${last.messageId}`;
      const history = chat.listCrossProjectMessages({
        projectId: other,
        targetThreadId: last.threadId,
      });
      assert.equal((yield* history)[0]?.bodyPreview, "Check project");
      yield* sql`DELETE FROM orchestration_v2_projection_messages WHERE message_id=${last.messageId}`;
      assert.isEmpty(yield* history);
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE thread_id=${sent.threadId}`;
      assert.isEmpty(yield* chat.listCrossProjectMessages({ projectId: other }));
    }).pipe(Effect.provide(testLayer)),
);

it.effect("counts the last seven days of turn tokens with snapshot fallback", () =>
  Effect.gen(function* () {
    const { spawn } = yield* setup;
    const chat = yield* PtsProjectChatService;
    const sql = yield* SqlClient.SqlClient;
    const foreign = yield* spawn("foreign");
    yield* sql`UPDATE orchestration_v2_projection_threads SET project_id='other' WHERE thread_id=${foreign.id}`;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`INSERT INTO orchestration_v2_projection_provider_turns(provider_turn_id,thread_id,provider_thread_id,node_id,ordinal,status,completed_at,payload_json) VALUES
  ('one',${parentThreadId},'pt','n',1,'completed',${now},'{"turnTokenUsage":{"inputTokens":10,"outputTokens":5},"tokenUsage":{"usedTokens":999}}'),
  ('two',${parentThreadId},'pt','n',2,'completed',datetime(${now},'-8 days'),'{"tokenUsage":{"usedTokens":100}}'),
  ('three',${foreign.id},'pt','n',3,'completed',${now},'{"tokenUsage":{"usedTokens":5}}')`;
    assert.deepEqual(yield* chat.getProjectUsage(ProjectId.make("empty")), {
      projectWeeklyTokens: 0,
      totalWeeklyTokens: 20,
      weeklySharePercent: 0,
      topThreads: [],
    });
    const usage = yield* chat.getProjectUsage(projectId);
    assert.equal(usage.projectWeeklyTokens, 15);
    assert.equal(usage.totalWeeklyTokens, 20);
    assert.equal(usage.weeklySharePercent, 75);
    assert.deepEqual(
      usage.topThreads.map((t) => t.threadId),
      [parentThreadId],
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("patches only requested project metadata and validates the project and coordinator", () =>
  Effect.gen(function* () {
    yield* setup;
    const meta = yield* PtsProjectMetaService;
    const sql = yield* SqlClient.SqlClient;
    assert.deepEqual(yield* meta.get(projectId), {
      projectId,
      coordinatorThreadId: null,
      options: defaultOptions,
      instructions: "",
      initialGoal: "",
      pinnedFiles: [],
      pinnedArtifacts: [],
      pausedAt: null,
    });
    const other = ProjectId.make("other");
    yield* Effect.flip(meta.patch({ projectId: other, instructions: "unknown" }));
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES(${other},'Other','other','[]','now','now')`;
    yield* Effect.flip(meta.patch({ projectId: other, coordinatorThreadId: parentThreadId }));
    const input = {
      projectId,
      coordinatorThreadId: parentThreadId,
      instructions: "Keep tests",
      initialGoal: "Ship",
      pausedAt: "now",
      pinnedFiles: [{ path: "one.ts" }],
      pinnedArtifacts: [
        {
          id: "one",
          title: "Spec",
          content: "Notes",
          sourceThreadId: parentThreadId,
          createdAt: "now",
        },
      ],
    };
    assert.deepEqual(yield* meta.patch(input), { ...input, options: defaultOptions });
    for (const column of ["archived_at", "deleted_at", "project_id"]) {
      yield* sql`UPDATE orchestration_v2_projection_threads SET ${sql(column)}=${other} WHERE thread_id=${parentThreadId}`;
      assert.isNull((yield* meta.get(projectId)).coordinatorThreadId);
      yield* Effect.flip(meta.patch({ projectId, coordinatorThreadId: parentThreadId }));
      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at=NULL,deleted_at=NULL,project_id=${projectId} WHERE thread_id=${parentThreadId}`;
    }
    yield* sql`UPDATE pts_projects SET options_json='{"keep":1}' WHERE project_id=${projectId}`;
    const update = {
      projectId,
      pausedAt: null,
      coordinatorThreadId: null,
      instructions: "Updated",
    };
    assert.deepEqual(yield* meta.patch(update), { ...input, ...update, options: defaultOptions });
    assert.deepEqual(yield* sql`SELECT options_json FROM pts_projects`, [
      { options_json: '{"keep":1}' },
    ]);
    yield* sql`UPDATE pts_projects SET pinned_files_json='{',pinned_artifacts_json='[{}]' WHERE project_id=${projectId}`;
    assert.deepEqual(yield* meta.get(projectId), {
      ...input,
      ...update,
      options: defaultOptions,
      pinnedFiles: [],
      pinnedArtifacts: [],
    });
    yield* sql`UPDATE projection_projects SET deleted_at='now' WHERE project_id=${projectId}`;
    yield* Effect.flip(meta.patch({ projectId, initialGoal: "Deleted" }));
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "keeps the parent asleep through a worker wait and wakes it once after the mentioned worker finishes",
  () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const saved = yield* Effect.gen(function* () {
        const { board, items, spawn, finish, tasks, orchestrator } = yield* setup;
        const ui = yield* spawn("ui");
        const api = yield* spawn("api");
        const wait = yield* board.wait(ui, {});
        assert.isTrue(wait.waited);
        if (wait.seq === null) return assert.fail("Expected a wait post");
        yield* finish(ui.id, "completed");
        yield* orchestrator.recoverDelegatedTasks;
        assert.isTrue(yield* board.hasActiveWait(ui.id, ui.activeRunId!));
        assert.isNull((yield* tasks).find((t) => t.childThreadId === ui.id)!.result);
        const parent = yield* orchestrator.getThreadRecords(parentThreadId, [
          "runs",
          "contextTransfers",
        ]);
        assert.isNotOk(parent.runs[0]!.delegatedCompletion?.delivery);
        assert.isFalse(parent.contextTransfers.some((t) => t.type === "subagent_result"));
        const mention = yield* board.post(api, {
          kind: "decision",
          body: "Use streams",
          summaryKo: "스트림 사용",
          toHandles: ["ui"],
        });
        assert.deepEqual(mention.woken, ["ui"]);
        assert.isFalse(yield* board.hasActiveWait(ui.id, ui.activeRunId!));
        assert.deepEqual(
          (yield* board.listPosts(parentThreadId, wait.seq)).map((p) => p.seq),
          [mention.seq],
        );
        assert.lengthOf(yield* tasks, 2);
        const awake = (yield* orchestrator.getThreadShell(ui.id))!;
        assert.notEqual(awake.latestRunId, ui.latestRunId);
        assert.deepEqual(
          (yield* board.read(awake, {})).posts.map((p) => p.seq),
          [mention.seq],
        );
        assert.isEmpty((yield* board.read(awake, {})).posts);
        assert.equal((yield* board.read(awake, { seqs: [wait.seq] })).posts[0]?.kind, "wait");
        yield* board.post(awake, { kind: "done", body: "Done" });
        yield* finish(ui.id, "completed");
        assert.equal((yield* tasks).find((t) => t.childThreadId === ui.id)?.status, "completed");
        assert.lengthOf(yield* tasks, 2);
        assert.isOk(
          (yield* orchestrator.getThreadRecords(parentThreadId, ["runs"])).runs[0]
            ?.delegatedCompletion?.delivery,
        );
        const source = { threadId: parentThreadId, seq: mention.seq };
        const promoted = yield* items.promote(source);
        assert.equal(promoted.body, "스트림 사용");
        assert.deepEqual(yield* items.promote(source), promoted);
        yield* items.unpromote(source);
        assert.isEmpty(yield* items.listItems({ projectId }));
        assert.deepEqual(yield* items.restore(promoted), promoted);
        yield* items.unpromote(source);
        assert.deepEqual(yield* items.promote(source), promoted);
        for (const title of ["첫째", "둘째"]) yield* items.recordDecision({ projectId, title });
        return promoted;
      }).pipe(Effect.provide(runtime(config)));
      yield* Effect.gen(function* () {
        const items = yield* Items.PtsProjectItemService;
        const all = yield* items.listItems({ projectId });
        assert.lengthOf(all, 3);
        assert.deepInclude(all, saved);
      }).pipe(Effect.provide(runtime(config)));
    }).pipe(Effect.provide(configLayer)),
);

it.effect("merges pin edits from stale clients and never revives a deleted artifact on save", () =>
  Effect.gen(function* () {
    yield* setup;
    const meta = yield* PtsProjectMetaService;
    const clients = yield* Effect.all([meta.get(projectId), meta.get(projectId)]);
    assert.deepEqual(clients[0], clients[1]);
    const edits = clients.map((client, i) => ({
      projectId: client.projectId,
      addPinnedFile: { path: i + ".ts" },
      upsertPinnedArtifact: { id: String(i), title: "Note", content: "Draft", createdAt: "now" },
    }));
    yield* Effect.forEach(edits, (edit) => meta.patch(edit), { concurrency: 2 });
    const merged = yield* meta.get(projectId);
    assert.sameDeepMembers(
      [...merged.pinnedFiles],
      edits.map((edit) => edit.addPinnedFile),
    );
    assert.sameDeepMembers(
      [...merged.pinnedArtifacts],
      edits.map((edit) => edit.upsertPinnedArtifact),
    );
    yield* meta.patch({ projectId, removePinnedFilePath: "0.ts", removePinnedArtifactId: "0" });
    yield* meta.patch({ projectId, updatePinnedArtifactContent: { id: "0", content: "Stale" } });
    const updated = yield* meta.patch({
      projectId,
      addPinnedFile: { path: "1.ts", label: "Main" },
      updatePinnedArtifactContent: { id: "1", content: "Final" },
    });
    assert.deepEqual(updated.pinnedFiles, [{ path: "1.ts", label: "Main" }]);
    assert.deepEqual(updated.pinnedArtifacts, [
      { ...edits[1]!.upsertPinnedArtifact, content: "Final" },
    ]);
    const pinnedFiles = Array.from({ length: 100 }, (_, i) => ({ path: String(i) }));
    const pinnedArtifacts = Array.from({ length: 50 }, (_, i) => ({
      ...edits[0]!.upsertPinnedArtifact,
      id: String(i),
    }));
    const full = yield* meta.patch({ projectId, pinnedFiles, pinnedArtifacts });
    yield* Effect.flip(meta.patch({ projectId, addPinnedFile: { path: "extra" } }));
    yield* Effect.flip(
      meta.patch({ projectId, upsertPinnedArtifact: { ...pinnedArtifacts[0]!, id: "extra" } }),
    );
    assert.deepEqual(yield* meta.get(projectId), full);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "merges concurrent checklist clicks and ignores stale labels, fenced tasks and deleted artifacts",
  () =>
    Effect.gen(function* () {
      yield* setup;
      const meta = yield* PtsProjectMetaService;
      const id = "plan";
      const content = "- [ ] A\n> 2. [ ] B\n~~~\n- [ ] Example\n~~~";
      yield* meta.patch({
        projectId,
        upsertPinnedArtifact: { id, title: "Plan", content, createdAt: "now" },
      });
      const first = {
        id,
        markerOffset: content.indexOf("[ ] A"),
        expectedLabel: "A",
        checked: true,
      };
      const second = {
        id,
        markerOffset: content.indexOf("[ ] B"),
        expectedLabel: "B",
        checked: true,
      };
      const toggle = (togglePinnedArtifactTask: typeof first) =>
        meta.patch({ projectId, togglePinnedArtifactTask });
      yield* Effect.all([toggle(first), toggle(second)], { concurrency: 2 });
      const saved = yield* meta.get(projectId);
      assert.equal(
        saved.pinnedArtifacts[0]!.content,
        "- [x] A\n> 2. [x] B\n~~~\n- [ ] Example\n~~~",
      );
      yield* toggle({ ...first, checked: false, expectedLabel: "Moved" });
      yield* toggle({
        ...first,
        markerOffset: content.indexOf("[ ] Example"),
        expectedLabel: "Example",
      });
      assert.deepEqual(yield* meta.get(projectId), saved);
      yield* meta.patch({ projectId, removePinnedArtifactId: id });
      assert.isEmpty((yield* toggle(first)).pinnedArtifacts);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("only toggles parsed tasks when the client omits the expected label", () =>
  Effect.gen(function* () {
    yield* setup;
    const meta = yield* PtsProjectMetaService;
    const id = "examples";
    const content = [
      "```",
      "- [ ] Example",
      "```",
      "",
      "> ```",
      "> - [ ] Example",
      "> ```",
      "",
      "    - [ ] Example",
      "",
      "> - [ ] Real item",
    ].join("\n");
    yield* meta.patch({
      projectId,
      upsertPinnedArtifact: { id, title: "Examples", content, createdAt: "now" },
    });
    for (const match of content.matchAll(/\[ \]/g)) {
      yield* meta.patch({
        projectId,
        togglePinnedArtifactTask: { id, markerOffset: match.index, checked: true },
      });
    }
    const saved = yield* meta.get(projectId);
    assert.equal(
      saved.pinnedArtifacts[0]!.content,
      content.replace("[ ] Real item", "[x] Real item"),
    );
  }).pipe(Effect.provide(testLayer)),
);

const assertInactiveSwarm = Effect.fn("test.assertInactiveSwarm")(function* (
  expected: "done" | "retired" = "done",
) {
  const board = yield* Board.PtsBoardService;
  const [summary] = yield* board.listProjectSwarms(projectId);
  assert.isFalse(summary!.hasActiveSwarm);
  assert.equal(summary!.waitingWorkers, 0);
  assert.equal(summary!.workingWorkers, 0);
  assert.isEmpty(summary!.activeWaitChildThreadIds);
  assert.equal(Object.keys(summary!.workerStatuses).length, summary!.totalWorkers);
  for (const status of Object.values(summary!.workerStatuses)) assert.equal(status, expected);
});

it.effect(
  "settles failed and cancelled waits, explicit releases and flags repeated exchanges",
  () =>
    Effect.gen(function* () {
      const { board, spawn, finish, tasks } = yield* setup;
      for (const status of ["failed", "interrupted", "cancelled", "completed"] as const) {
        const worker = yield* spawn(status);
        yield* board.wait(worker, {});
        yield* finish(worker.id, status);
        if (status === "completed") yield* board.clearWait(worker.id);
        yield* assertInactiveSwarm();
        assert.equal((yield* tasks).find((t) => t.childThreadId === worker.id)?.status, status);
      }
      const a = yield* spawn("a");
      const b = yield* spawn("b");
      const c = yield* spawn("c");
      assert.isTrue(
        yield* Effect.flip(board.post(a, { kind: "message", body: "x".repeat(8001) })).pipe(
          Effect.map((e) => e._tag === "PtsError"),
        ),
      );
      for (let i = 0; i < 7; i++) {
        yield* board.post(c, { kind: "message", toHandles: ["a"], body: "Unrelated" });
        const result = yield* board.post(i % 2 ? b : a, {
          kind: "message",
          body: "Again",
          toHandles: [i % 2 ? "a" : "b"],
        });
        assert.equal(result.escalated, i === 6);
      }
      assert.isTrue((yield* board.read(b, { maxTokens: 128 })).truncated);
      yield* board.wait(a, {});
      assert.isTrue(yield* board.hasActiveWait(a.id, a.activeRunId!));
      const finding = yield* board.post(a, { kind: "finding", body: "Benchmark finished" });
      assert.isFalse(yield* board.hasActiveWait(a.id, a.activeRunId!));
      const next = yield* board.post(b, { kind: "message", body: "Thanks", toHandles: ["a"] });
      assert.isFalse(next.escalated);
      assert.isEmpty(next.woken);
      assert.equal(next.seq, finding.seq + 1);
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["stop", "cancel"])(
  "settles a completed wait on %s and drops a wake already in transit",
  (handle) => {
    const controller = Quiescence.makeController();
    return Effect.gen(function* () {
      const { board, lead, spawn, finish, tasks, orchestrator } = yield* setup;
      const child = yield* spawn(handle);
      yield* board.wait(child, {});
      yield* finish(child.id, "completed");
      assert.deepEqual((yield* board.listProjectSwarms(projectId))[0]!.activeWaitChildThreadIds, [
        child.id,
      ]);
      const task = (yield* tasks).find((t) => t.childThreadId === child.id)!;
      assert.isNull(task.result);
      const threads = yield* ThreadManagement.ThreadManagementService;
      const entered = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const send = threads.sendToThread;
      const spy = vi
        .spyOn(threads, "sendToThread")
        .mockImplementation((input) =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(resume)),
            Effect.andThen(send(input)),
          ),
        );
      yield* Effect.gen(function* () {
        const wake = yield* board
          .post(lead, { kind: "message", body: "Wake", toHandles: [handle] })
          .pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const command = {
          type: "thread.stop" as const,
          commandId: CommandId.make("stop-" + handle),
          threadId: child.id,
          stopDelegatedTasks: false,
        };
        if (handle === "cancel") {
          yield* orchestrator.cancelDelegatedTask({
            parentThreadId,
            taskId: task.id,
            command,
            stopDescendants: () => Effect.void,
          });
        } else yield* orchestrator.dispatch(command);
        yield* controller.awaitIdle;
        assert.isFalse(yield* board.hasActiveWait(child.id, child.activeRunId!));
        const before = yield* orchestrator.getThreadRecords(child.id, ["runs", "messages"]);
        yield* Deferred.succeed(resume, undefined);
        const result = yield* Fiber.join(wake);
        yield* controller.awaitIdle;
        assert.isEmpty(result.woken);
        assert.isNull(result.warning);
        yield* assertInactiveSwarm();
        const after = yield* orchestrator.getThreadRecords(child.id, ["runs", "messages"]);
        assert.deepEqual(after.runs, before.runs);
        assert.deepEqual(after.messages, before.messages);
        assert.isFalse(after.runs.some((run) => run.queueHeld));
        assert.lengthOf(yield* tasks, 1);
        const settled = (yield* tasks).find((t) => t.id === task.id)!;
        assert.isNotNull(settled.completedAt);
        if (handle === "cancel") {
          assert.equal(settled.cancelledRunId, child.activeRunId);
          assert.equal(settled.status, "interrupted");
          assert.equal(settled.completionDelivery?.state, "disposed");
        }
      }).pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())));
    }).pipe(
      Effect.provide(testLayer),
      Effect.provideService(Quiescence.Quiescence, controller.tracker),
    );
  },
);

it.effect(
  "keeps a wait visible throughout delivery and never restores a concurrently cleared wait",
  () =>
    Effect.gen(function* () {
      const { board, lead, spawn, finish, tasks, orchestrator } = yield* setup;
      const child = yield* spawn("worker");
      yield* board.wait(child, {});
      yield* finish(child.id, "completed");
      const threads = yield* ThreadManagement.ThreadManagementService;
      let attempts = 0;
      const testBoard = yield* Board.PtsBoardService.pipe(
        Effect.provide(Layer.fresh(Board.layer)),
        Effect.provideService(ThreadManagement.ThreadManagementService, {
          ...threads,
          sendToThread: () =>
            Effect.gen(function* () {
              assert.isTrue(
                yield* board.hasActiveWait(child.id, child.activeRunId!).pipe(Effect.orDie),
              );
              yield* orchestrator.recoverDelegatedTask(child.id);
              assert.isNull((yield* tasks)[0]!.result);
              if (++attempts === 2) yield* board.clearWait(child.id).pipe(Effect.orDie);
              return yield* new ThreadManagement.ThreadManagementProjectionLoadError({
                projectId,
                threadId: child.id,
                cause: "temporary",
              });
            }),
        }),
      );
      const mention = testBoard.post(lead, {
        kind: "message",
        body: "Wake",
        toHandles: ["worker"],
      });
      assert.isEmpty((yield* mention).woken);
      assert.isTrue(yield* board.hasActiveWait(child.id, child.activeRunId!));
      assert.isEmpty((yield* mention).woken);
      assert.equal(attempts, 2);
      assert.isFalse(yield* board.hasActiveWait(child.id, child.activeRunId!));
    }).pipe(Effect.provide(testLayer)),
);

it.effect("preserves a higher-mode worker's wait until an authorized sender wakes it", () =>
  Effect.gen(function* () {
    const { board, lead, spawn, finish, tasks } = yield* setup;
    const child = yield* spawn("worker");
    const planner = yield* spawn("planner", { restricted: true });
    yield* board.wait(child, {});
    yield* finish(child.id, "completed");
    const mention = { kind: "message", toHandles: ["worker"], body: "Continue" } as const;
    const denied = yield* board.post(planner, mention);
    assert.equal(denied.warning, "Could not wake @worker. Permission denied.");
    assert.isEmpty(denied.woken);
    assert.isTrue(yield* board.hasActiveWait(child.id, child.activeRunId!));
    const [summary] = yield* board.listProjectSwarms(projectId);
    assert.deepEqual(summary!.activeWaitChildThreadIds, [child.id]);
    assert.equal(summary!.waitingWorkers, 1);
    assert.isNull((yield* tasks).find((t) => t.childThreadId === child.id)!.result);
    assert.deepEqual((yield* board.post(lead, mention)).woken, ["worker"]);
    assert.isFalse(yield* board.hasActiveWait(child.id, child.activeRunId!));
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["clear", "retire"])(
  "serializes %s with a wake paused before dispatch",
  (operation) =>
    Effect.gen(function* () {
      const { board, lead, spawn, finish, orchestrator } = yield* setup;
      const child = yield* spawn("worker");
      yield* board.wait(child, {});
      yield* finish(child.id, "completed");
      const threads = yield* ThreadManagement.ThreadManagementService;
      const entered = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const events: string[] = [];
      const send = threads.sendToThread;
      const spy = vi.spyOn(threads, "sendToThread").mockImplementation((input) =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(resume)),
          Effect.andThen(send(input)),
          Effect.tap(() => Effect.sync(() => events.push("sent"))),
        ),
      );
      const mention = board.post(lead, { kind: "message", toHandles: ["worker"], body: "Wake" });
      const release =
        operation === "clear"
          ? board.clearWait(child.id)
          : Effect.asVoid(
              board.post(lead, { kind: "retire", payload: { handle: "worker" }, body: "Retire" }),
            );
      yield* Effect.gen(function* () {
        const waking = yield* mention.pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const releasing = yield* release.pipe(
          Effect.tap(() => Effect.sync(() => events.push(operation))),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.succeed(resume, undefined);
        assert.deepEqual((yield* Fiber.join(waking)).woken, ["worker"]);
        yield* Fiber.join(releasing);
        assert.deepEqual(events, ["sent", operation]);
        const latest = (yield* orchestrator.getThreadShell(child.id))!.latestRunId;
        assert.notEqual(latest, child.activeRunId);
        assert.isEmpty((yield* mention).woken);
        assert.equal((yield* orchestrator.getThreadShell(child.id))!.latestRunId, latest);
      }).pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())));
    }).pipe(Effect.provide(testLayer)),
);

it.effect("blocks wake intake on the parent's in-flight delegated result snapshot", () =>
  Effect.gen(function* () {
    const { board, lead, spawn, finish, orchestrator, tasks } = yield* setup;
    const child = yield* spawn("worker");
    yield* board.wait(child, {});
    yield* finish(child.id, "completed");
    const store = yield* ProjectionStoreV2;
    const executor = yield* ThreadCommandExecutor;
    const snapshot = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const requested = yield* Deferred.make<ThreadId>();
    const read = store.getDelegatedChildControls;
    const readSpy = vi
      .spyOn(store, "getDelegatedChildControls")
      .mockImplementation((id, input) =>
        read(id, input).pipe(
          Effect.tap(() =>
            Deferred.succeed(snapshot, undefined).pipe(Effect.andThen(Deferred.await(resume))),
          ),
        ),
      );
    const recovery = yield* orchestrator.recoverDelegatedTask(child.id).pipe(Effect.forkChild);
    yield* Deferred.await(snapshot);
    const lock = executor.withLock;
    const observe: typeof lock = (key, effect) =>
      Deferred.succeed(requested, key).pipe(Effect.andThen(lock(key, effect)));
    const lockSpy = vi.spyOn(executor, "withLock").mockImplementation(observe);
    yield* Effect.gen(function* () {
      const wake = yield* board
        .post(lead, { kind: "message", toHandles: ["worker"], body: "Continue" })
        .pipe(Effect.forkChild);
      const firstLock = yield* Deferred.await(requested);
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(recovery);
      assert.deepEqual((yield* Fiber.join(wake)).woken, ["worker"]);
      assert.equal(firstLock, parentThreadId);
      yield* orchestrator.recoverDelegatedTask(child.id);
      assert.lengthOf(yield* tasks, 1);
      assert.isNull((yield* tasks)[0]!.result);
      yield* finish(child.id, "completed");
      assert.equal((yield* tasks)[0]!.status, "completed");
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          readSpy.mockRestore();
          lockSpy.mockRestore();
        }),
      ),
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("budgets UTF-8 reads and refuses to sleep past a direct or broadcast mention", () =>
  Effect.gen(function* () {
    const { board, lead, spawn } = yield* setup;
    const child = yield* spawn("worker");
    const start = yield* board.post(lead, { kind: "decision", body: "Initial" });
    const direct = yield* board.post(lead, {
      kind: "message",
      toHandles: ["worker"],
      body: "가".repeat(230),
    });
    const all = yield* board.post(lead, { kind: "message", toHandles: ["all"], body: "Everyone" });
    for (const input of [{ seqs: [direct.seq] }, { sinceSeq: start.seq }]) {
      const result = yield* board.read(child, { ...input, maxTokens: 128 });
      assert.isTrue(result.truncated);
      assert.equal(result.posts[0]?.seq, direct.seq);
      assert.isAtMost(Buffer.byteLength(JSON.stringify(result), "utf8"), 512);
    }
    const skipped = yield* board.wait(child, { sinceSeq: start.seq });
    assert.isFalse(skipped.waited);
    assert.equal(skipped.unreadMentions, 2);
    assert.isFalse(yield* board.hasActiveWait(child.id, child.activeRunId!));
    assert.isEmpty(yield* board.listPosts(parentThreadId, all.seq));
    assert.isTrue((yield* board.wait(child, { sinceSeq: all.seq })).waited);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("repairs blank titles, rolls back invalid writes and refuses missing projects", () =>
  Effect.gen(function* () {
    const { board, items, lead } = yield* setup;
    const sql = yield* SqlClient.SqlClient;
    const { seq } = yield* board.post(lead, {
      kind: "decision",
      body: "\n  \r\n  First line  \nSecond",
    });
    const source = { threadId: parentThreadId, seq };
    const item = yield* items.promote(source);
    assert.equal(item.title, "First line");
    yield* sql`UPDATE pts_project_items SET title='' WHERE id=${item.id}`;
    yield* Effect.flip(items.unpromote(source));
    assert.lengthOf(
      yield* sql`SELECT 1 FROM pts_project_items WHERE id=${item.id} AND removed_at IS NULL`,
      1,
    );
    assert.deepEqual(yield* items.promote(source), item);
    assert.deepEqual(yield* items.listItems({ projectId }), [item]);
    yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE thread_id=${parentThreadId}`;
    yield* Effect.flip(items.unpromote(source));
    assert.isNotNull((yield* items.unpromoteItem({ projectId, id: item.id })).removedAt);
    assert.isEmpty(yield* items.listItems({ projectId }));
    yield* Effect.flip(
      items.recordDecision({ projectId: ProjectId.make("missing"), title: "bad" }),
    );
    yield* sql`UPDATE projection_projects SET deleted_at='now' WHERE project_id=${projectId}`;
    yield* Effect.flip(items.recordDecision({ projectId, title: "bad" }));
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "settles archived and deleted waits but preserves a worker on an unused-only delete",
  () => {
    const controller = Quiescence.makeController();
    return Effect.gen(function* () {
      const { board, lead, spawn, finish, orchestrator, tasks } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      for (const type of ["thread.archive", "thread.delete"] as const) {
        const handle = type.slice(7);
        const child = yield* spawn(handle);
        const wait = yield* board.wait(child, {});
        yield* finish(child.id, "completed");
        yield* orchestrator.dispatch({
          type: "thread.delete",
          threadId: child.id,
          commandId: CommandId.make("keep-" + handle),
          onlyIfUnused: true,
        });
        yield* controller.awaitIdle;
        assert.isTrue(yield* board.hasActiveWait(child.id, child.activeRunId!));
        assert.isNull((yield* tasks).find((t) => t.childThreadId === child.id)!.result);
        yield* orchestrator.dispatch({ type, commandId: CommandId.make(type), threadId: child.id });
        yield* controller.awaitIdle;
        assert.isFalse(yield* board.hasActiveWait(child.id, child.activeRunId!));
        assert.isNotNull((yield* tasks).find((t) => t.childThreadId === child.id)!.completedAt);
        yield* sql`INSERT INTO pts_board_waits(child_thread_id,parent_thread_id,run_id,board_seq,created_at)
          VALUES(${child.id},${parentThreadId},${child.activeRunId},${wait.seq},'now')`;
        yield* assertInactiveSwarm("retired");
        const mention = yield* board.post(lead, {
          kind: "message",
          body: "Hello",
          toHandles: [handle],
        });
        assert.isEmpty(mention.woken);
        assert.isFalse(yield* board.hasActiveWait(child.id, child.activeRunId!));
      }
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("archive-board"),
        threadId: parentThreadId,
      });
      yield* Effect.flip(board.read(lead, {}));
    }).pipe(
      Effect.provide(testLayer),
      Effect.provideService(Quiescence.Quiescence, controller.tracker),
    );
  },
);

it.effect("checks membership for MCP promotions and only retires registered workers", () =>
  Effect.gen(function* () {
    const { board, lead, spawn, items } = yield* setup;
    const { seq } = yield* board.post(lead, { kind: "decision", body: "Test" });
    const child = yield* spawn("pending", { register: false });
    const retire = board.post(lead, {
      kind: "retire",
      payload: { handle: "pending" },
      body: "Retire",
    });
    yield* Effect.flip(retire);
    const call = Effect.fn("test.boardTool")(
      function* (tool: "pts_board_promote" | "pts_board_unpromote") {
        const toolkit = yield* PtsToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(Handlers.layer)),
        );
        const results = yield* toolkit.handle(tool, { seq }).pipe(Stream.unwrap, Stream.runCollect);
        return results.at(-1)?.result;
      },
      Effect.provideService(McpInvocationContext, {
        environmentId: EnvironmentId.make("local"),
        requestNamespace: "test",
        thread: { threadId: child.id, providerInstanceId: instanceId, providerSessionId: "test" },
        client: undefined,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 0,
      }),
    );
    for (const tool of ["pts_board_promote", "pts_board_unpromote"] as const)
      assert.include(yield* call(tool), { code: "invalid_request" });
    yield* board.post(lead, {
      kind: "spawn",
      payload: { handle: "pending", childThreadId: child.id },
      body: "Register",
    });
    yield* Effect.flip(board.read({ ...child, projectId: ProjectId.make("other") }, {}));
    assert.include(yield* call("pts_board_promote"), { title: "Test" });
    yield* retire;
    for (const tool of ["pts_board_promote", "pts_board_unpromote"] as const)
      assert.include(yield* call(tool), { code: "invalid_request" });
    assert.lengthOf(yield* items.listItems({ projectId }), 1);
    yield* Effect.flip(board.wait(child, {}));
  }).pipe(Effect.provide(testLayer)),
);

it.effect("persists draft scale before the first turn and rejects writes after deletion", () =>
  Effect.gen(function* () {
    const meta = yield* PtsProjectMetaService;
    yield* meta.setThreadScale({ threadId: parentThreadId, scale: "swarm" });
    yield* setup;
    assert.equal((yield* meta.getThreadScale(parentThreadId)).scale, "swarm");
    assert.include(
      yield* (yield* Policy.GetProjectTurnContext)(projectId, parentThreadId),
      "Work scale: swarm",
    );
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE thread_id=${parentThreadId}`;
    yield* Effect.flip(meta.setThreadScale({ threadId: parentThreadId, scale: "single" }));
  }).pipe(Effect.provide(testLayer)),
);

it.effect("applies project settings to new threads, swarm records and per-turn context", () =>
  Effect.gen(function* () {
    const { orchestrator, board, spawn, tasks } = yield* setup;
    const meta = yield* PtsProjectMetaService;
    const settings = yield* PtsSettingsService;
    yield* meta.patch({ projectId, options: { defaultWorktreeMode: "inherit" } });
    yield* settings.patch({ defaultScale: "single", worktree: "branch" });
    assert.equal(yield* meta.resolveWorktreeMode(projectId), "branch");
    yield* settings.patch({ worktree: "share" });
    assert.equal(yield* meta.resolveWorktreeMode(projectId), "share");
    yield* meta.patch({
      projectId,
      instructions: "Keep tests",
      initialGoal: "Ship",
      options: { defaultWorktreeMode: "branch" },
    });
    yield* spawn("branch");
    assert.equal((yield* board.listPosts(parentThreadId))[0]?.payload.worktreeMode, "branch");
    const context = yield* Policy.GetProjectTurnContext;
    assert.equal((yield* meta.getThreadScale(parentThreadId)).scale, "single");
    assert.include(yield* context(projectId, parentThreadId), "Work scale: single");
    yield* meta.setThreadScale({ threadId: parentThreadId, scale: "swarm" });
    const expected =
      "<project-context>\nKeep tests\nInitial goal: Ship\nWork scale: swarm\n</project-context>";
    assert.equal(yield* context(projectId, parentThreadId), expected);
    assert.equal(yield* context(projectId, parentThreadId), expected);
    yield* meta.patch({ projectId, pausedAt: "now" });
    const blocked = yield* Effect.flip(
      orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("new-paused"),
        threadId: ThreadId.make("new-paused"),
        projectId,
        title: "New",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      }),
    );
    assert.equal(blocked._tag, "OrchestratorCommandRejectedError");
    const fork = yield* Effect.flip(
      orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-paused"),
        sourceThreadId: parentThreadId,
        targetThreadId: ThreadId.make("fork-paused"),
        sourcePoint: { type: "latest_stable" },
        createdBy: "user",
        creationSource: "web",
      }),
    );
    const delegated = yield* Effect.flip(spawn("denied"));
    for (const failure of [fork, delegated]) {
      assert.instanceOf(failure, Orchestrator.OrchestratorCommandRejectedError);
      assert.equal(failure.cause, "Project is paused.");
    }
    assert.lengthOf(yield* tasks, 1);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("continue-paused"),
      threadId: parentThreadId,
      messageId: MessageId.make("continue-paused"),
      text: "Continue",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    });
  }).pipe(Effect.provide(testLayer)),
);
