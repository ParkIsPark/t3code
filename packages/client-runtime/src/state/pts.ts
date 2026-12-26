import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { EnvironmentSessions } from "./environmentSessions.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runEnvironmentRpcCommand,
} from "./runtime.ts";

export function createPtsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | EnvironmentSessions | R, E>,
) {
  const ptsProjectSwarms = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pts:project-swarms",
    tag: WS_METHODS.ptsListProjectSwarms,
    refreshIntervalMs: 10_000,
  });
  const ptsBoardPosts = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pts:board-posts",
    tag: WS_METHODS.ptsListPosts,
    refreshIntervalMs: 5_000,
  });
  const ptsProjectItems = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pts:project-items",
    tag: WS_METHODS.ptsListItems,
    refreshIntervalMs: 10_000,
  });
  const ptsWatchersStatus = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:pts:watchers-status",
    refreshIntervalMs: 30_000,
    execute: (input: Record<string, never>) =>
      EnvironmentSupervisor.EnvironmentSupervisor.pipe(
        Effect.flatMap(({ target }) =>
          runEnvironmentRpcCommand(target.environmentId, WS_METHODS.ptsGetWatchersStatus, input),
        ),
      ),
  });
  const refreshItems = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
    item: { readonly projectId: ProjectId },
  ) =>
    Effect.sync(() => {
      registry.refresh(ptsProjectItems({ environmentId, input: { projectId: item.projectId } }));
      registry.refresh(
        ptsProjectItems({
          environmentId,
          input: { projectId: item.projectId, includeRemoved: true },
        }),
      );
    });
  return {
    ptsProjectSwarms,
    ptsBoardPosts,
    ptsProjectItems,
    ptsWatchersStatus,
    ptsPromote: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pts:promote",
      tag: WS_METHODS.ptsPromote,
      onSuccess: refreshItems,
    }),
    ptsUnpromote: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pts:unpromote",
      tag: WS_METHODS.ptsUnpromote,
      onSuccess: refreshItems,
    }),
    ptsRestore: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pts:restore",
      tag: WS_METHODS.ptsRestore,
      onSuccess: refreshItems,
    }),
    ptsRecordDecision: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pts:record-decision",
      tag: WS_METHODS.ptsRecordDecision,
      onSuccess: refreshItems,
    }),
    ptsUndoRenewalSnapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pts:undo-renewal-snapshot",
      tag: WS_METHODS.ptsUndoRenewalSnapshot,
      onSuccess: ({ environmentId }, registry, snapshot) =>
        Effect.sync(() => {
          registry.refresh(ptsWatchersStatus({ environmentId, input: {} }));
          if (snapshot.targetKind === "project-items")
            registry.refresh(
              ptsProjectItems({
                environmentId,
                input: { projectId: snapshot.targetId as ProjectId },
              }),
            );
        }),
    }),
  };
}
