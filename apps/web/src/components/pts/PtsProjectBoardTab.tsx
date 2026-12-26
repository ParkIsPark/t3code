import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PtsProjectSwarmSummary } from "@t3tools/contracts/pts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { ptsProjectSwarmsAtom } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { Button } from "../ui/button";
import { PtsPanelNote, PtsPanelSection } from "./PtsPanelSection";
import { PtsProjectItems } from "./PtsProjectItems";
import { showProjectThread } from "./projectThreadTarget";

export function PtsProjectBoardTab(props: {
  /** The thread whose panel shows this tab. */
  readonly hostRef: ScopedThreadRef;
  /** Null while the center holds a new thread, which has no page to come back to. */
  readonly returnThreadRef: ScopedThreadRef | null;
  readonly projectId: ProjectId;
}) {
  const { hostRef, returnThreadRef, projectId } = props;
  const { environmentId } = hostRef;
  const navigate = useNavigate();
  const swarms = useEnvironmentQueryData(ptsProjectSwarmsAtom(environmentId, projectId));
  const active = swarms?.filter((swarm) => swarm.hasActiveSwarm) ?? [];
  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <PtsPanelSection
        title={<T>Active swarms</T>}
        actions={
          <Button
            variant="ghost-muted"
            size="xs"
            onClick={() =>
              void navigate({
                to: "/project-board",
                search: { projectId, environmentId, returnThreadId: returnThreadRef?.threadId },
              })
            }
          >
            <T>Open full board</T>
            <ArrowUpRightIcon />
          </Button>
        }
      >
        {swarms === null ? null : active.length === 0 ? (
          <PtsPanelNote>
            <T>No swarm is running in this project.</T>
          </PtsPanelNote>
        ) : (
          <ul className="m-0 list-none p-0">
            {active.map((swarm) => (
              <li key={swarm.threadId}>
                <button
                  type="button"
                  onClick={() =>
                    showProjectThread({
                      hostRef,
                      projectId,
                      threadId: swarm.threadId,
                      view: "swarm",
                    })
                  }
                  className="flex h-8 w-full cursor-pointer items-center gap-2 px-3 text-left hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <SwarmSummaryLine swarm={swarm} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </PtsPanelSection>
      <PtsPanelSection title={<T>Kept on the board</T>}>
        <PtsProjectItems
          environmentId={environmentId}
          projectId={projectId}
          onOpenSource={(threadId, seq) =>
            showProjectThread({ hostRef, projectId, threadId, view: "swarm", seq })
          }
        />
      </PtsPanelSection>
    </div>
  );
}

export function SwarmSummaryLine(props: { readonly swarm: PtsProjectSwarmSummary }) {
  const { swarm } = props;
  const gt = useGT();
  return (
    <>
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          swarm.hasActiveSwarm ? "bg-primary" : "bg-muted-foreground/40",
        )}
      />
      <span
        className="min-w-0 flex-1 truncate text-xs text-foreground"
        dir={textDirection(swarm.title)}
      >
        {swarm.title}
      </span>
      <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
        {gt`${{ finished: swarm.doneWorkers + swarm.retiredWorkers }} of ${{ total: swarm.totalWorkers }} finished`}
      </span>
    </>
  );
}
