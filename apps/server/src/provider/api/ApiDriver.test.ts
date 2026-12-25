import { expect, it } from "@effect/vitest";
import {
  CheckpointId,
  MessageId,
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ApiProviderSettings } from "@t3tools/contracts/settings";
import {
  ProviderAdapterOpenSessionError,
  type ProviderAdapterEvent,
  type ProviderAdapterSessionRuntime,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { describe } from "vite-plus/test";
import { makeProviderSession } from "../../../testkit/PersistenceFixtures.ts";
import { ClaudeProviderCapabilities } from "../../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import {
  ApiDriver,
  buildApiProviderModels,
  makeApiRuntimeFailureHandler,
  stampApiAdapterEvent,
  stampApiProviderSnapshot,
  wrapApiOrchestrationAdapter,
  wrapApiSessionRuntime,
} from "../Drivers/ApiDriver.ts";
import * as ApiModelCatalogCache from "./ApiModelCatalogCache.ts";

const INSTANCE_ID = ProviderInstanceId.make("api-openai-1");
const API_DRIVER = ProviderDriverKind.make("api");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const decodeApiSettings = Schema.decodeEffect(ApiProviderSettings);

const failedTurn = (message: string): ProviderAdapterEvent => ({
  type: "turn.terminal",
  driver: CLAUDE_DRIVER,
  providerThreadId: ProviderThreadId.make("pt"),
  providerTurnId: ProviderTurnId.make("turn"),
  runOrdinal: PositiveInt.make(1),
  failureItemOrdinal: PositiveInt.make(1),
  status: "failed",
  threadDisposition: "reusable",
  failure: { class: "provider_error", message, code: null, retryable: false },
});

function eventRuntime(
  providerSession: OrchestrationV2ProviderSession,
  events: ReadonlyArray<ProviderAdapterEvent>,
): ProviderAdapterSessionRuntime {
  return {
    instanceId: providerSession.providerInstanceId,
    driver: providerSession.driver,
    providerSessionId: providerSession.id,
    providerSession,
    events: Stream.fromIterable(events),
    subscribeEvents: (accept) =>
      Effect.succeed({
        events: Stream.fromIterable(accept ? events.filter(accept) : events),
        close: Effect.void,
      }),
    ensureThread: () => Effect.die("unused"),
    resumeThread: () => Effect.die("unused"),
    startTurn: () => Effect.void,
    steerTurn: () => Effect.void,
    interruptTurn: () => Effect.void,
    respondToRuntimeRequest: () => Effect.void,
    readThreadSnapshot: () => Effect.die("unused"),
    rollbackThread: () => Effect.die("unused"),
    forkThread: () => Effect.die("unused"),
  };
}

