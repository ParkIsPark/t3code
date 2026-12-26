import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { NetworkIcon } from "lucide-react";

import { type PtsThreadScale, usePtsUiStore } from "../../ptsUiStore";
import { ptsSetThreadScale, ptsSettingsAtom, ptsThreadScaleAtom } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComposerSelectControl } from "../chat/ComposerControl";
import { useComposerMenuProps } from "../chat/composerEventScope";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { Select, SelectItem, SelectPopup } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SCALE_LABELS } from "./ptsPresentation";
import { usePendingPatches } from "./usePendingPatches";
import { usePtsResult } from "./usePtsActions";

const SCALES = Object.keys(SCALE_LABELS) as PtsThreadScale[];

const latest = (_: PtsThreadScale, next: PtsThreadScale) => next;

/**
 * How much of a swarm this thread should use; the machine's default until one is picked. A
 * draft keeps its pick on this client until its thread starts. Key it by thread.
 */
export function PtsComposerScaleSelect(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly isServerThread: boolean;
  readonly className?: string;
}) {
  const { environmentId, threadId, isServerThread } = props;
  const gt = useGT();
  const m = useMessages();
  const composerMenuProps = useComposerMenuProps();
  const report = usePtsResult();
  const draftScale = usePtsUiStore((state) => state.draftScaleByThreadId[threadId]);
  const setDraftScale = usePtsUiStore((state) => state.setDraftScale);
  const canSave = useAtomValue(ptsSetThreadScale.permissionAtom(environmentId));
  const saveScale = useAtomCommand(ptsSetThreadScale, { reportFailure: false });
  const saved = useEnvironmentQueryData(
    isServerThread ? ptsThreadScaleAtom(environmentId, threadId) : null,
  );
  const settings = useEnvironmentQueryData(ptsSettingsAtom(environmentId));
  const { value: scale, patch } = usePendingPatches<PtsThreadScale, PtsThreadScale>(
    draftScale ?? saved?.scale ?? settings?.defaultScale ?? "auto",
    latest,
    async (next) =>
      report(
        gt`Could not save the work scale`,
        await saveScale({ environmentId, input: { threadId, scale: next } }),
      ),
  );
  const label = m(SCALE_LABELS[scale]);
  return (
    <Select
      modal={false}
      value={scale}
      disabled={isServerThread && !canSave}
      onValueChange={(value) => {
        if (value === null) return;
        setDraftScale(threadId, isServerThread ? null : value);
        if (isServerThread) void patch(value);
      }}
    >
      <SharedTooltipTrigger
        render={
          <ComposerSelectControl
            size="xs"
            className={props.className}
            aria-label={gt`Work scale: ${{ scale: label }}`}
            data-composer-context-control
          />
        }
        label={<T>Work scale for this thread</T>}
      >
        <NetworkIcon aria-hidden className="size-3" />
        <ComposerContextLabel>{label}</ComposerContextLabel>
      </SharedTooltipTrigger>
      <SelectPopup side="top" align="end" alignItemWithTrigger={false} {...composerMenuProps}>
        {SCALES.map((value) => (
          <SelectItem key={value} value={value}>
            {m(SCALE_LABELS[value])}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
