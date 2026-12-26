import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PtsPinnedArtifact } from "@t3tools/contracts/pts";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, PinOffIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { requestWorkspaceFocus } from "~/lib/workspaceFocus";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { usePtsUiStore } from "../../ptsUiStore";
import { ptsProjectMetaAtom } from "../../state/pts";
import { useEnvironmentQuery } from "../../state/query";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { listMarkdownTasks } from "./markdownChecklist";
import { PtsArtifactForm } from "./PtsArtifactForm";
import { PtsPanelNote } from "./PtsPanelSection";
import { usePtsProjectMetaEdits } from "./usePtsActions";

export function PtsProjectCustomViewTab(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** The center chat's composer. */
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
}) {
  const { environmentId, projectId, composerDraftTarget } = props;
  const gt = useGT();
  const [adding, setAdding] = useState(false);
  const query = useEnvironmentQuery(ptsProjectMetaAtom(environmentId, projectId));
  const { canEdit, pinArtifact, unpinArtifact, toggleArtifactTask } = usePtsProjectMetaEdits(
    environmentId,
    projectId,
  );
  const setOpenDocument = usePtsUiStore((state) => state.setOpenDocument);
  const openDocument = (artifact: Pick<PtsPinnedArtifact, "title" | "content">, id?: string) =>
    setOpenDocument({
      environmentId,
      projectId,
      title: artifact.title,
      content: artifact.content,
      path: null,
      artifactId: id ?? null,
      sourceThreadId: null,
    });
  const askCoordinator = () => {
    const drafts = useComposerDraftStore.getState();
    const typed = drafts.getComposerDraft(composerDraftTarget)?.prompt.trimEnd() ?? "";
    const request = gt`Write a short markdown checklist of what is left in this project, so I can pin it to the custom view.`;
    // Added after what is already typed, which is never replaced.
    drafts.setPrompt(composerDraftTarget, typed === "" ? request : `${typed}\n\n${request}`);
    requestWorkspaceFocus({ area: "composer" });
  };
  if (query.data === null) {
    return query.error === null ? null : <PtsPanelNote>{query.error}</PtsPanelNote>;
  }
  const artifacts = query.data.pinnedArtifacts;
  const form = adding ? (
    <PtsArtifactForm
      onPin={pinArtifact}
      onOpen={(draft) => openDocument(draft)}
      onClose={() => setAdding(false)}
    />
  ) : null;
  const pinButton =
    canEdit && !adding ? (
      <Button variant="outline" size="xs" onClick={() => setAdding(true)}>
        <PlusIcon />
        <T>Pin artifact</T>
      </Button>
    ) : null;
  if (artifacts.length === 0) {
    return (
      <div className="h-full min-h-0 overflow-y-auto">
        {form}
        <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-foreground">
              <T>Nothing pinned yet</T>
            </p>
            <p className="max-w-72 text-xs text-balance text-muted-foreground">
              <T>Pin a checklist or note to keep it in view while the threads work.</T>
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {pinButton}
            <Button variant="ghost" size="xs" onClick={askCoordinator}>
              <T>Ask coordinator</T>
            </Button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="h-full min-h-0 overflow-y-auto">
      {form}
      {artifacts.map((artifact) => (
        <article
          key={artifact.id}
          className="group/artifact border-b border-border/60 px-3 py-2 last:border-b-0"
        >
          <header className="flex h-7 items-center gap-2">
            <h3 className="min-w-0 truncate text-sm font-medium text-foreground" dir="auto">
              {artifact.title}
            </h3>
            <TaskProgress content={artifact.content} />
            <span className="flex-1" />
            <span className="flex shrink-0 opacity-0 group-hover/artifact:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              <SharedTooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={gt`Open ${{ name: artifact.title }} in viewer`}
                    onClick={() => openDocument(artifact, artifact.id)}
                  >
                    <ExternalLinkIcon />
                  </Button>
                }
                label={<T>Open in viewer</T>}
              />
              {canEdit ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={gt`Unpin ${{ name: artifact.title }}`}
                      onClick={() => void unpinArtifact(artifact.id)}
                    >
                      <PinOffIcon />
                    </Button>
                  }
                  label={<T>Unpin</T>}
                />
              ) : null}
            </span>
          </header>
          <ChatMarkdown
            text={artifact.content}
            cwd={undefined}
            environmentId={environmentId}
            {...(canEdit
              ? { onTaskListChange: (change) => void toggleArtifactTask(artifact, change) }
              : {})}
          />
        </article>
      ))}
      <div className="flex gap-2 px-3 py-3">
        {pinButton}
        <Button variant="ghost" size="xs" onClick={askCoordinator}>
          <T>Ask coordinator</T>
        </Button>
      </div>
    </div>
  );
}

export function TaskProgress(props: { readonly content: string }) {
  const gt = useGT();
  const tasks = listMarkdownTasks(props.content);
  if (tasks.length === 0) return null;
  const done = tasks.filter((task) => task.checked).length;
  return (
    <span
      className="shrink-0 text-2xs text-muted-foreground tabular-nums"
      aria-label={gt`${{ done }} of ${{ total: tasks.length }} tasks done`}
    >
      {done}/{tasks.length}
    </span>
  );
}
