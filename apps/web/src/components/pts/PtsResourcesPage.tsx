import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PtsPreSpawnDecision, PtsResourceSnapshot } from "@t3tools/contracts/pts";
import { formatPercent } from "@t3tools/shared/usageFormat";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { msg, T, useGT, useLocale, useMessages, Var, type Msg } from "gt-react";
import { useState } from "react";

import { isElectron } from "~/env";

import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { ptsResourcesAtom } from "../../state/pts";
import { type EnvironmentQueryView, useEnvironmentQuery } from "../../state/query";
import { RelativeTime } from "../RelativeTime";
import { SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { PtsPanelNote } from "./PtsPanelSection";
import { PtsResourceBudget } from "./PtsResourceBudget";
import { PtsResourceLocks } from "./PtsResourceLocks";

type BusStatus = PtsResourceSnapshot["locks"]["status"];

const BUS_STATUS_LABELS: Record<BusStatus, string | Msg> = {
  connected: msg({ context: "agent-bus connection status" })`Connected`,
  offline: msg({ context: "agent-bus connection status" })`Offline`,
  unavailable: msg({ context: "agent-bus connection status" })`Unavailable`,
};
const BUS_STATUS_BADGES = {
  connected: "success",
  offline: "warning",
  unavailable: "secondary",
} as const;

/** What this machine has left, who holds its shared resources, and what the last checks said. */
export function PtsResourcesPage() {
  const { environmentId: asked } = useSearch({ from: "/_chat/resources" });
  const gt = useGT();
  const navigate = useNavigate();
  const primaryId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const connected = environments.filter(({ environmentId }) =>
    connectedIds.includes(environmentId),
  );
  const environmentId =
    asked ??
    (primaryId !== null && connectedIds.includes(primaryId)
      ? primaryId
      : (connected[0]?.environmentId ?? null));
  const label =
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    environmentId;
  const isConnected = environmentId !== null && connectedIds.includes(environmentId);
  const query = useEnvironmentQuery(isConnected ? ptsResourcesAtom(environmentId) : null);
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden md:h-dvh">
      <div className="flex h-full min-h-0 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border/60">
          <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
            <h1 className="min-w-0 truncate text-sm font-medium text-foreground">
              <T>Resources and locks</T>
            </h1>
            {query.data === null ? null : <BusStatusBadge status={query.data.locks.status} />}
            <span className="flex-1" />
            {connected.length > 1 || (!isConnected && connected.length > 0) ? (
              <Select
                value={environmentId}
                onValueChange={(next) => {
                  if (next === null) return;
                  void navigate({
                    to: "/resources",
                    search: { environmentId: next },
                    replace: true,
                  });
                }}
              >
                <SelectTrigger
                  size="xs"
                  className="w-auto min-w-0 max-w-32 sm:max-w-56"
                  aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
                >
                  <SelectValue>{label}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {connected.map((environment) => (
                    <SelectItem key={environment.environmentId} value={environment.environmentId}>
                      {environment.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            {isConnected ? <RefreshButton query={query} /> : null}
          </div>
        </WorkspacePageHeader>
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <WorkspacePageContainer className="gap-8">
            {!isConnected ? (
              <PtsPanelNote>
                {label === null ? (
                  <T>Connect to a machine to see its resources and locks.</T>
                ) : (
                  <T>
                    <Var>{label}</Var> is not connected.
                  </T>
                )}
              </PtsPanelNote>
            ) : (
              <>
                {query.error === null ? null : (
                  <p role="alert" className="px-3 text-sm text-muted-foreground sm:px-4" dir="auto">
                    {query.error}
                  </p>
                )}
                {query.data === null ? null : (
                  <Resources
                    key={environmentId}
                    environmentId={environmentId}
                    snapshot={query.data}
                  />
                )}
              </>
            )}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}

function BusStatusBadge({ status }: { readonly status: BusStatus }) {
  const m = useMessages();
  return (
    <SharedTooltipTrigger
      render={<Badge variant={BUS_STATUS_BADGES[status]} />}
      label={<T>Connection to agent-bus, which keeps the locks</T>}
      side="bottom"
    >
      {m(BUS_STATUS_LABELS[status])}
    </SharedTooltipTrigger>
  );
}

function RefreshButton({
  query,
}: {
  readonly query: EnvironmentQueryView<PtsResourceSnapshot, unknown>;
}) {
  const gt = useGT();
  // The sample on screen when pressed: only a refresh asked for spins, not each poll.
  const [pressedAt, setPressedAt] = useState<number | null>(null);
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt({ context: "verb, reads the machine's load again" })`Refresh`}
          onClick={() => {
            setPressedAt(query.dataUpdatedAt);
            query.refresh();
          }}
        >
          <RefreshIcon refreshing={query.isPending && pressedAt === query.dataUpdatedAt} />
        </Button>
      }
      label={<T context="verb, reads the machine's load again">Refresh</T>}
      side="bottom"
    />
  );
}

function Resources(props: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: PtsResourceSnapshot;
}) {
  const { environmentId, snapshot } = props;
  return (
    <>
      <PtsResourceBudget environmentId={environmentId} snapshot={snapshot} />
      <PtsResourceLocks environmentId={environmentId} state={snapshot.locks} />
      <SettingsSection
        title={<T>Recent launch checks</T>}
        description={<T>What the budget said before each session or local GPU model started.</T>}
        variant="plain"
      >
        <LaunchChecks decisions={snapshot.recentDecisions} />
      </SettingsSection>
    </>
  );
}

const OUTCOME_LABELS: Record<PtsPreSpawnDecision["outcome"], string | Msg> = {
  allowed: msg({ context: "a session launch checked against the budget" })`Allowed`,
  warned: msg({ context: "a session launch checked against the budget" })`Warned`,
  blocked: msg({ context: "a session launch checked against the budget" })`Blocked`,
};
const OUTCOME_BADGES = { allowed: "secondary", warned: "warning", blocked: "error" } as const;

function LaunchChecks({ decisions }: { readonly decisions: readonly PtsPreSpawnDecision[] }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  if (decisions.length === 0) {
    return (
      <div className="sm:px-1">
        <PtsPanelNote>
          <T>No launches recorded yet.</T>
        </PtsPanelNote>
      </div>
    );
  }
  return (
    <ul className="m-0 list-none border-t border-border/60 p-0">
      {decisions.map((decision) => (
        <li
          key={`${decision.at}:${decision.threadId}:${decision.driver}`}
          className="border-b border-border/60 px-3 py-2 sm:px-4"
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge variant={OUTCOME_BADGES[decision.outcome]}>
              {m(OUTCOME_LABELS[decision.outcome])}
            </Badge>
            <span className="min-w-0 flex-1 truncate text-sm text-foreground" dir="ltr">
              {decision.driver} / {decision.model}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {decision.projectedVramPercent === null
                ? gt`Projected RAM ${{ percent: formatPercent(decision.projectedRamPercent / 100, 1, locale) }}`
                : gt`Projected GPU memory ${{ percent: formatPercent(decision.projectedVramPercent / 100, 1, locale) }}`}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              <RelativeTime timestamp={decision.at} />
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground" dir="auto">
            {/* A local model's launch is also allowed when there is no GPU reading to judge it by. */}
            {decision.outcome === "allowed" &&
            (decision.driver !== "local" || decision.projectedVramPercent !== null) ? (
              <T>Within the resource budget.</T>
            ) : (
              decision.reason
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}
