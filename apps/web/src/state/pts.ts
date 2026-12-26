import {
  awaitAtomResult,
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "../connection/runtime";

const scheduler = createAtomCommandScheduler();

const ptsBoardPostsAtomFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:board-posts",
  tag: WS_METHODS.ptsListPosts,
  refreshIntervalMs: 5_000,
});

const ptsProjectSwarmsAtomFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:project-swarms",
  tag: WS_METHODS.ptsListProjectSwarms,
  refreshIntervalMs: 10_000,
});

const ptsProjectItemsAtomFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:project-items",
  tag: WS_METHODS.ptsListItems,
  refreshIntervalMs: 10_000,
});

const ptsProjectMetaAtomFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:project-meta",
  tag: WS_METHODS.ptsGetProjectMeta,
});

const ptsSettingsAtomFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:settings",
  tag: WS_METHODS.ptsGetSettings,
});

const ptsCrossProjectMessagesAtomFamily = createEnvironmentRpcQueryAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:pts:cross-project-messages",
    tag: WS_METHODS.ptsListCrossProjectMessages,
    refreshIntervalMs: 10_000,
  },
);

const ptsProjectUsageAtomFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:project-usage",
  tag: WS_METHODS.ptsGetProjectUsage,
  refreshIntervalMs: 30_000,
});

// Queries are cached by their exact input, so readers and refreshes both build it here.
export const ptsBoardPostsAtom = (environmentId: EnvironmentId, threadId: ThreadId) =>
  ptsBoardPostsAtomFamily({ environmentId, input: { threadId } });
export const ptsProjectSwarmsAtom = (environmentId: EnvironmentId, projectId: ProjectId) =>
  ptsProjectSwarmsAtomFamily({ environmentId, input: { projectId } });
export const ptsProjectItemsAtom = (environmentId: EnvironmentId, projectId: ProjectId) =>
  ptsProjectItemsAtomFamily({ environmentId, input: { projectId } });
export const ptsProjectMetaAtom = (environmentId: EnvironmentId, projectId: ProjectId) =>
  ptsProjectMetaAtomFamily({ environmentId, input: { projectId } });
export const ptsSettingsAtom = (environmentId: EnvironmentId) =>
  ptsSettingsAtomFamily({ environmentId, input: {} });
/** Messages the project received, or the ones that reached one of its threads. */
export const ptsCrossProjectMessagesAtom = (
  environmentId: EnvironmentId,
  projectId: ProjectId,
  targetThreadId?: ThreadId,
) =>
  ptsCrossProjectMessagesAtomFamily({
    environmentId,
    input: targetThreadId === undefined ? { projectId } : { projectId, targetThreadId, limit: 50 },
  });
export const ptsProjectUsageAtom = (environmentId: EnvironmentId, projectId: ProjectId) =>
  ptsProjectUsageAtomFamily({ environmentId, input: { projectId } });

const refreshItems = (
  { environmentId }: { readonly environmentId: EnvironmentId },
  registry: AtomRegistry.AtomRegistry,
  item: { readonly projectId: ProjectId },
) => Effect.sync(() => registry.refresh(ptsProjectItemsAtom(environmentId, item.projectId)));

export const ptsPromote = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:promote",
  tag: WS_METHODS.ptsPromote,
  onSuccess: refreshItems,
});

export const ptsUnpromote = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:unpromote",
  tag: WS_METHODS.ptsUnpromote,
  onSuccess: refreshItems,
});

export const ptsRestore = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:restore",
  tag: WS_METHODS.ptsRestore,
  onSuccess: refreshItems,
});

export const ptsRecordDecision = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:record-decision",
  tag: WS_METHODS.ptsRecordDecision,
  onSuccess: refreshItems,
});

/** Its input names the worker, not the board, so the board that asked refreshes its own posts. */
export const ptsClearWait = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:clear-wait",
  tag: WS_METHODS.ptsClearWait,
});

export const ptsTranslatePosts = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:translate-posts",
  tag: WS_METHODS.ptsTranslatePosts,
  scheduler,
  concurrency: {
    mode: "serial",
    key: ({ environmentId, input }) => `translate:${environmentId}:${input.threadId}`,
  },
  onSuccess: ({ environmentId, input }, registry) =>
    Effect.sync(() => registry.refresh(ptsBoardPostsAtom(environmentId, input.threadId))),
});

export const ptsPatchProjectMeta = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:patch-project-meta",
  tag: WS_METHODS.ptsPatchProjectMeta,
  scheduler,
  concurrency: {
    mode: "serial",
    key: ({ environmentId, input }) => `meta:${environmentId}:${input.projectId}`,
  },
  // Settles once the saved value is readable, so a view can drop its draft without a flash of the old one.
  onSuccess: ({ environmentId, input }, registry) =>
    awaitAtomResult(registry, ptsProjectMetaAtom(environmentId, input.projectId), {
      refresh: true,
    }).pipe(Effect.ignore),
});

export const ptsPatchSettings = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:patch-settings",
  tag: WS_METHODS.ptsPatchSettings,
  scheduler,
  concurrency: { mode: "serial", key: ({ environmentId }) => `settings:${environmentId}` },
  onSuccess: ({ environmentId }, registry) =>
    awaitAtomResult(registry, ptsSettingsAtom(environmentId), { refresh: true }).pipe(
      Effect.ignore,
    ),
});

export const ptsSendCrossProjectMessage = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:send-cross-project-message",
  tag: WS_METHODS.ptsSendCrossProjectMessage,
  onSuccess: ({ environmentId, input }, registry, sent) =>
    Effect.sync(() => {
      registry.refresh(ptsCrossProjectMessagesAtom(environmentId, input.sourceProjectId));
      registry.refresh(ptsCrossProjectMessagesAtom(environmentId, sent.targetProjectId));
      registry.refresh(
        ptsCrossProjectMessagesAtom(environmentId, sent.targetProjectId, sent.threadId),
      );
    }),
});

export const ptsRestartCoordinator = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:restart-coordinator",
  tag: WS_METHODS.ptsRestartCoordinator,
  scheduler,
  concurrency: {
    mode: "serial",
    key: ({ environmentId, input }) => `meta:${environmentId}:${input.projectId}`,
  },
  onSuccess: ({ environmentId, input }, registry) =>
    awaitAtomResult(registry, ptsProjectMetaAtom(environmentId, input.projectId), {
      refresh: true,
    }).pipe(Effect.ignore),
});
