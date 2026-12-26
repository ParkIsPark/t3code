import { useNavigate } from "@tanstack/react-router";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { T, useGT } from "gt-react";
import { LayoutGridIcon, MessagesSquareIcon } from "lucide-react";

import { useRightPanelStore } from "../../rightPanelStore";
import { ptsProjectItemsAtom, ptsProjectSwarmsAtom } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PtsLockStatusChip } from "./PtsLockStatusChip";
import { activeSwarmCount } from "./ptsPresentation";
import { PtsProjectSettingsButton } from "./PtsProjectSettingsButton";

export function PtsChatHeaderActions(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
}) {
  const { threadRef, projectId } = props;
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const navigate = useNavigate();
  const threadKey = scopedThreadKey(threadRef);
  const projectTabsShown = useRightPanelStore((state) => {
    const panel = state.byThreadKey[threadKey];
    return panel?.isOpen === true && panel.surfaces.some(({ kind }) => kind.startsWith("pts-"));
  });
  const swarms = useEnvironmentQueryData(ptsProjectSwarmsAtom(environmentId, projectId));
  const items = useEnvironmentQueryData(ptsProjectItemsAtom(environmentId, projectId));
  const active = activeSwarmCount(swarms);
  const decisions = items?.filter((item) => item.kind === "decision").length ?? 0;
  return (
    <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size="xs"
            aria-label={gt`Swarm board`}
            onClick={() =>
              void navigate({
                to: "/project-board",
                search: { projectId, environmentId, returnThreadId: threadId },
              })
            }
          >
            <LayoutGridIcon />
            <span className="max-lg:hidden">
              <T>Swarm board</T>
            </span>
            {active > 0 || decisions > 0 ? (
              <span className="text-2xs font-normal text-muted-foreground tabular-nums max-xl:hidden">
                {gt`Active ${{ active }} · Decisions ${{ decisions }}`}
              </span>
            ) : null}
          </Button>
        }
        label={<T>Open the project's swarm board</T>}
        side="bottom"
      />
      {projectTabsShown ? null : (
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Project panel`}
              onClick={() => useRightPanelStore.getState().openProjectWorkspaceTabs(threadRef)}
            >
              <MessagesSquareIcon />
            </Button>
          }
          label={<T>Project panel</T>}
          side="bottom"
        />
      )}
      <PtsLockStatusChip environmentId={environmentId} />
      <PtsProjectSettingsButton
        environmentId={environmentId}
        projectId={projectId}
        viewedThreadId={threadId}
        onFollowCoordinator={(coordinatorId) =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(environmentId, coordinatorId)),
          })
        }
      />
    </div>
  );
}
