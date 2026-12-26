import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { type PtsThreadSubView, usePtsUiStore } from "../../ptsUiStore";
import { useRightPanelStore } from "../../rightPanelStore";

/** Shows a project thread in the Threads tab beside `hostRef`; the center chat stays as it is. */
export function showProjectThread(input: {
  readonly hostRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly view?: PtsThreadSubView;
  /** A post to scroll the thread's board to. */
  readonly seq?: number;
}) {
  const { hostRef, projectId, threadId, view, seq } = input;
  const threadKey = scopedThreadKey(scopeThreadRef(hostRef.environmentId, threadId));
  const ui = usePtsUiStore.getState();
  ui.setOpenThread(scopedProjectKey(scopeProjectRef(hostRef.environmentId, projectId)), threadId);
  if (view !== undefined) ui.setThreadSubView(threadKey, view);
  if (seq !== undefined) ui.revealSeq(threadKey, threadId, seq);
  useRightPanelStore.getState().open(hostRef, "pts-threads");
}
