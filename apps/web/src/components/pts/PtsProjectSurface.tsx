import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T } from "gt-react";

import type { DraftId } from "../../composerDraftStore";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import type { PtsSurfaceKind } from "../../rightPanelStore";
import { PtsPanelNote } from "./PtsPanelSection";
import { PtsProjectBoardTab } from "./PtsProjectBoardTab";
import { PtsProjectContextTab } from "./PtsProjectContextTab";
import { PtsProjectCustomViewTab } from "./PtsProjectCustomViewTab";
import { PtsProjectScheduledTab } from "./PtsProjectScheduledTab";
import { PtsProjectThreadsPanel } from "./PtsProjectThreadsPanel";

/** A project workspace tab, for the project of the thread it sits beside. */
export function PtsProjectSurface(props: {
  readonly kind: PtsSurfaceKind;
  readonly hostRef: ScopedThreadRef;
  readonly serverThreadRef: ScopedThreadRef | null;
  readonly projectId: ProjectId | undefined;
  readonly parentPanel: SideChatParentPanel;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly onOpenFile: (relativePath: string) => void;
}) {
  const { kind, hostRef, projectId } = props;
  const { environmentId } = hostRef;
  if (projectId === undefined) {
    return (
      <div className="pt-3">
        <PtsPanelNote>
          <T>This thread is not in a project.</T>
        </PtsPanelNote>
      </div>
    );
  }
  // Keyed by project: the tab outlives a move of its thread to another one.
  switch (kind) {
    case "pts-threads":
      return (
        <PtsProjectThreadsPanel
          key={projectId}
          hostRef={hostRef}
          projectId={projectId}
          parentPanel={props.parentPanel}
        />
      );
    case "pts-board":
      return (
        <PtsProjectBoardTab
          key={projectId}
          hostRef={hostRef}
          returnThreadRef={props.serverThreadRef}
          projectId={projectId}
        />
      );
    case "pts-context":
      return (
        <PtsProjectContextTab
          key={projectId}
          environmentId={environmentId}
          projectId={projectId}
          onOpenFile={props.onOpenFile}
        />
      );
    case "pts-scheduled":
      return (
        <PtsProjectScheduledTab
          key={projectId}
          environmentId={environmentId}
          projectId={projectId}
        />
      );
    case "pts-view":
      return (
        <PtsProjectCustomViewTab
          key={projectId}
          environmentId={environmentId}
          projectId={projectId}
          composerDraftTarget={props.composerDraftTarget}
        />
      );
  }
}
