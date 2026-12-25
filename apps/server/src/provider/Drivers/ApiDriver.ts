import type { ApiProviderPreset } from "@t3tools/contracts/apiProvider";
import { TextGenerationError } from "@t3tools/contracts/git";
import type { CustomModelSetting } from "@t3tools/contracts/model";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderRef,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  ProviderDriverKind,
  type ResolvedProviderInstanceEnvironment,
} from "@t3tools/contracts/providerInstance";
import type {
  ServerProvider,
  ServerProviderAuth,
  ServerProviderModel,
} from "@t3tools/contracts/server";
import {
  AntigravitySettings,
  ApiProviderSettings,
  ClaudeSettings,
  CodexSettings,
} from "@t3tools/contracts/settings";
import { settingsSecretLiteral } from "@t3tools/contracts/settingsSecretValue";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import {
  ProviderAdapterOpenSessionError,
  type ProviderAdapter,
  type ProviderAdapterEvent,
  type ProviderAdapterSessionRuntime,
  type ProviderAdapterThreadSnapshot,
} from "@t3tools/provider-core/server/ProviderAdapter";
import type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { readCustomModelEntries } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import { ProviderDriverError } from "../Errors.ts";
import * as ApiModelCatalogCache from "../api/ApiModelCatalogCache.ts";
import {
  formatCliArgs,
  isExcludedApiCredentialEnvKey,
  makeApiIsolatedExec,
  scrubApiCredentialEnvironment,
} from "../api/apiIsolatedExec.ts";
import type { ApiModelEntry } from "../api/apiModels.ts";
import { API_PRESETS } from "../api/apiPresets.ts";
import { AntigravityDriver, type AntigravityDriverEnv } from "./AntigravityDriver.ts";
import { ClaudeDriver, type ClaudeDriverEnv } from "./ClaudeDriver.ts";
import { CodexDriver, type CodexDriverEnv } from "./CodexDriver.ts";

const DRIVER_KIND = ProviderDriverKind.make("api");
const MISSING_API_KEY_MESSAGE = "Enter an API key in Settings to use this API provider.";

const PRESET_LABELS: Readonly<Record<ApiProviderPreset, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
};

const PREFERRED_DEFAULT_PATTERNS: Readonly<Record<ApiProviderPreset, RegExp>> = {
  openai: /^(gpt-5|gpt-4\.1|gpt-4o|o4-|o3|codex-)/i,
  anthropic: /^claude-(sonnet|opus|haiku)/i,
  gemini: /^gemini-2\.5-(pro|flash)/i,
};

const decodeApiProviderSettings = Schema.decodeSync(ApiProviderSettings);
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);
const decodeCodexSettings = Schema.decodeSync(CodexSettings);
const decodeAntigravitySettings = Schema.decodeSync(AntigravitySettings);

export type ApiDriverEnv =
  | ClaudeDriverEnv
  | CodexDriverEnv
  | AntigravityDriverEnv
  | ApiModelCatalogCache.ApiModelCatalogCache;

function customEndpointOrigin(preset: ApiProviderPreset, baseUrl: string): string | undefined {
  const trimmed = baseUrl.trim();
  if (!trimmed) return undefined;
  const parsed = URL.parse(trimmed);
  if (parsed === null || !/^https?:$/.test(parsed.protocol)) return undefined;
  const defaultOrigin = URL.parse(API_PRESETS[preset].baseUrl)?.origin;
  return parsed.origin === defaultOrigin ? undefined : parsed.origin;
}

function selectDefaultModelIndex(
  preset: ApiProviderPreset,
  models: ReadonlyArray<ServerProviderModel>,
): number {
  const preferredSlug = API_PRESETS[preset].models[0];
  if (preferredSlug !== undefined) {
    const exactIndex = models.findIndex((model) => model.slug === preferredSlug);
    if (exactIndex !== -1) return exactIndex;
  }
  const preferredPattern = PREFERRED_DEFAULT_PATTERNS[preset];
  const flagshipIndex = models.findIndex(
    (model) => !model.isCustom && preferredPattern.test(model.slug),
  );
  if (flagshipIndex !== -1) return flagshipIndex;
  const firstBuiltInIndex = models.findIndex((model) => !model.isCustom);
  return firstBuiltInIndex !== -1 ? firstBuiltInIndex : 0;
}

