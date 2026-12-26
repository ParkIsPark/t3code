import { T, useMessages } from "gt-react";

import { cn } from "~/lib/utils";

import { WORKER_STATUS_DOTS, WORKER_STATUS_LABELS, type WorkerStatus } from "./ptsPresentation";

export function PtsWorkerStatus(props: { readonly status: WorkerStatus | null }) {
  const m = useMessages();
  if (props.status === null) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", WORKER_STATUS_DOTS[props.status])}
      />
      {props.status === "waiting" ? (
        <T context="swarm worker status: parked, using zero tokens">Waiting · 0 tok</T>
      ) : (
        m(WORKER_STATUS_LABELS[props.status])
      )}
    </span>
  );
}
