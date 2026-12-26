import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PtsPinnedFile } from "@t3tools/contracts/pts";
import { T, useGT } from "gt-react";
import { FileIcon, FileTextIcon, FolderIcon, PlusIcon, XIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { usePtsUiStore } from "../../ptsUiStore";
import { useProject } from "../../state/entities";
import { ptsProjectMetaAtom } from "../../state/pts";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { PtsArtifactForm } from "./PtsArtifactForm";
import { PtsPanelNote, PtsPanelSection } from "./PtsPanelSection";
import { usePtsProjectMetaEdits } from "./usePtsActions";

const AUTOSAVE_DELAY_MS = 1_000;

export function PtsProjectContextTab(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onOpenFile: (relativePath: string) => void;
}) {
  const { environmentId, projectId } = props;
  const gt = useGT();
  const [adding, setAdding] = useState<"file" | "artifact" | null>(null);
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const metaQuery = useEnvironmentQuery(ptsProjectMetaAtom(environmentId, projectId));
  const meta = metaQuery.data;
  const { canEdit, patch, pinArtifact, unpinArtifact } = usePtsProjectMetaEdits(
    environmentId,
    projectId,
  );
  const setOpenDocument = usePtsUiStore((state) => state.setOpenDocument);
  if (meta === null) {
    return metaQuery.error === null ? null : <PtsPanelNote>{metaQuery.error}</PtsPanelNote>;
  }
  const folders = project?.trackedFolders ?? [];
  const openFile = (path: string) => {
    const root = project?.workspaceRoot;
    const inProject =
      root !== undefined && path.startsWith(root) && /^[\\/]/.test(path.slice(root.length));
    props.onOpenFile(inProject ? path.slice(root.length + 1) : path);
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center border-b border-border/60 pr-2 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          <T>Shared by every thread in this project</T>
        </h2>
        {canEdit ? (
          <Menu>
            <MenuTrigger
              render={
                <Button variant="ghost-muted" size="icon-xs" aria-label={gt`Add to context`} />
              }
            >
              <PlusIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => setAdding("file")}>
                <FileIcon />
                <T>Add pinned file</T>
              </MenuItem>
              <MenuItem onClick={() => setAdding("artifact")}>
                <FileTextIcon />
                <T>Add artifact</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {adding === "file" ? (
          <PinnedFileForm
            onAdd={(file) => patch({ addPinnedFile: file })}
            onClose={() => setAdding(null)}
          />
        ) : adding === "artifact" ? (
          <PtsArtifactForm
            onPin={pinArtifact}
            onOpen={({ title, content }) =>
              setOpenDocument({
                environmentId,
                projectId,
                title,
                content,
                path: null,
                artifactId: null,
                sourceThreadId: null,
              })
            }
            onClose={() => setAdding(null)}
          />
        ) : null}
        <PtsPanelSection title={<T>Instructions</T>}>
          <SavedText
            key={`instructions:${projectId}`}
            saved={meta.instructions}
            label={gt`Instructions`}
            placeholder={gt`What every thread in this project should follow`}
            rows={5}
            maxLength={32_768}
            readOnly={!canEdit}
            onSave={(instructions) => patch({ instructions })}
          />
        </PtsPanelSection>
        <PtsPanelSection title={<T>Initial goal</T>}>
          <SavedText
            key={`goal:${projectId}`}
            saved={meta.initialGoal}
            label={gt`Initial goal`}
            placeholder={gt`What this project set out to do`}
            rows={2}
            maxLength={8_000}
            readOnly={!canEdit}
            onSave={(initialGoal) => patch({ initialGoal })}
          />
        </PtsPanelSection>
        <PtsPanelSection title={<T>Pinned files</T>}>
          {meta.pinnedFiles.length === 0 ? (
            <PtsPanelNote>
              <T>No pinned files.</T>
            </PtsPanelNote>
          ) : (
            <ul className="m-0 list-none p-0">
              {meta.pinnedFiles.map((file) => (
                <ContextRow
                  key={file.path}
                  icon={<FileIcon aria-hidden />}
                  title={file.label ?? file.path}
                  detail={file.label === undefined ? null : file.path}
                  onOpen={() => openFile(file.path)}
                  removeLabel={gt`Remove ${{ name: file.label ?? file.path }}`}
                  onRemove={canEdit ? () => void patch({ removePinnedFilePath: file.path }) : null}
                />
              ))}
            </ul>
          )}
        </PtsPanelSection>
        <PtsPanelSection title={<T>Linked folders</T>}>
          {folders.length === 0 ? (
            <PtsPanelNote>
              <T>Folders linked in the project's settings appear here.</T>
            </PtsPanelNote>
          ) : (
            <ul className="m-0 list-none p-0">
              {folders.map((folder) => (
                <ContextRow
                  key={folder.path}
                  icon={<FolderIcon aria-hidden />}
                  title={folder.name}
                  detail={folder.path}
                />
              ))}
            </ul>
          )}
        </PtsPanelSection>
        <PtsPanelSection title={<T>Pinned artifacts</T>}>
          {meta.pinnedArtifacts.length === 0 ? (
            <PtsPanelNote>
              <T>No pinned artifacts.</T>
            </PtsPanelNote>
          ) : (
            <ul className="m-0 list-none p-0">
              {meta.pinnedArtifacts.map((artifact) => (
                <ContextRow
                  key={artifact.id}
                  icon={<FileTextIcon aria-hidden />}
                  title={artifact.title}
                  detail={artifact.path ?? null}
                  onOpen={() =>
                    setOpenDocument({
                      environmentId,
                      projectId,
                      title: artifact.title,
                      path: artifact.path ?? null,
                      content: artifact.content,
                      artifactId: artifact.id,
                      sourceThreadId: artifact.sourceThreadId ?? null,
                    })
                  }
                  removeLabel={gt`Unpin ${{ name: artifact.title }}`}
                  onRemove={canEdit ? () => void unpinArtifact(artifact.id) : null}
                />
              ))}
            </ul>
          )}
        </PtsPanelSection>
      </div>
    </div>
  );
}

function ContextRow(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly detail: string | null;
  readonly onOpen?: () => void;
  readonly removeLabel?: string;
  readonly onRemove?: (() => void) | null;
}) {
  const { onOpen, onRemove } = props;
  const label = (
    <>
      <span className="shrink-0 text-muted-foreground [&_svg]:size-3.5">{props.icon}</span>
      <span className="min-w-0 truncate text-xs text-foreground" dir="auto">
        {props.title}
      </span>
      {props.detail !== null ? (
        <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground" dir="ltr">
          {props.detail}
        </span>
      ) : null}
    </>
  );
  const rowClassName = "flex h-8 min-w-0 flex-1 items-center gap-2 pr-2 pl-3 text-left";
  return (
    <li className="group/context flex items-center hover:bg-accent/50">
      {onOpen === undefined ? (
        <div className={rowClassName}>{label}</div>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 pr-2 pl-3 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {label}
        </button>
      )}
      {onRemove ? (
        <span className="pr-2 opacity-0 group-hover/context:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-micro"
                aria-label={props.removeLabel}
                onClick={onRemove}
              >
                <XIcon />
              </Button>
            }
            label={props.removeLabel}
          />
        </span>
      ) : null}
    </li>
  );
}

