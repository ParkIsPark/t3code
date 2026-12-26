import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PtsProjectItemKind } from "@t3tools/contracts/pts";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { ptsProjectItemsAtom, ptsRecordDecision } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { PtsPanelNote } from "./PtsPanelSection";
import { PtsProjectItemRow } from "./PtsProjectItemRow";
import { usePtsPromotion, usePtsResult } from "./usePtsActions";

type ItemFilter = "all" | PtsProjectItemKind;

/** The project's kept decisions, findings, and artifacts, with a way to write one down here. */
export function PtsProjectItems(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onOpenSource: (threadId: ThreadId, seq: number) => void;
}) {
  const { environmentId, projectId } = props;
  const gt = useGT();
  const [filter, setFilter] = useState<ItemFilter>("all");
  const [recording, setRecording] = useState(false);
  const items = useEnvironmentQueryData(ptsProjectItemsAtom(environmentId, projectId));
  const canRecord = useAtomValue(ptsRecordDecision.permissionAtom(environmentId));
  const { canPromote, unpromote } = usePtsPromotion(environmentId);
  const shown = (items ?? [])
    .filter((item) => item.removedAt === null && (filter === "all" || item.kind === filter))
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-3 pb-2">
        <ToggleGroup
          aria-label={gt`Filter items`}
          value={[filter]}
          onValueChange={([value]) => {
            if (value !== undefined) setFilter(value as ItemFilter);
          }}
        >
          <Toggle value="all">
            <T context="project board filter: every kind">All</T>
          </Toggle>
          <Toggle value="decision">
            <T>Decisions</T>
          </Toggle>
          <Toggle value="finding">
            <T>Findings</T>
          </Toggle>
          <Toggle value="artifact">
            <T>Artifacts</T>
          </Toggle>
        </ToggleGroup>
        <span className="flex-1" />
        {canRecord && !recording ? (
          <Button variant="ghost-muted" size="xs" onClick={() => setRecording(true)}>
            <PlusIcon />
            <T>Record decision</T>
          </Button>
        ) : null}
      </div>
      {canRecord && recording ? (
        <RecordDecision
          environmentId={environmentId}
          projectId={projectId}
          onClose={() => setRecording(false)}
        />
      ) : null}
      {items === null ? null : shown.length === 0 ? (
        <PtsPanelNote>
          {filter === "all" ? (
            <T>Promote a post from a swarm board, or record a decision, to keep it here.</T>
          ) : (
            <T>Nothing of this kind yet.</T>
          )}
        </PtsPanelNote>
      ) : (
        <ul className="m-0 list-none border-t border-border/60 p-0">
          {shown.map((item) => (
            <PtsProjectItemRow
              key={item.id}
              item={item}
              onOpenSource={props.onOpenSource}
              onUnpromote={canPromote ? (threadId, seq) => void unpromote(threadId, seq) : null}
            />
          ))}
        </ul>
      )}
    </>
  );
}

export function RecordDecision(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onClose: () => void;
}) {
  const { environmentId, projectId, onClose } = props;
  const gt = useGT();
  const report = usePtsResult();
  const record = useAtomCommand(ptsRecordDecision, { reportFailure: false });
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const trimmed = title.trim();
    if (trimmed === "" || saving) return;
    setSaving(true);
    const result = await record({ environmentId, input: { projectId, title: trimmed } });
    setSaving(false);
    if (report(gt`Could not record the decision`, result)) onClose();
  };
  return (
    <div className="flex items-center gap-2 border-t border-border/60 px-3 py-2">
      <Input
        size="compact"
        autoFocus
        dir="auto"
        maxLength={256}
        value={title}
        readOnly={saving}
        aria-label={gt`Decision`}
        placeholder={gt`What was decided?`}
        onChange={(event) => setTitle(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            void save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      />
      <Button size="xs" disabled={saving || title.trim() === ""} onClick={() => void save()}>
        <T>Save</T>
      </Button>
      <Button variant="ghost" size="xs" onClick={onClose}>
        <T>Cancel</T>
      </Button>
    </div>
  );
}