const makeRawSnapshot = (overrides?: Partial<ServerProvider>): ServerProvider => ({
  instanceId: INSTANCE_ID,
  driver: ProviderDriverKind.make("codex"),
  displayName: "Codex",
  enabled: true,
  installed: true,
  version: "0.160.0",
  status: "warning",
  auth: { status: "unauthenticated", type: "oauth", label: "ChatGPT" },
  setup: { canAuthenticate: true, canInstall: true },
  checkedAt: "2026-12-25T00:00:00.000Z",
  message: "Sign in to Codex.",
  models: [{ slug: "gpt-4o-mini", name: "GPT-4o mini", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
  usageLimits: { checkedAt: "2026-12-25T00:00:00.000Z", windows: [] },
  ...overrides,
});

describe("ApiDriver", () => {
  it.effect(
    "requires sign-in without a key and records only runtime credit failures with a key",
    () =>
      Effect.gen(function* () {
        const cache = yield* ApiModelCatalogCache.ApiModelCatalogCache;
        const apiKey = "sk-runtime-test";
        const config = yield* decodeApiSettings({
          preset: "anthropic",
          apiKey,
          extraHeaders: [{ key: "X-Tenant", value: "private-tenant" }],
        });
        const fingerprint = ApiModelCatalogCache.apiProviderConfigFingerprint(config);
        const now = yield* DateTime.now;
        const session = makeProviderSession(ProviderSessionId.make("api-session"), now, {
          driver: CLAUDE_DRIVER,
          providerInstanceId: INSTANCE_ID,
        });
        const input = {
          threadId: ThreadId.make("thread"),
          providerSessionId: session.id,
          modelSelection: { instanceId: INSTANCE_ID, model: "claude-test" },
          runtimePolicy: {
            runtimeMode: "approval-required",
            interactionMode: "default",
            cwd: "/repo",
          },
        } as const;
        const adapter = {
          instanceId: INSTANCE_ID,
          driver: CLAUDE_DRIVER,
          getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
          planSelectionTransition: () => Effect.die("unused"),
          openSession: () =>
            Effect.succeed(
              eventRuntime(session, [
                failedTurn("404 model_not_found"),
                failedTurn(
                  "Credit balance is too low for " + apiKey + " private-tenant private prompt",
                ),
              ]),
            ),
        };
        const missing = yield* wrapApiOrchestrationAdapter(adapter, CLAUDE_DRIVER, "")
          .openSession(input)
          .pipe(Effect.flip);
        expect(missing).toBeInstanceOf(ProviderAdapterOpenSessionError);
        expect(missing).toMatchObject({ requiresSignIn: true, driver: API_DRIVER });
        const runtime = yield* wrapApiOrchestrationAdapter(
          adapter,
          CLAUDE_DRIVER,
          apiKey,
          makeApiRuntimeFailureHandler(cache, INSTANCE_ID, config),
        ).openSession(input);
        yield* runtime.events.pipe(Stream.take(1), Stream.runDrain);
        expect(yield* cache.getDepletion(INSTANCE_ID, fingerprint)).toBeUndefined();
        yield* Stream.runDrain(runtime.events);
        expect(yield* cache.getDepletion(INSTANCE_ID, fingerprint)).toEqual({
          fingerprint,
          checkedAt: DateTime.formatIso(now),
          detail: "Credit balance depleted during turn.",
        });
      }).pipe(Effect.provide(ApiModelCatalogCache.layer)),
  );

  it.effect(
    "observes only accepted subscription errors and keeps delivering if the hook fails",
    () =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const session = makeProviderSession(ProviderSessionId.make("api-session"), now, {
          driver: CLAUDE_DRIVER,
          providerInstanceId: INSTANCE_ID,
        });
        const failures: string[] = [];
        const subscribed = wrapApiSessionRuntime(
          eventRuntime(session, [
            failedTurn("filtered"),
            {
              type: "turn_item.updated",
              driver: CLAUDE_DRIVER,
              turnItem: {
                id: TurnItemId.make("error"),
                threadId: ThreadId.make("thread"),
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: PositiveInt.make(1),
                status: "failed",
                title: null,
                type: "error",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                failure: {
                  class: "provider_error",
                  message: "Insufficient credit",
                  code: null,
                  retryable: false,
                },
              },
            },
          ]),
          CLAUDE_DRIVER,
          (message) => {
            failures.push(message);
            return Effect.die("hook failure");
          },
        );
        const subscription = yield* subscribed.subscribeEvents!(
          (event) => event.driver === API_DRIVER && event.type === "turn_item.updated",
        );
        expect(yield* Stream.runCollect(subscription.events)).toHaveLength(1);
        expect(failures).toEqual(["Insufficient credit"]);
      }),
  );

  it("declares multi-instance api driver metadata without a default instance", () => {
    expect(ApiDriver.driverKind).toBe(API_DRIVER);
    expect(ApiDriver.metadata).toEqual({
      displayName: "Custom API",
      supportsMultipleInstances: true,
      hasDefaultInstance: false,
    });
  });

  it("keeps deleted models out of saved lists even when the cache or preset includes them", () => {
    const edited = {
      optionDescriptors: [{ type: "boolean", id: "custom", label: "Custom" }],
    } as const;
    const models = buildApiProviderModels({
      preset: "openai",
      modelsFetched: true,
      cachedModels: [{ slug: "gpt-4o-mini", name: "Deleted" }],
      customModels: [
        "custom-router-model",
        { slug: "gpt-5-test", name: "My model", capabilities: edited },
      ],
      delegatedModels: [
        {
          slug: "gpt-5-test",
          name: "Original",
          isCustom: false,
          supportsTextGeneration: false,
          supportsAudioInput: true,
          capabilities: { optionDescriptors: [] },
        },
      ],
    });
    expect(models).toEqual([
      {
        slug: "custom-router-model",
        name: "custom-router-model",
        isCustom: true,
        capabilities: null,
      },
      {
        slug: "gpt-5-test",
        name: "My model",
        isCustom: true,
        isDefault: true,
        supportsTextGeneration: false,
        supportsAudioInput: true,
        capabilities: edited,
      },
    ]);
    const withoutCache = buildApiProviderModels({
      preset: "anthropic",
      modelsFetched: false,
      cachedModels: [],
      customModels: ["claude-sonnet-test"],
      delegatedModels: [
        { slug: "claude-sonnet-test", name: "Sonnet", isCustom: false, capabilities: edited },
      ],
    });
    expect(withoutCache).toMatchObject([
      { slug: "claude-sonnet-test", isCustom: true, isDefault: true, capabilities: null },
    ]);
  });

  it("uses cache or preset only before the first fetch and keeps the last model deleted", () => {
    const cached = buildApiProviderModels({
      preset: "openai",
      modelsFetched: false,
      cachedModels: [
        { slug: "chatgpt-4o-latest", name: "ChatGPT 4o" },
        { slug: "gpt-5.4", name: "GPT-5.4" },
      ],
      customModels: [],
    });
    expect(cached.find((model) => model.isDefault)?.slug).toBe("gpt-5.4");
    expect(cached[1]?.capabilities?.optionDescriptors?.[0]?.id).toBe("reasoningEffort");
    expect(
      buildApiProviderModels({
        preset: "anthropic",
        modelsFetched: false,
        cachedModels: [],
        customModels: [],
      }),
    ).toMatchObject([{ slug: "claude-haiku-4-5", isDefault: true, isCustom: false }]);
    expect(
      buildApiProviderModels({
        preset: "anthropic",
        modelsFetched: true,
        cachedModels: [],
        customModels: [],
      }),
    ).toEqual([]);
  });

  it("stamps api identity, warns on empty apiKey, and marks ready when installed with key", () => {
    const emptyKeySnapshot = stampApiProviderSnapshot({
      raw: makeRawSnapshot(),
      modelsFetched: false,
      instanceId: INSTANCE_ID,
      displayName: "OpenAI API",
      accentColor: "#10a37f",
      continuationGroupKey: `api:instance:${INSTANCE_ID}`,
      enabled: true,
      preset: "openai",
      apiKey: "",
      baseUrl: "",
      cachedModels: [],
      customModels: [],
    });
    expect(emptyKeySnapshot.driver).toBe(API_DRIVER);
    expect(emptyKeySnapshot.status).toBe("warning");
    expect(emptyKeySnapshot.auth).toEqual({
      status: "unauthenticated",
      type: "api-key",
      label: "OpenAI API",
    });
    expect(emptyKeySnapshot.usageLimits).toBeUndefined();
    expect(emptyKeySnapshot.setup?.canAuthenticate).toBe(false);

    const readySnapshot = stampApiProviderSnapshot({
      raw: makeRawSnapshot(),
      modelsFetched: true,
      instanceId: INSTANCE_ID,
      displayName: "Proxy OpenAI",
      accentColor: undefined,
      continuationGroupKey: `api:instance:${INSTANCE_ID}`,
      enabled: true,
      preset: "openai",
      apiKey: "sk-live",
      baseUrl: "https://gateway.example/v1",
      cachedModels: [{ slug: "gpt-4.1", name: "GPT-4.1" }],
      customModels: [],
    });
    expect(readySnapshot.status).toBe("ready");
    expect(readySnapshot.message).toBeUndefined();
    expect(readySnapshot.auth).toEqual({
      status: "authenticated",
      type: "api-key",
      label: "OpenAI API",
      endpoint: "https://gateway.example",
    });
    expect(readySnapshot.models).toEqual([]);
  });

  it("rewrites delegated adapter events to carry the api driver kind", () => {
    const now = DateTime.makeUnsafe("2026-12-25T00:00:00.000Z");
    const stamped = stampApiAdapterEvent(
      {
        type: "provider_session.updated",
        driver: CLAUDE_DRIVER,
        providerSession: {
          id: ProviderSessionId.make("sess-1"),
          driver: CLAUDE_DRIVER,
          providerInstanceId: INSTANCE_ID,
          status: "ready",
          cwd: "/repo",
          model: "claude-haiku-4-5",
          capabilities: ClaudeProviderCapabilities,
          extensionStatuses: [],
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      },
      CLAUDE_DRIVER,
    );
    expect(stamped.driver).toBe(API_DRIVER);
    if (stamped.type === "provider_session.updated") {
      expect(stamped.providerSession.driver).toBe(API_DRIVER);
    }
  });

  it.effect(
    "bidirectionally rewrites providerThread, nativeConversationHeadRef, and turns across rollbackThread, startTurn, resumeThread, and forkThread",
    () =>
      Effect.gen(function* () {
        const now = DateTime.makeUnsafe("2026-12-25T00:00:00.000Z");
        const seenStartTurnDrivers: Array<string | undefined> = [];
        const seenResumeDrivers: Array<string | undefined> = [];
        const seenRollbackTurnDrivers: Array<string | undefined> = [];
        const seenForkTurnDrivers: Array<string | undefined> = [];

        const makeDelegateThread = (
          headNativeId: string | null,
        ): OrchestrationV2ProviderThread => ({
          id: ProviderThreadId.make("pt-1"),
          driver: CLAUDE_DRIVER,
          providerInstanceId: INSTANCE_ID,
          providerSessionId: ProviderSessionId.make("sess-1"),
          appThreadId: ThreadId.make("thread-1"),
          ownerNodeId: NodeId.make("node-1"),
          nativeThreadRef: { driver: CLAUDE_DRIVER, nativeId: "native-sess-1", strength: "strong" },
          nativeConversationHeadRef:
            headNativeId === null
              ? null
              : { driver: CLAUDE_DRIVER, nativeId: headNativeId, strength: "strong" },
          status: "idle",
          firstRunOrdinal: PositiveInt.make(1),
          lastRunOrdinal: PositiveInt.make(1),
          handoffIds: [],
          forkedFrom: null,
          pendingBackgroundTasks: [],
          contextUsage: null,
          nativeMetadata: null,
          goal: null,
          createdAt: now,
          updatedAt: now,
        });

        const delegateRuntime: ProviderAdapterSessionRuntime = {
          instanceId: INSTANCE_ID,
          driver: CLAUDE_DRIVER,
          providerSessionId: ProviderSessionId.make("sess-1"),
          providerSession: {
            id: ProviderSessionId.make("sess-1"),
            driver: CLAUDE_DRIVER,
            providerInstanceId: INSTANCE_ID,
            status: "ready",
            cwd: "/repo",
            model: "claude-haiku-4-5",
            capabilities: ClaudeProviderCapabilities,
            extensionStatuses: [],
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.empty,
          ensureThread: () => Effect.succeed(makeDelegateThread(null)),
          resumeThread: (input) =>
            Effect.sync(() => {
              seenResumeDrivers.push(input.providerThread.nativeConversationHeadRef?.driver);
              return input.providerThread;
            }),
          startTurn: (input) =>
            Effect.sync(() => {
              seenStartTurnDrivers.push(input.providerThread.nativeConversationHeadRef?.driver);
            }),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: (input) =>
            Effect.succeed({
              providerThread: input.providerThread,
              messages: [],
              runtimeRequests: [],
            }),
          rollbackThread: (input) =>
            Effect.sync(() => {
              seenRollbackTurnDrivers.push(input.providerThreadTurns[0]?.nativeTurnRef?.driver);
              if (input.target.type === "provider_turn") {
                seenRollbackTurnDrivers.push(input.target.providerTurn.nativeTurnRef?.driver);
              }
              return {
                providerThread: makeDelegateThread("head-uuid-after-rollback"),
                messages: [],
                runtimeRequests: [],
              };
            }),
          forkThread: (input) =>
            Effect.sync(() => {
              seenForkTurnDrivers.push(input.sourceProviderThread.nativeThreadRef?.driver);
              seenForkTurnDrivers.push(input.sourceProviderTurns?.[0]?.nativeTurnRef?.driver);
              return makeDelegateThread("forked-head");
            }),
        };

        const wrapped = wrapApiSessionRuntime(delegateRuntime, CLAUDE_DRIVER);
        const apiTurn: OrchestrationV2ProviderTurn = {
          id: ProviderTurnId.make("turn-1"),
          providerThreadId: ProviderThreadId.make("pt-1"),
          nodeId: NodeId.make("node-1"),
          runAttemptId: RunAttemptId.make("attempt-1"),
          nativeTurnRef: { driver: API_DRIVER, nativeId: "msg-uuid-1", strength: "strong" },
          nativeThreadRef: { driver: API_DRIVER, nativeId: "native-sess-1", strength: "strong" },
          ordinal: PositiveInt.make(1),
          status: "completed",
          startedAt: now,
          completedAt: now,
        };

        const ensured = yield* wrapped.ensureThread({
          threadId: ThreadId.make("thread-1"),
          modelSelection: { instanceId: INSTANCE_ID, model: "claude-haiku-4-5" },
          runtimePolicy: {
            runtimeMode: "approval-required",
            interactionMode: "default",
            cwd: "/repo",
          },
        });
        expect(ensured.driver).toBe(API_DRIVER);
        expect(ensured.nativeThreadRef?.driver).toBe(API_DRIVER);

        // 1. Rollback produces an "api"-stamped nativeConversationHeadRef and passes "claudeAgent" turns to delegate.
        const rolledBack = yield* wrapped.rollbackThread({
          providerThread: ensured,
          providerThreadTurns: [apiTurn],
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("cp-1"),
            appRunOrdinal: 1,
            providerTurn: apiTurn,
          },
        });
        expect(rolledBack.providerThread.driver).toBe(API_DRIVER);
        expect(rolledBack.providerThread.nativeConversationHeadRef).toEqual({
          driver: API_DRIVER,
          nativeId: "head-uuid-after-rollback",
          strength: "strong",
        });
        expect(seenRollbackTurnDrivers).toEqual([CLAUDE_DRIVER, CLAUDE_DRIVER]);

        // 2. Next startTurn / resumeThread / forkThread unrewrites "api" back to "claudeAgent" for ClaudeAdapter.
        yield* wrapped.startTurn({
          appThread: {
            id: ThreadId.make("thread-1"),
            projectId: ProjectId.make("proj-1"),
            title: "Test",
            createdAt: now,
            updatedAt: now,
          } as unknown as OrchestrationV2AppThread,
          threadId: ThreadId.make("thread-1"),
          runId: RunId.make("run-2"),
          runOrdinal: 2,
          providerTurnOrdinal: 2,
          attemptId: RunAttemptId.make("attempt-2"),
          rootNodeId: NodeId.make("node-2"),
          providerThread: rolledBack.providerThread,
          message: {
            messageId: MessageId.make("msg-2"),
            text: "continue",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
          modelSelection: { instanceId: INSTANCE_ID, model: "claude-haiku-4-5" },
          runtimePolicy: {
            runtimeMode: "approval-required",
            interactionMode: "default",
            cwd: "/repo",
          },
        });
        expect(seenStartTurnDrivers).toEqual([CLAUDE_DRIVER]);

        const resumed = yield* wrapped.resumeThread({
          providerThread: rolledBack.providerThread,
        });
        expect(seenResumeDrivers).toEqual([CLAUDE_DRIVER]);
        expect(resumed.nativeConversationHeadRef?.driver).toBe(API_DRIVER);

        const forked = yield* wrapped.forkThread({
          sourceProviderThread: rolledBack.providerThread,
          sourceProviderTurns: [apiTurn],
          targetThreadId: ThreadId.make("thread-2"),
        });
        expect(seenForkTurnDrivers).toEqual([CLAUDE_DRIVER, CLAUDE_DRIVER]);
        expect(forked.driver).toBe(API_DRIVER);
        expect(forked.nativeConversationHeadRef?.driver).toBe(API_DRIVER);
      }),
  );

  it.effect(
    "preserves original turnItem identity for onTurnItemDelivered and exposes dynamic providerSession updates",
    () =>
      Effect.gen(function* () {
        const now = DateTime.makeUnsafe("2026-12-25T00:00:00.000Z");
        const CODEX_DRIVER = ProviderDriverKind.make("codex");
        const delivered: Array<OrchestrationV2TurnItem> = [];
        let currentSession: OrchestrationV2ProviderSession = {
          id: ProviderSessionId.make("sess-codex-1"),
          driver: CODEX_DRIVER,
          providerInstanceId: INSTANCE_ID,
          status: "starting",
          cwd: "/repo",
          model: "gpt-4.1",
          capabilities: ClaudeProviderCapabilities,
          extensionStatuses: [],
          startupPhase: "launch",
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };

        const unchangedItem: OrchestrationV2TurnItem = {
          id: TurnItemId.make("item-unchanged"),
          threadId: ThreadId.make("thread-1"),
          runId: RunId.make("run-1"),
          providerThreadId: ProviderThreadId.make("pt-1"),
          providerTurnId: ProviderTurnId.make("turn-1"),
          nodeId: NodeId.make("node-1"),
          parentItemId: null,
          ordinal: PositiveInt.make(1),
          nativeItemRef: null,
          type: "reasoning",
          status: "completed",
          title: null,
          text: "thinking",
          streaming: false,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
        };
        const rewrittenItem: OrchestrationV2TurnItem = {
          id: TurnItemId.make("item-rewritten"),
          threadId: ThreadId.make("thread-1"),
          runId: RunId.make("run-1"),
          providerThreadId: ProviderThreadId.make("pt-1"),
          providerTurnId: ProviderTurnId.make("turn-1"),
          nodeId: NodeId.make("node-1"),
          parentItemId: null,
          ordinal: PositiveInt.make(2),
          nativeItemRef: { driver: CODEX_DRIVER, nativeId: "native-item-2", strength: "strong" },
          type: "reasoning",
          status: "completed",
          title: null,
          text: "done",
          streaming: false,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
        };

        const delegateRuntime: ProviderAdapterSessionRuntime = {
          ...eventRuntime(currentSession, [
            {
              type: "turn_item.updated" as const,
              driver: CODEX_DRIVER,
              turnItem: unchangedItem,
            },
            {
              type: "turn_item.updated" as const,
              driver: CODEX_DRIVER,
              turnItem: rewrittenItem,
            },
          ]),
          get providerSession() {
            return currentSession;
          },
          onTurnItemDelivered: (item) => {
            delivered.push(item);
          },
        };

        const wrapped = wrapApiSessionRuntime(delegateRuntime, CODEX_DRIVER);

        // Dynamic providerSession getter reflects live updates while rewriting driver to "api".
        expect(wrapped.providerSession.driver).toBe(API_DRIVER);
        expect(wrapped.providerSession.status).toBe("starting");
        expect(wrapped.providerSession.startupPhase).toBe("launch");
        currentSession = {
          ...currentSession,
          status: "ready",
          startupPhase: "ready_check",
        };
        expect(wrapped.providerSession.driver).toBe(API_DRIVER);
        expect(wrapped.providerSession.status).toBe("ready");
        expect(wrapped.providerSession.startupPhase).toBe("ready_check");

        // Emitted turn_item.updated preserves exact identity when unchanged and maps back via WeakMap when rewritten.
        const emitted = yield* Stream.runCollect(wrapped.events);
        expect(emitted).toHaveLength(2);
        const first = emitted[0]!;
        const second = emitted[1]!;
        expect(first.type).toBe("turn_item.updated");
        expect(second.type).toBe("turn_item.updated");
        if (first.type === "turn_item.updated" && second.type === "turn_item.updated") {
          expect(first.turnItem).toBe(unchangedItem);
          expect(second.turnItem).not.toBe(rewrittenItem);
          expect(second.turnItem.nativeItemRef?.driver).toBe(API_DRIVER);

          wrapped.onTurnItemDelivered?.(first.turnItem);
          wrapped.onTurnItemDelivered?.(second.turnItem);
          expect(delivered).toHaveLength(2);
          expect(delivered[0]).toBe(unchangedItem);
          expect(delivered[1]).toBe(rewrittenItem);
        }
      }),
  );
});
