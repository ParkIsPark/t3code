import { useAtomValue } from "@effect/atom-react";
import type { WorkflowAbProposal } from "@t3tools/client-runtime/workflows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PtsRenewalSnapshot } from "@t3tools/contracts/pts";
import type { WorkflowRun } from "@t3tools/contracts/workflow";
import { msg, T, useGT, useMessages } from "gt-react";
import { Undo2Icon } from "lucide-react";
import { useState } from "react";

import { ptsUndoRenewalSnapshot, ptsWatchersStatusAtom } from "../../state/pts";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { usePtsResult } from "./usePtsActions";

const CADENCE_LABELS: Record<WorkflowAbProposal["cadence"], string> = {
  weekly: msg("Weekly renewal"),
  monthly: msg("Monthly retro"),
};
const RENEWAL_WORKFLOWS: ReadonlySet<string> = new Set(["pts-weekly-renewal", "pts-monthly-retro"]);

export function PtsRenewalCadenceBadge(props: { readonly cadence: WorkflowAbProposal["cadence"] }) {
  const m = useMessages();
  return <Badge variant="secondary">{m(CADENCE_LABELS[props.cadence])}</Badge>;
}

/** The two changes a renewal question offers, side by side, above the buttons that pick one. */
export function PtsRenewalProposalCard({ proposal }: { readonly proposal: WorkflowAbProposal }) {
  const gt = useGT();
  return (
    <section aria-label={gt`Proposed change`} className="mb-3 max-h-[40vh] overflow-y-auto">
      <PtsRenewalCadenceBadge cadence={proposal.cadence} />
      <dl className="mt-2 grid border-y border-border/60 max-sm:divide-y max-sm:divide-border/60 sm:grid-cols-2 sm:divide-x sm:divide-border/60">
        <div className="min-w-0 py-2 sm:pe-3">
          <dt className="text-xs font-medium text-muted-foreground">
            <T>Option A</T>
          </dt>
          <dd className="mt-0.5 text-sm wrap-anywhere whitespace-pre-wrap" dir="auto">
            {proposal.optionA}
          </dd>
        </div>
        <div className="min-w-0 py-2 sm:ps-3">
          <dt className="text-xs font-medium text-muted-foreground">
            <T>Option B</T>
          </dt>
          <dd className="mt-0.5 text-sm wrap-anywhere whitespace-pre-wrap" dir="auto">
            {proposal.optionB}
          </dd>
        </div>
      </dl>
      <h4 className="mt-2 text-xs font-medium text-muted-foreground">
        <T context="what a proposed change is based on">Evidence</T>
      </h4>
      <p className="mt-0.5 text-xs wrap-anywhere text-foreground" dir="auto">
        {proposal.evidenceSummary}
      </p>
    </section>
  );
}

/** Puts back what an applied renewal changed, or says that was already done. */
export function PtsRenewalUndo(props: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: PtsRenewalSnapshot;
  /** The button says what it undoes, where nothing beside it does. */
  readonly standalone?: boolean;
}) {
  const { environmentId, snapshot } = props;
  const gt = useGT();
  const report = usePtsResult();
  const canUndo = useAtomValue(ptsUndoRenewalSnapshot.permissionAtom(environmentId));
  const undo = useAtomCommand(ptsUndoRenewalSnapshot, { reportFailure: false });
  const [sending, setSending] = useState(false);
  if (snapshot.revertedAt !== null) {
    return (
      <Badge variant="secondary">
        <T context="an applied change that was undone">Reverted</T>
      </Badge>
    );
  }
  const run = async () => {
    setSending(true);
    const result = await undo({ environmentId, input: { snapshotId: snapshot.id } });
    setSending(false);
    if (!report(gt`Could not undo the change`, result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Change undone`,
        description: snapshot.summary,
      }),
    );
  };
  return (
    <Button
      variant="outline"
      size="xs"
      disabled={sending || !canUndo}
      aria-label={props.standalone ? undefined : gt`Undo: ${{ summary: snapshot.summary }}`}
      onClick={() => void run()}
    >
      <Undo2Icon />
      {props.standalone ? (
        <T>Undo applied change</T>
      ) : (
        <T context="verb, takes back an applied change">Undo</T>
      )}
    </Button>
  );
}

/** The undo for what a renewal run applied; nothing for any other workflow's run. */
export function PtsRenewalRunUndo(props: {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun | null;
  readonly undoSnapshotId?: string | undefined;
}) {
  const { environmentId, run, undoSnapshotId } = props;
  const renewal =
    undoSnapshotId !== undefined || (run !== null && RENEWAL_WORKFLOWS.has(run.workflow));
  // Only a renewal run reads this, so other workflows' readers never poll it.
  const { data } = useEnvironmentQuery(renewal ? ptsWatchersStatusAtom(environmentId) : null);
  const snapshot = data?.renewalWorkflows.recentSnapshots.find(
    (candidate) => candidate.runId === run?.runId || candidate.id === undoSnapshotId,
  );
  if (snapshot === undefined) return null;
  return (
    <div className="mb-2 flex min-w-0 items-center gap-2 text-xs">
      <span className="min-w-0 truncate text-muted-foreground" dir="auto">
        {snapshot.summary}
      </span>
      <PtsRenewalUndo environmentId={environmentId} snapshot={snapshot} standalone />
    </div>
  );
}
