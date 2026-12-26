import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { SettingsIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const PtsProjectSettingsDialog = lazy(() =>
  import("./PtsProjectSettingsDialog").then((module) => ({
    default: module.PtsProjectSettingsDialog,
  })),
);

export function PtsProjectSettingsButton(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** The thread in view, which a coordinator restart may replace. */
  readonly viewedThreadId: ThreadId | undefined;
  /** Called with the new coordinator when the one in view was restarted. */
  readonly onFollowCoordinator: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  // Mounted from the first press, so its code loads then and closing still animates.
  const [opened, setOpened] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Project settings`}
            onClick={() => {
              setOpened(true);
              setOpen(true);
            }}
          >
            <SettingsIcon />
          </Button>
        }
        label={<T>Project settings</T>}
        side="bottom"
      />
      {opened ? (
        <Suspense fallback={null}>
          <PtsProjectSettingsDialog {...props} open={open} onOpenChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  );
}