function SavedText(props: {
  readonly saved: string;
  readonly label: string;
  readonly placeholder: string;
  readonly rows: number;
  readonly maxLength: number;
  readonly readOnly: boolean;
  readonly onSave: (text: string) => Promise<boolean>;
}) {
  // Only an unsaved edit is held here, so a change from another device still shows.
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef<string | null>(null);
  const queued = useRef<string | null>(null);
  // Never skips text equal to `props.saved`: a save still on its way may be about to replace that.
  const save = async (text: string) => {
    clearTimeout(timer.current);
    if (saving.current !== null) {
      queued.current = text === saving.current ? null : text;
      return;
    }
    let next: string | null = text;
    while (next !== null) {
      const sent: string = next;
      saving.current = sent;
      const saved = await props.onSave(sent);
      saving.current = null;
      next = queued.current;
      queued.current = null;
      if (saved && next === null) setDraft((current) => (current === sent ? null : current));
    }
  };
  return (
    <div className="px-3 pb-1">
      <Textarea
        size="sm"
        rows={props.rows}
        dir="auto"
        value={draft ?? props.saved}
        readOnly={props.readOnly}
        maxLength={props.maxLength}
        aria-label={props.label}
        placeholder={props.placeholder}
        onChange={(event) => {
          const text = event.currentTarget.value;
          setDraft(text);
          clearTimeout(timer.current);
          // Runs on past an unmount, so closing the tab mid-sentence keeps the edit.
          timer.current = setTimeout(() => void save(text), AUTOSAVE_DELAY_MS);
        }}
        onBlur={() => {
          if (draft !== null) void save(draft);
        }}
      />
    </div>
  );
}

function PinnedFileForm(props: {
  readonly onAdd: (file: PtsPinnedFile) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [path, setPath] = useState("");
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const add = async () => {
    if (path.trim() === "" || saving) return;
    setSaving(true);
    const saved = await props.onAdd({
      path: path.trim(),
      ...(label.trim() === "" ? {} : { label: label.trim() }),
    });
    setSaving(false);
    if (saved) props.onClose();
  };
  return (
    <form
      className="flex flex-col gap-2 border-b border-border/60 px-3 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}
    >
      <Input
        size="compact"
        autoFocus
        dir="ltr"
        maxLength={2_048}
        value={path}
        aria-label={gt`File path`}
        placeholder={gt`Path in the project, such as docs/plan.md`}
        onChange={(event) => setPath(event.currentTarget.value)}
      />
      <Input
        size="compact"
        dir="auto"
        maxLength={256}
        value={label}
        aria-label={gt`Label`}
        placeholder={gt`Label (optional)`}
        onChange={(event) => setLabel(event.currentTarget.value)}
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="xs" onClick={props.onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="xs" disabled={saving || path.trim() === ""}>
          <T>Pin file</T>
        </Button>
      </div>
    </form>
  );
}
