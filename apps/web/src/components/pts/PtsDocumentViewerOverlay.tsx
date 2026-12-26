import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { setMarkdownTaskChecked } from "@t3tools/shared/markdownTaskEdits";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  PinIcon,
  PinOffIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { randomUUID } from "~/lib/utils";

import { type PtsOpenDocument, usePtsUiStore } from "../../ptsUiStore";
import { ptsProjectMetaAtom } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { holdFocus } from "./holdFocus";
import { TaskProgress } from "./PtsProjectCustomViewTab";
import { useDocumentFind } from "./useDocumentFind";
import { usePtsProjectMetaEdits } from "./usePtsActions";

/** The open document, if it belongs to this project. */
function useProjectDocument(environmentId: EnvironmentId, projectId: ProjectId | null) {
  return usePtsUiStore(({ openDocument }) =>
    openDocument?.environmentId === environmentId && openDocument.projectId === projectId
      ? openDocument
      : null,
  );
}

/** Whether a document covers the message list, which then leaves the tab order. */
export const usePtsDocumentOpen = (environmentId: EnvironmentId, projectId: ProjectId | null) =>
  useProjectDocument(environmentId, projectId) !== null;

/** A project document over the message list; the composer below it and the side panel stay live. */
export function PtsDocumentViewerOverlay(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  /** Height the composer covers at the bottom of the chat column. */
  readonly bottomInset: number;
}) {
  const document = useProjectDocument(props.environmentId, props.projectId);
  if (document === null) return null;
  return (
    <DocumentViewer
      key={document.artifactId ?? `draft:${document.title}`}
      document={document}
      bottomInset={props.bottomInset}
    />
  );
}

function DocumentViewer(props: {
  readonly document: PtsOpenDocument;
  readonly bottomInset: number;
}) {
  const { document } = props;
  const { environmentId, projectId } = document;
  const gt = useGT();
  const setOpenDocument = usePtsUiStore((state) => state.setOpenDocument);
  const meta = useEnvironmentQueryData(
    projectId === null ? null : ptsProjectMetaAtom(environmentId, projectId),
  );
  const pinned = meta?.pinnedArtifacts.find((artifact) => artifact.id === document.artifactId);
  const content = pinned?.content ?? document.content;
  const title = pinned?.title ?? document.title;
  const { canEdit, pinArtifact, unpinArtifact, toggleArtifactTask } = usePtsProjectMetaEdits(
    environmentId,
    projectId,
  );
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const find = useDocumentFind(body, query);
  const close = () => setOpenDocument(null);

  const togglePin = async () => {
    setSaving(true);
    if (pinned !== undefined) {
      // Kept as it was saved last, so the document can stay open and be pinned again.
      setOpenDocument({ ...document, title, content });
      await unpinArtifact(pinned.id);
    } else {
      const id = document.artifactId ?? randomUUID();
      const saved = await pinArtifact({
        id,
        title,
        content,
        path: document.path,
        sourceThreadId: document.sourceThreadId,
        createdAt: new Date().toISOString(),
      });
      // The document can have been closed or replaced while it was saved.
      if (saved && usePtsUiStore.getState().openDocument === document) {
        setOpenDocument({ ...document, artifactId: id });
      }
    }
    setSaving(false);
  };

  return (
    <section
      ref={holdFocus}
      tabIndex={-1}
      aria-label={title}
      data-file-find-highlights
      className="absolute inset-0 z-10 flex flex-col bg-background outline-none"
      style={{ paddingBottom: props.bottomInset }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <header className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/60 pr-2 pl-4">
        <h2 className="min-w-0 truncate text-sm font-medium text-foreground" dir="auto">
          {title}
        </h2>
        <TaskProgress content={content} />
        <span className="flex-1" />
        <div className="w-40 shrink">
          <Input
            size="compact"
            type="search"
            maxLength={200}
            value={query}
            aria-label={gt`Search in document`}
            placeholder={gt`Search in document`}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              find.restart();
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                find.step(event.shiftKey ? -1 : 1);
              } else if (event.key === "Escape" && query !== "") {
                // The first Escape leaves the search, the next one the document.
                event.preventDefault();
                setQuery("");
              }
            }}
          />
        </div>
        {query.trim() === "" ? null : (
          <>
            <span role="status" className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              {gt`${{ position: find.position }} of ${{ total: find.count }}`}
            </span>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Previous match`}
              disabled={find.count === 0}
              onClick={() => find.step(-1)}
            >
              <ChevronUpIcon />
            </Button>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Next match`}
              disabled={find.count === 0}
              onClick={() => find.step(1)}
            >
              <ChevronDownIcon />
            </Button>
          </>
        )}
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Copy markdown`}
              onClick={() => copyToClipboard(content, undefined)}
            >
              {isCopied ? <CheckIcon /> : <CopyIcon />}
            </Button>
          }
          label={isCopied ? <T>Copied</T> : <T>Copy markdown</T>}
          side="bottom"
        />
        {canEdit ? (
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                disabled={saving}
                aria-label={
                  pinned === undefined ? gt`Pin to custom view` : gt`Unpin from custom view`
                }
                onClick={() => void togglePin()}
              >
                {pinned === undefined ? <PinIcon /> : <PinOffIcon />}
              </Button>
            }
            label={pinned === undefined ? <T>Pin to custom view</T> : <T>Unpin from custom view</T>}
            side="bottom"
          />
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Close document`}
              onClick={close}
            >
              <XIcon />
            </Button>
          }
          label={<T>Close document</T>}
          side="bottom"
        />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div ref={setBody} className="mx-auto max-w-3xl px-6 py-5">
          <ChatMarkdown
            text={content}
            cwd={undefined}
            environmentId={environmentId}
            {...(pinned === undefined
              ? {
                  onTaskListChange: (change) =>
                    setOpenDocument({
                      ...document,
                      content: setMarkdownTaskChecked(content, change.markerOffset, change.checked),
                    }),
                }
              : canEdit
                ? { onTaskListChange: (change) => void toggleArtifactTask(pinned, change) }
                : {})}
          />
        </div>
      </div>
    </section>
  );
}
