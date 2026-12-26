import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { NetworkIcon } from "lucide-react";

import { type PtsThreadScale, usePtsUiStore } from "../../ptsUiStore";
import { ptsSettingsAtom } from "../../state/pts";
import { useEnvironmentQueryData } from "../../state/query";
import { ComposerSelectControl } from "../chat/ComposerControl";
import { useComposerMenuProps } from "../chat/composerEventScope";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { Select, SelectItem, SelectPopup } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SCALE_LABELS } from "./ptsPresentation";

const SCALES = Object.keys(SCALE_LABELS) as PtsThreadScale[];

/** How much of a swarm this thread should use; the machine's default until one is picked. */
export function PtsComposerScaleSelect(props: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly className?: string;
}) {
  const { environmentId, threadKey } = props;
  const gt = useGT();
  const m = useMessages();
  const composerMenuProps = useComposerMenuProps();
  const picked = usePtsUiStore((state) => state.threadScaleByKey[threadKey]);
  const setThreadScale = usePtsUiStore((state) => state.setThreadScale);
  const settings = useEnvironmentQueryData(ptsSettingsAtom(environmentId));
  const scale = picked ?? settings?.defaultScale ?? "auto";
  const label = m(SCALE_LABELS[scale]);
  return (
    <Select
      modal={false}
      value={scale}
      onValueChange={(value) => {
        if (value !== null) setThreadScale(threadKey, value);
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
