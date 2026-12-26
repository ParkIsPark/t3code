import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PtsResourceSnapshot } from "@t3tools/contracts/pts";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { part, plural, T, useGT } from "gt-react";
import { LockIcon } from "lucide-react";

import { ptsResourcesAtom } from "../../state/pts";
import { useEnvironmentQuerySelector } from "../../state/query";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const NAMED_LOCKS = 5;

type SnapshotResult = AsyncResult.AsyncResult<PtsResourceSnapshot, unknown>;
const snapshotOf = (result: SnapshotResult) => AsyncResult.getOrElse(result, () => null);

// Each picks a plain value, so the chip sits still while the load figures around it move.
const selectBusStatus = (result: SnapshotResult) => snapshotOf(result)?.locks.status ?? null;
const selectLockNames = (result: SnapshotResult) =>
  snapshotOf(result)
    ?.locks.locks.map((lock) => lock.resource)
    .join("\n") ?? "";
const selectOverBudget = (result: SnapshotResult) =>
  (snapshotOf(result)?.budget.warnings.length ?? 0) > 0;

/** A way to the resources page that says how many shared resources are locked right now. */
export function PtsLockStatusChip({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const resources = ptsResourcesAtom(environmentId);
  const status = useEnvironmentQuerySelector(resources, selectBusStatus);
  const lockNames = useEnvironmentQuerySelector(resources, selectLockNames);
  const overBudget = useEnvironmentQuerySelector(resources, selectOverBudget);
  // Still loading, or a server from before this page.
  if (status === null) return null;

  const offline = status === "offline";
  const names = lockNames === "" ? [] : lockNames.split("\n");
  const count = names.length;
  const shownNames = names.slice(0, NAMED_LOCKS);
  const hiddenCount = count - shownNames.length;
  const page = gt`Resources and locks`;
  const state = offline
    ? gt`agent-bus is offline`
    : count > 0
      ? gt`${plural({ count }, { one: part`${{ count }} active lock`, other: part`${{ count }} active locks` })}`
      : null;
  const budget = overBudget ? gt`Over the session budget` : null;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={offline || overBudget ? "ghost-warning" : "ghost-muted"}
          size={offline || count > 0 ? "xs" : "icon-xs"}
          aria-label={[page, state, budget].filter((line) => line !== null).join(", ")}
          onClick={() => void navigate({ to: "/resources", search: { environmentId } })}
        >
          <LockIcon />
          {offline ? (
            <span className="max-lg:hidden">
              <T>Bus offline</T>
            </span>
          ) : count > 0 ? (
            <>
              <span className="max-xl:hidden">
                <T context="shared resources that are locked, followed by how many">Locks</T>
              </span>
              <span className="tabular-nums">{count}</span>
            </>
          ) : null}
        </Button>
      }
      label={
        <>
          <div>{page}</div>
          {state === null ? null : <div>{state}</div>}
          {shownNames.map((name) => (
            <div key={name} className="font-mono">
              {name}
            </div>
          ))}
          {hiddenCount > 0 ? <div>{gt`and ${{ count: hiddenCount }} more`}</div> : null}
          {budget === null ? null : <div>{budget}</div>}
        </>
      }
      side="bottom"
    />
  );
}