export function buildApiProviderModels(input: {
  readonly preset: ApiProviderPreset;
  readonly cachedModels: ReadonlyArray<ApiModelEntry>;
  readonly customModels: ReadonlyArray<CustomModelSetting>;
  readonly delegatedModels?: ReadonlyArray<ServerProviderModel> | undefined;
}): ReadonlyArray<ServerProviderModel> {
  const delegatedBySlug = new Map(
    (input.delegatedModels ?? []).map((model) => [model.slug, model] as const),
  );
  const models = new Map<string, ServerProviderModel>();
  const baseEntries: ReadonlyArray<ApiModelEntry> =
    input.cachedModels.length > 0
      ? input.cachedModels
      : API_PRESETS[input.preset].models.map((slug) => ({ slug, name: slug }));

  for (const entry of baseEntries) {
    const delegated = delegatedBySlug.get(entry.slug);
    models.set(entry.slug, {
      slug: entry.slug,
      name: entry.name,
      isCustom: false,
      ...(delegated?.supportsTextGeneration === undefined
        ? {}
        : { supportsTextGeneration: delegated.supportsTextGeneration }),
      ...(delegated?.supportsAudioInput === undefined
        ? {}
        : { supportsAudioInput: delegated.supportsAudioInput }),
      capabilities: delegated?.capabilities ?? null,
    });
  }

  for (const entry of readCustomModelEntries(input.customModels)) {
    const existing = models.get(entry.slug);
    if (existing !== undefined) {
      models.set(entry.slug, {
        ...existing,
        ...(entry.name !== entry.slug ? { name: entry.name } : {}),
        ...(entry.capabilities !== undefined ? { capabilities: entry.capabilities } : {}),
      });
      continue;
    }
    const delegated = delegatedBySlug.get(entry.slug);
    models.set(entry.slug, {
      slug: entry.slug,
      name: entry.name,
      isCustom: true,
      capabilities: entry.capabilities ?? delegated?.capabilities ?? null,
    });
  }

  const list = [...models.values()];
  if (list.length > 0 && !list.some((model) => model.isDefault === true)) {
    const defaultIndex = selectDefaultModelIndex(input.preset, list);
    return list.map((model, index) =>
      index === defaultIndex ? { ...model, isDefault: true } : model,
    );
  }
  return list;
}

function rewriteProviderRef(
  ref: OrchestrationV2ProviderRef | null,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): OrchestrationV2ProviderRef | null {
  return ref === null || ref.driver !== from ? ref : { ...ref, driver: to };
}

function rewriteOptionalProviderRef(
  ref: OrchestrationV2ProviderRef | undefined,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): OrchestrationV2ProviderRef | undefined {
  return ref === undefined || ref.driver !== from ? ref : { ...ref, driver: to };
}

function rewriteProviderSession(
  session: OrchestrationV2ProviderSession,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): OrchestrationV2ProviderSession {
  return session.driver === from ? { ...session, driver: to } : session;
}

function rewriteProviderThread(
  thread: OrchestrationV2ProviderThread,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): OrchestrationV2ProviderThread {
  return {
    ...thread,
    driver: thread.driver === from ? to : thread.driver,
    nativeThreadRef: rewriteProviderRef(thread.nativeThreadRef, from, to),
    nativeConversationHeadRef: rewriteProviderRef(thread.nativeConversationHeadRef, from, to),
  };
}

