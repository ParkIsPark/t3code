import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PtsWorktreeMode } from "@t3tools/contracts/pts";
import { msg, part, plural, T, useGT, useMessages, type Msg } from "gt-react";
import { useContext, useState } from "react";

import { ptsClearWait, ptsProjectSwarmsAtom } from "../../state/pts";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { LiveWorker } from "./ptsPresentation";
import { PtsWorkerStatus } from "./PtsWorkerStatus";
import { usePtsResult } from "./usePtsActions";

const WORKTREE_LABELS: Record<PtsWorktreeMode, string | Msg> = {
  inherit: msg({ context: "swarm worker worktree: the lead's own" })`inherit`,
  branch: msg({ context: "swarm worker worktree: a branch of its own" })`branch`,
  share: msg({ context: "swarm worker worktree: shared with its group" })`share`,
};

export function PtsSwarmMembers(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly workers: readonly LiveWorker[];
  /** The workers whose wait the server still holds; null when there is no project to ask. */
  readonly activeWaits: readonly ThreadId[] | null;
  readonly onOpenWorker: (childThreadId: ThreadId) => void;
}) {
  const { environmentId, projectId, workers, activeWaits } = props;
  if (workers.length === 0) {
    return (
      <p className="px-3 py-4 text-xs text-muted-foreground">
        <T>This swarm has no workers yet.</T>
      </p>
    );
  }
  return (
    <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0">
      {workers.map((worker) => (
        <MemberRow
          key={worker.handle}
          environmentId={environmentId}
          projectId={projectId}
          worker={worker}
          waitIsLive={
            worker.status === "waiting" &&
            (activeWaits === null || activeWaits.includes(worker.childThreadId))
          }
          onOpen={() => props.onOpenWorker(worker.childThreadId)}
        />
      ))}
    </ul>
  );
}

function MemberRow(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly worker: LiveWorker;
  readonly waitIsLive: boolean;
  readonly onOpen: () => void;
}) {
  const { environmentId, projectId, worker, waitIsLive } = props;
  const gt = useGT();
  const m = useMessages();
  const report = usePtsResult();
  const canEndWait = useAtomValue(ptsClearWait.permissionAtom(environmentId));
  const clearWait = useAtomCommand(ptsClearWait, { reportFailure: false });
  const registry = useContext(RegistryContext);
  const [ending, setEnding] = useState(false);

  const endWait = async () => {
    setEnding(true);
    const result = await clearWait({
      environmentId,
      input: { childThreadId: worker.childThreadId },
    });
    // Held until the new status is readable, so the button does not come back for a moment.
    if (report(gt`Could not end the wait`, result) && projectId !== null) {
      await executeAtomQuery(registry, ptsProjectSwarmsAtom(environmentId, projectId), {
        refresh: true,
        reportFailure: false,
      });
    }
    setEnding(false);
  };

  return (
    <li className="flex items-center border-b border-border/60 hover:bg-accent/50">
      <button
        type="button"
        onClick={props.onOpen}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2 pr-2 pl-3 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium text-foreground" dir="ltr">
            @{worker.handle}
          </span>
          <span className="block truncate text-2xs text-muted-foreground">
            {worker.group !== null ? (
              <>
                <bdi>{worker.group}</bdi>
                {" · "}
              </>
            ) : null}
            {m(WORKTREE_LABELS[worker.worktreeMode])}
            {worker.worktreeName !== null ? (
              <>
                {" · "}
                <bdi>{worker.worktreeName}</bdi>
              </>
            ) : null}
          </span>
        </span>
        <PtsWorkerStatus status={worker.status} />
        <span className="w-14 shrink-0 text-right text-2xs text-muted-foreground tabular-nums">
          {gt`${plural(
            { count: worker.postCount },
            {
              one: part`${{ count: worker.postCount }} post`,
              other: part`${{ count: worker.postCount }} posts`,
            },
          )}`}
        </span>
      </button>
      {waitIsLive && canEndWait ? (
        <span className="shrink-0 pr-2">
          <SharedTooltipTrigger
            render={
              <Button
                variant="outline"
                size="micro"
                disabled={ending}
                onClick={() => void endWait()}
              >
                <T context="button: end a swarm worker's wait">End wait</T>
              </Button>
            }
            label={<T>Ends this worker's wait and delivers its current result to the parent.</T>}
          />
        </span>
      ) : null}
    </li>
  );
}
