import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { PauseIcon } from "lucide-react";

import { ptsProjectMetaAtom } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { Button } from "../ui/button";
import { usePtsProjectMetaEdits } from "./usePtsActions";

/** Says the thread's project is paused, with the way to resume it. */
export function usePtsPausedBannerItem(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const meta = useEnvironmentQueryData(
    projectId === null ? null : ptsProjectMetaAtom(environmentId, projectId),
  );
  const { canEdit, patch } = usePtsProjectMetaEdits(environmentId, projectId);
  if (meta === null || meta.pausedAt === null) return null;
  return {
    id: `pts-project-paused:${meta.projectId}`,
    variant: "warning",
    icon: <PauseIcon />,
    title: gt`This project is paused`,
    description: gt`Scheduled tasks, pull request watches, automatic resumes, and messages from other projects are on hold.`,
    ...(canEdit
      ? {
          actions: (
            <Button size="xs" variant="outline" onClick={() => void patch({ pausedAt: null })}>
              <T context="button: resume a paused project">Resume</T>
            </Button>
          ),
        }
      : {}),
  };
}