function rewriteProviderTurn(
  turn: OrchestrationV2ProviderTurn,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): OrchestrationV2ProviderTurn {
  const nativeThreadRef = rewriteOptionalProviderRef(turn.nativeThreadRef, from, to);
  return {
    ...turn,
    nativeTurnRef: rewriteProviderRef(turn.nativeTurnRef, from, to),
    ...(nativeThreadRef === undefined ? {} : { nativeThreadRef }),
  };
}

function rewriteSubagent(
  subagent: OrchestrationV2Subagent,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): OrchestrationV2Subagent {
  return {
    ...subagent,
    driver: subagent.driver === from ? to : subagent.driver,
    nativeTaskRef: rewriteProviderRef(subagent.nativeTaskRef, from, to),
  };
}

function rewriteExecutionNode(
  node: OrchestrationV2ExecutionNode,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): OrchestrationV2ExecutionNode {
  return {
    ...node,
    nativeItemRef: rewriteProviderRef(node.nativeItemRef, from, to),
  };
}

function rewriteRuntimeRequest(
  request: OrchestrationV2RuntimeRequest,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): OrchestrationV2RuntimeRequest {
  return {
    ...request,
    nativeRequestRef: rewriteProviderRef(request.nativeRequestRef, from, to),
  };
}

function rewriteTurnItem(
  item: OrchestrationV2TurnItem,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): OrchestrationV2TurnItem {
  const nativeItemRef = rewriteProviderRef(item.nativeItemRef, from, to);
  const refChanged = nativeItemRef !== item.nativeItemRef;
  if (item.type === "subagent") {
    const driverChanged = item.driver === from;
    if (!driverChanged && !refChanged) return item;
    return {
      ...item,
      driver: driverChanged ? to : item.driver,
      nativeItemRef,
    };
  }
  if (!refChanged) return item;
  return { ...item, nativeItemRef };
}

function rewriteThreadSnapshot(
  snapshot: ProviderAdapterThreadSnapshot,
  from: ProviderDriverKind,
  to: ProviderDriverKind,
): ProviderAdapterThreadSnapshot {
  return {
    ...snapshot,
    providerThread: rewriteProviderThread(snapshot.providerThread, from, to),
    runtimeRequests: snapshot.runtimeRequests.map((request) =>
      rewriteRuntimeRequest(request, from, to),
    ),
  };
}

export function stampApiAdapterEvent(
  event: ProviderAdapterEvent,
  delegateDriver: ProviderDriverKind,
): ProviderAdapterEvent {
  switch (event.type) {
    case "provider_session.updated":
      return {
        ...event,
        driver: DRIVER_KIND,
        providerSession: rewriteProviderSession(event.providerSession, delegateDriver, DRIVER_KIND),
      };
    case "provider_thread.updated":
      return {
        ...event,
        driver: DRIVER_KIND,
        providerThread: rewriteProviderThread(event.providerThread, delegateDriver, DRIVER_KIND),
      };
    case "provider_turn.updated":
      return {
        ...event,
        driver: DRIVER_KIND,
        providerTurn: rewriteProviderTurn(event.providerTurn, delegateDriver, DRIVER_KIND),
      };
    case "node.updated":
      return {
        ...event,
        driver: DRIVER_KIND,
        node: rewriteExecutionNode(event.node, delegateDriver, DRIVER_KIND),
      };
    case "subagent.updated":
      return {
        ...event,
        driver: DRIVER_KIND,
        subagent: rewriteSubagent(event.subagent, delegateDriver, DRIVER_KIND),
      };
    case "runtime_request.updated":
      return {
        ...event,
        driver: DRIVER_KIND,
        runtimeRequest: rewriteRuntimeRequest(event.runtimeRequest, delegateDriver, DRIVER_KIND),
      };
    case "turn_item.updated":
      return {
        ...event,
        driver: DRIVER_KIND,
        turnItem: rewriteTurnItem(event.turnItem, delegateDriver, DRIVER_KIND),
      };
    default:
      return { ...event, driver: DRIVER_KIND };
  }
}

