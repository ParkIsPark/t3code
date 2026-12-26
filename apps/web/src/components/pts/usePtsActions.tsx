import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  PtsPatchProjectMeta,
  PtsPinnedArtifact,
  PtsProjectItem,
} from "@t3tools/contracts/pts";
import { useGT, useMessages } from "gt-react";

import {
  ptsPatchProjectMeta,
  ptsPromote,
  ptsRestore,
  ptsUnpromote,
  ptsUnpromoteItem,
} from "../../state/pts";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { listMarkdownTasks } from "./markdownChecklist";

/** The longest label the server takes; a longer task goes by its offset alone. */
const MAX_TASK_LABEL = 512;

/** Reports a failed command under `title`; true when it succeeded. */
export function usePtsResult() {
  const m = useMessages();
  return (title: string, result: AtomCommandResult<unknown, unknown>): boolean => {
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: thrownErrorMessage(error, m) ?? String(error),
        }),
      );
    }
    return false;
  };
}

/** Adds board posts to the project board and takes them off again, each with a way back. */
export function usePtsPromotion(environmentId: EnvironmentId) {
  const gt = useGT();
  const report = usePtsResult();
  const canPromote = useAtomValue(ptsPromote.permissionAtom(environmentId));
  const runPromote = useAtomCommand(ptsPromote, { reportFailure: false });
  const canUnpromoteItem = useAtomValue(ptsUnpromoteItem.permissionAtom(environmentId));
  const runUnpromote = useAtomCommand(ptsUnpromote, { reportFailure: false });
  const runUnpromoteItem = useAtomCommand(ptsUnpromoteItem, { reportFailure: false });
  const runRestore = useAtomCommand(ptsRestore, { reportFailure: false });

  const reportRemoval = (result: AtomCommandResult<PtsProjectItem, unknown>) => {
    if (!report(gt`Could not remove from the project board`, result)) return;
    if (result._tag !== "Success") return;
    const { projectId, id, title } = result.value;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Removed from the project board`,
        description: title,
        actionProps: {
          children: gt`Undo`,
          onClick: () =>
            void runRestore({ environmentId, input: { projectId, id } }).then((restored) =>
              report(gt`Could not restore the item`, restored),
            ),
        },
      }),
    );
  };

  const unpromote = async (threadId: ThreadId, seq: number) =>
    reportRemoval(await runUnpromote({ environmentId, input: { threadId, seq } }));

  /** Goes by the item itself, which may have no source post or have outlived it. */
  const unpromoteItem = async ({ projectId, id }: Pick<PtsProjectItem, "projectId" | "id">) =>
    reportRemoval(await runUnpromoteItem({ environmentId, input: { projectId, id } }));

  const promote = async (threadId: ThreadId, seq: number) => {
    const result = await runPromote({ environmentId, input: { threadId, seq } });
    if (!report(gt`Could not add to the project board`, result)) return;
    if (result._tag !== "Success") return;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Added to the project board`,
        description: result.value.title,
        actionProps: {
          children: gt`Undo`,
          onClick: () => void unpromote(threadId, seq),
        },
      }),
    );
  };

  return { canPromote, canUnpromoteItem, promote, unpromote, unpromoteItem };
}

/** Saves edits to a project's shared context; every call resolves to whether it was saved. */
export function usePtsProjectMetaEdits(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const gt = useGT();
  const report = usePtsResult();
  const canEdit = useAtomValue(ptsPatchProjectMeta.permissionAtom(environmentId));
  const patchMeta = useAtomCommand(ptsPatchProjectMeta, { reportFailure: false });
  const reportSave = (result: AtomCommandResult<unknown, unknown>) =>
    report(gt`Could not save the project context`, result);
  const patch = async (change: Omit<PtsPatchProjectMeta, "projectId">) =>
    projectId !== null &&
    reportSave(await patchMeta({ environmentId, input: { projectId, ...change } }));

  return {
    canEdit: canEdit && projectId !== null,
    patch,
    pinArtifact: (artifact: PtsPinnedArtifact) => patch({ upsertPinnedArtifact: artifact }),
    unpinArtifact: (id: string) => patch({ removePinnedArtifactId: id }),
    /** Only names the task, so ticks from two devices both last; the server skips one that moved. */
    toggleArtifactTask: (
      seen: PtsPinnedArtifact,
      { markerOffset, checked }: { readonly markerOffset: number; readonly checked: boolean },
    ) => {
      const label = listMarkdownTasks(seen.content).find(
        (task) => task.markerOffset === markerOffset,
      )?.label;
      return patch({
        togglePinnedArtifactTask: {
          id: seen.id,
          markerOffset,
          checked,
          ...(label === undefined || label.length > MAX_TASK_LABEL ? {} : { expectedLabel: label }),
        },
      });
    },
  };
}
