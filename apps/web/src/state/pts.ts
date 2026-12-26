import { EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import {
  awaitAtomResult,
  createAtomCommandScheduler,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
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

const ptsResourcesAtomFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:resources",
  tag: WS_METHODS.ptsGetResources,
  refreshIntervalMs: 5_000,
});

const ptsLockSummaryAtomFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:lock-summary",
  tag: WS_METHODS.ptsGetLockSummary,
  refreshIntervalMs: 10_000,
});

const ptsThreadScaleAtomFamily = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:thread-scale",
  tag: WS_METHODS.ptsGetThreadScale,
});

const ptsWatchersStatusAtomFamily = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:pts:watchers-status",
  // Each read asks the machine's task scheduler, so it follows the server's own 30 second check.
  refreshIntervalMs: 30_000,
  // Reading this is a guarded method, which only a request that checks its scope may send.
  execute: (input: Record<string, never>) =>
    EnvironmentSupervisor.EnvironmentSupervisor.pipe(
      Effect.flatMap(({ target }) =>
        runEnvironmentRpcCommand(target.environmentId, WS_METHODS.ptsGetWatchersStatus, input),
      ),
    ),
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
/** The machine's load, its session budget, and every agent-bus lock on it. */
export const ptsResourcesAtom = (environmentId: EnvironmentId) =>
  ptsResourcesAtomFamily({ environmentId, input: {} });
/** What is locked, without the load figures, for views that stay on screen. */
export const ptsLockSummaryAtom = (environmentId: EnvironmentId) =>
  ptsLockSummaryAtomFamily({ environmentId, input: {} });
/** The scale picked for a thread, or the machine's default until one is. */
export const ptsThreadScaleAtom = (environmentId: EnvironmentId, threadId: ThreadId) =>
  ptsThreadScaleAtomFamily({ environmentId, input: { threadId } });
/** What watches this machine without spending tokens, and the renewal workflows' changes. */
export const ptsWatchersStatusAtom = (environmentId: EnvironmentId) =>
  ptsWatchersStatusAtomFamily({ environmentId, input: {} });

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
  onSuccess: ({ environmentId, input }, registry) =>
    Effect.all(
      [
        awaitAtomResult(registry, ptsSettingsAtom(environmentId), { refresh: true }).pipe(
          Effect.ignore,
        ),
        // The resources page edits the budget its snapshot carries.
        input.resources === undefined
          ? Effect.void
          : awaitAtomResult(registry, ptsResourcesAtom(environmentId), { refresh: true }).pipe(
              Effect.ignore,
            ),
        // Its over-budget mark follows the same limits.
        input.resources === undefined
          ? Effect.void
          : Effect.sync(() => registry.refresh(ptsLockSummaryAtom(environmentId))),
      ],
      { concurrency: "unbounded", discard: true },
    ),
});

const refreshResources = (
  { environmentId }: { readonly environmentId: EnvironmentId },
  registry: AtomRegistry.AtomRegistry,
) =>
  Effect.sync(() => {
    registry.refresh(ptsResourcesAtom(environmentId));
    registry.refresh(ptsLockSummaryAtom(environmentId));
  });

export const ptsAcquireLock = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:acquire-lock",
  tag: WS_METHODS.ptsAcquireLock,
  onSuccess: refreshResources,
});

export const ptsReleaseLock = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:release-lock",
  tag: WS_METHODS.ptsReleaseLock,
  onSuccess: refreshResources,
});

export const ptsRequestLockRelease = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:request-lock-release",
  tag: WS_METHODS.ptsRequestLockRelease,
  onSuccess: refreshResources,
});

export const ptsSetThreadScale = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:set-thread-scale",
  tag: WS_METHODS.ptsSetThreadScale,
  scheduler,
  concurrency: {
    mode: "serial",
    key: ({ environmentId, input }) => `scale:${environmentId}:${input.threadId}`,
  },
  // Settles once the saved value is readable, so the picker never flashes the old one. A draft
  // saves before its thread exists, when nothing has read the scale and reading it would fail.
  onSuccess: ({ environmentId, input }, registry) => {
    const scale = ptsThreadScaleAtom(environmentId, input.threadId);
    return registry.getNodes().has(scale)
      ? awaitAtomResult(registry, scale, { refresh: true }).pipe(Effect.ignore)
      : Effect.void;
  },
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

const refreshWatchers = (
  { environmentId }: { readonly environmentId: EnvironmentId },
  registry: AtomRegistry.AtomRegistry,
) => Effect.sync(() => registry.refresh(ptsWatchersStatusAtom(environmentId)));

export const ptsTestWatcherTrigger = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:test-watcher-trigger",
  tag: WS_METHODS.ptsTestWatcherTrigger,
  onSuccess: refreshWatchers,
});

export const ptsEnsureCiFailWatcher = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:ensure-ci-fail-watcher",
  tag: WS_METHODS.ptsEnsureCiFailWatcher,
  onSuccess: refreshWatchers,
});

export const ptsInstallRenewalWorkflows = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:install-renewal-workflows",
  tag: WS_METHODS.ptsInstallRenewalWorkflows,
  onSuccess: refreshWatchers,
});

export const ptsUndoRenewalSnapshot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:pts:undo-renewal-snapshot",
  tag: WS_METHODS.ptsUndoRenewalSnapshot,
  onSuccess: ({ environmentId }, registry, snapshot) =>
    Effect.sync(() => {
      registry.refresh(ptsWatchersStatusAtom(environmentId));
      // Undoing puts back what the settings or the project showed before.
      if (snapshot.targetKind === "pts-settings") {
        registry.refresh(ptsSettingsAtom(environmentId));
        return;
      }
      const projectId = ProjectId.make(snapshot.targetId);
      if (snapshot.targetKind === "project-instructions") {
        registry.refresh(ptsProjectMetaAtom(environmentId, projectId));
      } else {
        registry.refresh(ptsProjectItemsAtom(environmentId, projectId));
      }
    }),
});