export function wrapApiSessionRuntime(
  runtime: ProviderAdapterSessionRuntime,
  delegateDriver: ProviderDriverKind,
): ProviderAdapterSessionRuntime {
  const toDelegateThread = (thread: OrchestrationV2ProviderThread) =>
    rewriteProviderThread(thread, DRIVER_KIND, delegateDriver);
  const toApiThread = (thread: OrchestrationV2ProviderThread) =>
    rewriteProviderThread(thread, delegateDriver, DRIVER_KIND);
  const toDelegateTurn = (turn: OrchestrationV2ProviderTurn) =>
    rewriteProviderTurn(turn, DRIVER_KIND, delegateDriver);
  const toApiSnapshot = (snapshot: ProviderAdapterThreadSnapshot) =>
    rewriteThreadSnapshot(snapshot, delegateDriver, DRIVER_KIND);
  const originalTurnItems = new WeakMap<OrchestrationV2TurnItem, OrchestrationV2TurnItem>();
  const toApiEvent = (event: ProviderAdapterEvent) => {
    const stamped = stampApiAdapterEvent(event, delegateDriver);
    if (
      event.type === "turn_item.updated" &&
      stamped.type === "turn_item.updated" &&
      stamped.turnItem !== event.turnItem
    ) {
      originalTurnItems.set(stamped.turnItem, event.turnItem);
    }
    return stamped;
  };

  return {
    ...runtime,
    driver: DRIVER_KIND,
    get providerSession() {
      return rewriteProviderSession(runtime.providerSession, delegateDriver, DRIVER_KIND);
    },
    events: runtime.events.pipe(Stream.map(toApiEvent)),
    ...(runtime.onTurnItemDelivered
      ? {
          onTurnItemDelivered: (item) =>
            runtime.onTurnItemDelivered!(originalTurnItems.get(item) ?? item),
        }
      : {}),
    ...(runtime.subscribeEvents
      ? {
          subscribeEvents: (accept) =>
            runtime.subscribeEvents!(
              accept ? (event) => accept(stampApiAdapterEvent(event, delegateDriver)) : undefined,
            ).pipe(
              Effect.map((subscription) => ({
                ...subscription,
                events: subscription.events.pipe(Stream.map(toApiEvent)),
              })),
            ),
        }
      : {}),
    ...(runtime.hasPendingBackgroundWorkForThread
      ? {
          hasPendingBackgroundWorkForThread: (providerThread, options) =>
            runtime.hasPendingBackgroundWorkForThread!(toDelegateThread(providerThread), options),
        }
      : {}),
    ...(runtime.owesBackgroundWake
      ? {
          owesBackgroundWake: (providerThread) =>
            runtime.owesBackgroundWake!(toDelegateThread(providerThread)),
        }
      : {}),
    ...(runtime.nativeTurnKept
      ? {
          nativeTurnKept: (input) =>
            runtime.nativeTurnKept!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ensureThread: (input) =>
      runtime
        .ensureThread({
          ...input,
          ...(input.existingProviderThread === undefined
            ? {}
            : { existingProviderThread: toDelegateThread(input.existingProviderThread) }),
        })
        .pipe(Effect.map(toApiThread)),
    resumeThread: (input) =>
      runtime
        .resumeThread({
          ...input,
          providerThread: toDelegateThread(input.providerThread),
        })
        .pipe(Effect.map(toApiThread)),
    ...(runtime.endRestartLoad
      ? {
          endRestartLoad: (input) =>
            runtime.endRestartLoad!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.retryRestartLoad
      ? {
          retryRestartLoad: (input) =>
            runtime.retryRestartLoad!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.injectHistory
      ? {
          injectHistory: (input) =>
            runtime.injectHistory!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    startTurn: (input) =>
      runtime.startTurn({
        ...input,
        providerThread: toDelegateThread(input.providerThread),
      }),
    ...(runtime.resumeTurn
      ? {
          resumeTurn: (input) =>
            runtime.resumeTurn!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.compactThread
      ? {
          compactThread: (input) =>
            runtime.compactThread!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.prepareCompaction
      ? {
          prepareCompaction: (input) =>
            runtime.prepareCompaction!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.applyPreparedCompaction
      ? {
          applyPreparedCompaction: (input) =>
            runtime.applyPreparedCompaction!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }).pipe(Effect.map((thread) => (thread === null ? null : toApiThread(thread)))),
        }
      : {}),
    steerTurn: (input) =>
      runtime.steerTurn({
        ...input,
        providerThread: toDelegateThread(input.providerThread),
      }),
    ...(runtime.applyModelSelection
      ? {
          applyModelSelection: (input) =>
            runtime.applyModelSelection!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.applyThreadTitle
      ? {
          applyThreadTitle: (input) =>
            runtime.applyThreadTitle!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.stopTask
      ? {
          stopTask: (input) =>
            runtime.stopTask!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.awaitBackgroundTasks
      ? {
          awaitBackgroundTasks: (input) =>
            runtime.awaitBackgroundTasks!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    interruptTurn: (input) =>
      runtime.interruptTurn({
        ...input,
        providerThread: toDelegateThread(input.providerThread),
      }),
    ...(runtime.unloadThread
      ? {
          unloadThread: (input) =>
            runtime.unloadThread!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.isThreadArchived
      ? {
          isThreadArchived: (providerThread) =>
            runtime.isThreadArchived!(toDelegateThread(providerThread)),
        }
      : {}),
    readThreadSnapshot: (input) =>
      runtime
        .readThreadSnapshot({
          ...input,
          providerThread: toDelegateThread(input.providerThread),
        })
        .pipe(Effect.map(toApiSnapshot)),
    ...(runtime.uploadFeedback
      ? {
          uploadFeedback: (input) =>
            runtime.uploadFeedback!({
              ...input,
              providerThread: toDelegateThread(input.providerThread),
            }),
        }
      : {}),
    ...(runtime.mcpApps
      ? {
          mcpApps: {
            listTools: (input) =>
              runtime.mcpApps!.listTools({
                ...input,
                providerThread: toDelegateThread(input.providerThread),
              }),
            callTool: (input) =>
              runtime.mcpApps!.callTool({
                ...input,
                providerThread: toDelegateThread(input.providerThread),
              }),
            readResource: (input) =>
              runtime.mcpApps!.readResource({
                ...input,
                providerThread: toDelegateThread(input.providerThread),
              }),
          },
        }
      : {}),
    ...(runtime.mcpSignIn
      ? {
          mcpSignIn: {
            start: (input) =>
              runtime.mcpSignIn!.start({
                ...input,
                providerThread: toDelegateThread(input.providerThread),
              }),
            complete: (input) =>
              runtime.mcpSignIn!.complete({
                ...input,
                providerThread: toDelegateThread(input.providerThread),
              }),
            ...(runtime.mcpSignIn.reconnect
              ? {
                  reconnect: (input) =>
                    runtime.mcpSignIn!.reconnect!({
                      ...input,
                      providerThread: toDelegateThread(input.providerThread),
                    }),
                }
              : {}),
          },
        }
      : {}),
    rollbackThread: (input) =>
      runtime
        .rollbackThread({
          ...input,
          providerThread: toDelegateThread(input.providerThread),
          providerThreadTurns: input.providerThreadTurns.map(toDelegateTurn),
          target:
            input.target.type === "provider_turn"
              ? {
                  ...input.target,
                  providerTurn: toDelegateTurn(input.target.providerTurn),
                }
              : input.target,
        })
        .pipe(Effect.map(toApiSnapshot)),
    forkThread: (input) =>
      runtime
        .forkThread({
          ...input,
          sourceProviderThread: toDelegateThread(input.sourceProviderThread),
          ...(input.sourceProviderTurns === undefined
            ? {}
            : { sourceProviderTurns: input.sourceProviderTurns.map(toDelegateTurn) }),
        })
        .pipe(Effect.map(toApiThread)),
  };
}

function wrapApiOrchestrationAdapter(
  adapter: ProviderAdapter["Service"],
  delegateDriver: ProviderDriverKind,
  apiKey: string,
): ProviderAdapter["Service"] {
  return {
    ...adapter,
    driver: DRIVER_KIND,
    openSession: (input) =>
      !apiKey
        ? Effect.fail(
            new ProviderAdapterOpenSessionError({
              driver: DRIVER_KIND,
              providerSessionId: input.providerSessionId,
              cause: MISSING_API_KEY_MESSAGE,
            }),
          )
        : adapter
            .openSession({
              ...input,
              ...(input.resumeFromSession === undefined
                ? {}
                : {
                    resumeFromSession: rewriteProviderSession(
                      input.resumeFromSession,
                      DRIVER_KIND,
                      delegateDriver,
                    ),
                  }),
            })
            .pipe(Effect.map((runtime) => wrapApiSessionRuntime(runtime, delegateDriver))),
  };
}

function missingKeyTextGeneration(): ProviderTextGeneration {
  const fail = (operation: string) =>
    Effect.fail(new TextGenerationError({ operation, detail: MISSING_API_KEY_MESSAGE }));
  return {
    generateTranscriptionPostProcessing: () => fail("generateTranscriptionPostProcessing"),
    generateCommitMessage: () => fail("generateCommitMessage"),
    generatePrContent: () => fail("generatePrContent"),
    generateBranchName: () => fail("generateBranchName"),
    generateThreadTitle: () => fail("generateThreadTitle"),
    generateReviewGuide: () => fail("generateReviewGuide"),
  };
}

export function stampApiProviderSnapshot(input: {
  readonly raw: ServerProvider;
  readonly instanceId: ProviderInstance["instanceId"];
  readonly displayName: string;
  readonly accentColor: string | undefined;
  readonly continuationGroupKey: string;
  readonly enabled: boolean;
  readonly preset: ApiProviderPreset;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly cachedModels: ReadonlyArray<ApiModelEntry>;
  readonly customModels: ReadonlyArray<CustomModelSetting>;
}): ServerProvider {
  const endpoint = customEndpointOrigin(input.preset, input.baseUrl);
  const auth: ServerProviderAuth = {
    status: input.apiKey ? "authenticated" : "unauthenticated",
    type: "api-key",
    label: `${PRESET_LABELS[input.preset]} API`,
    ...(endpoint ? { endpoint } : {}),
  };
  const models = buildApiProviderModels({
    preset: input.preset,
    cachedModels: input.cachedModels,
    customModels: input.customModels,
    delegatedModels: input.raw.models,
  });
  const {
    usageLimits: _usageLimits,
    updateRequiredModels: _updateRequiredModels,
    ...rest
  } = input.raw;
  const base: ServerProvider = {
    ...rest,
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    displayName: input.displayName,
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    continuation: { groupKey: input.continuationGroupKey },
    enabled: input.enabled,
    auth,
    setup: {
      canAuthenticate: false,
      canInstall: input.raw.setup?.canInstall ?? false,
    },
    models,
  };
  if (!input.enabled) {
    return { ...base, status: "disabled" };
  }
  if (!input.apiKey) {
    return {
      ...base,
      status: "warning",
      message: MISSING_API_KEY_MESSAGE,
    };
  }
  if (!base.installed) {
    return base;
  }
  const { message: _delegatedMessage, ...ready } = base;
  return {
    ...ready,
    status: "ready",
  };
}

function buildDelegatedEnvironment(input: {
  readonly baseEnvironment: ResolvedProviderInstanceEnvironment;
  readonly preset: ApiProviderPreset;
  readonly apiKey: string;
  readonly home: string;
  readonly envKey?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly headerEnvEntries?:
    | ReadonlyArray<{ readonly name: string; readonly value: string }>
    | undefined;
}): ResolvedProviderInstanceEnvironment {
  const preserved = input.baseEnvironment.filter(
    (variable) => !isExcludedApiCredentialEnvKey(variable.name),
  );
  const trimmedBaseUrl = input.baseUrl?.trim() || undefined;
  const sensitiveHeaders = (input.headerEnvEntries ?? []).map((entry) => ({
    name: entry.name,
    value: entry.value,
    sensitive: true,
  }));
  if (input.preset === "anthropic") {
    return [
      ...preserved,
      { name: "CLAUDE_CONFIG_DIR", value: input.home, sensitive: false },
      { name: "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB", value: "1", sensitive: false },
      ...(input.apiKey
        ? [{ name: "ANTHROPIC_API_KEY", value: input.apiKey, sensitive: true }]
        : []),
      ...(trimmedBaseUrl
        ? [{ name: "ANTHROPIC_BASE_URL", value: trimmedBaseUrl, sensitive: false }]
        : []),
      ...sensitiveHeaders,
    ];
  }
  if (input.preset === "openai") {
    return [
      ...preserved,
      { name: "CODEX_HOME", value: input.home, sensitive: false },
      ...(input.apiKey && input.envKey
        ? [{ name: input.envKey, value: input.apiKey, sensitive: true }]
        : []),
      ...sensitiveHeaders,
    ];
  }
  return [
    ...preserved,
    ...(trimmedBaseUrl
      ? [{ name: "GOOGLE_GEMINI_BASE_URL", value: trimmedBaseUrl, sensitive: false }]
      : []),
  ];
}

export const ApiDriver: ProviderDriver<ApiProviderSettings, ApiDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Custom API",
    supportsMultipleInstances: true,
    hasDefaultInstance: false,
  },
  configSchema: ApiProviderSettings,
  defaultConfig: (): ApiProviderSettings => decodeApiProviderSettings({}),
  create: Effect.fn("ApiDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const hostEnvironment = yield* HostProcess.Environment;
    const modelCatalogCache = yield* ApiModelCatalogCache.ApiModelCatalogCache;

    const apiKey = settingsSecretLiteral(config.apiKey).trim();
    const configFingerprint = ApiModelCatalogCache.apiProviderConfigFingerprint(config);
    const sanitizedHostEnv = scrubApiCredentialEnvironment(hostEnvironment);
    const isolated = yield* makeApiIsolatedExec({
      stateDir,
      instanceId,
      preset: config.preset,
      apiKey,
      baseUrl: config.baseUrl || undefined,
      extraHeaders: config.extraHeaders,
      environment: sanitizedHostEnv,
    });

    if (enabled && config.preset !== "gemini") {
      yield* fileSystem.makeDirectory(isolated.home, { recursive: true }).pipe(Effect.ignore);
    }

    const resolvedDisplayName = displayName ?? `${PRESET_LABELS[config.preset]} API`;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const delegatedEnvironment = buildDelegatedEnvironment({
      baseEnvironment: environment,
      preset: config.preset,
      apiKey,
      home: isolated.home,
      envKey: isolated.envKey,
      baseUrl: config.baseUrl || undefined,
      headerEnvEntries: isolated.headerEnvEntries,
    });

    const runDelegated = <R extends ApiDriverEnv>(
      effect: Effect.Effect<ProviderInstance, ProviderDriverError, R | Scope.Scope>,
    ): Effect.Effect<ProviderInstance, ProviderDriverError, ApiDriverEnv | Scope.Scope> =>
      effect.pipe(
        Effect.provideService(HostProcess.Environment, sanitizedHostEnv),
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: cause.detail,
              cause,
            }),
        ),
      );

    const delegated =
      config.preset === "anthropic"
        ? yield* runDelegated(
            ClaudeDriver.create({
              instanceId,
              displayName: resolvedDisplayName,
              accentColor,
              environment: delegatedEnvironment,
              enabled,
              usageAccess: Effect.succeed(false),
              config: decodeClaudeSettings({
                enabled,
                homePath: isolated.home,
                launchArgs: formatCliArgs(isolated.args),
                customModels: config.customModels,
              }),
            }),
          )
        : config.preset === "openai"
          ? yield* runDelegated(
              CodexDriver.create({
                instanceId,
                displayName: resolvedDisplayName,
                accentColor,
                environment: delegatedEnvironment,
                enabled,
                usageAccess: Effect.succeed(false),
                config: decodeCodexSettings({
                  enabled,
                  setupMode: "existing",
                  homePath: isolated.home,
                  launchArgs: formatCliArgs(isolated.args),
                  customModels: config.customModels,
                }),
              }),
            )
          : yield* runDelegated(
              AntigravityDriver.create({
                instanceId,
                displayName: resolvedDisplayName,
                accentColor,
                environment: delegatedEnvironment,
                enabled,
                usageAccess: Effect.succeed(false),
                config: decodeAntigravitySettings({
                  enabled,
                  authMethod: "gemini-api-key",
                  apiKey,
                  customModels: config.customModels,
                }),
              }),
            );

    // Inline snapshot decorator shares its caller's span to avoid per-update span noise.
    const stampSnapshot = Effect.fnUntraced(function* (raw: ServerProvider) {
      const cachedModels = yield* modelCatalogCache.get(instanceId, configFingerprint);
      return stampApiProviderSnapshot({
        raw,
        instanceId,
        displayName: resolvedDisplayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
        enabled,
        preset: config.preset,
        apiKey,
        baseUrl: config.baseUrl,
        cachedModels,
        customModels: config.customModels,
      });
    });

    const snapshot: ManagedServerProvider = {
      resolveMaintenance: delegated.snapshot.resolveMaintenance,
      getSnapshot: delegated.snapshot.getSnapshot.pipe(Effect.flatMap(stampSnapshot)),
      ...(delegated.snapshot.isAwaitingFirstCheck
        ? { isAwaitingFirstCheck: delegated.snapshot.isAwaitingFirstCheck }
        : {}),
      refresh: delegated.snapshot.refresh.pipe(Effect.flatMap(stampSnapshot)),
      streamChanges: delegated.snapshot.streamChanges.pipe(Stream.mapEffect(stampSnapshot)),
      applyUsageLimits: () => Effect.void,
    };

    const snapshotForCwd = delegated.snapshotForCwd
      ? (cwd: string) =>
          delegated.snapshotForCwd!(cwd).pipe(
            Effect.flatMap((scoped) =>
              stampSnapshot(scoped).pipe(
                Effect.map((stamped) => ({
                  ...scoped,
                  ...stamped,
                })),
              ),
            ),
            Effect.mapError(
              (cause) =>
                new ProviderDriverError({
                  driver: DRIVER_KIND,
                  instanceId,
                  detail: cause.detail,
                  cause,
                }),
            ),
          )
      : undefined;

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      ...(snapshotForCwd ? { snapshotForCwd } : {}),
      ...(delegated.runtimeModeLimitsForCwd
        ? { runtimeModeLimitsForCwd: delegated.runtimeModeLimitsForCwd }
        : {}),
      ...(delegated.workspaceRescans ? { workspaceRescans: delegated.workspaceRescans } : {}),
      ...(delegated.invalidateCaches ? { invalidateCaches: delegated.invalidateCaches } : {}),
      ...(delegated.beforeUpdate ? { beforeUpdate: delegated.beforeUpdate } : {}),
      orchestrationAdapter: wrapApiOrchestrationAdapter(
        delegated.orchestrationAdapter,
        delegated.driverKind,
        apiKey,
      ),
      textGeneration: apiKey ? delegated.textGeneration : missingKeyTextGeneration(),
      ...(delegated.investigatesCheckout === undefined
        ? {}
        : { investigatesCheckout: delegated.investigatesCheckout }),
    } satisfies ProviderInstance;
  }),
};
