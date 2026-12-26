import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  PtsBusGuardStatus,
  PtsTestWatcherTriggerResult,
  PtsWatcherSignal,
  PtsWatchersStatus,
} from "@t3tools/contracts/pts";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { type ReactNode, useState } from "react";

import { useProjects } from "../../state/entities";
import {
  ptsEnsureCiFailWatcher,
  ptsInstallRenewalWorkflows,
  ptsTestWatcherTrigger,
  ptsWatchersStatusAtom,
} from "../../state/pts";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { RelativeTime } from "../RelativeTime";
import { matchesScheduledTaskScope } from "../settings/scheduledTasksSettings.logic";
import { SettingsSection } from "../settings/settingsLayout";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { PtsPanelNote } from "./PtsPanelSection";
import { PtsRenewalCadenceBadge, PtsRenewalUndo } from "./PtsRenewalProposalCard";
import { PtsChoiceSelect } from "./PtsSettingControls";
import { usePtsResult } from "./usePtsActions";

const SHOWN_ENTRIES = 5;
const MAX_SIGNAL_LENGTH = 4096;
// Sent to the server as a CI failure would be, so it stays as CI would write it.
const SAMPLE_SIGNAL = "CI check failed on main";
const LINK = "underline underline-offset-2 hover:text-foreground";

type TaskStatus = PtsBusGuardStatus["status"];
const TASK_STATUS_LABELS: Record<TaskStatus, string | Msg> = {
  ready: msg({ context: "a Windows scheduled task's status" })`Ready`,
  running: msg({ context: "a Windows scheduled task's status" })`Running`,
  disabled: msg({ context: "a Windows scheduled task's status" })`Disabled`,
  not_installed: msg({ context: "a Windows scheduled task's status" })`Not installed`,
  unavailable: msg({ context: "a Windows scheduled task's status" })`Unavailable`,
};
const TASK_STATUS_BADGES = {
  ready: "success",
  running: "info",
  disabled: "warning",
  not_installed: "secondary",
  unavailable: "secondary",
} as const;

/** What watches this machine without spending tokens, above the tasks that run on a schedule. */
export function PtsWatchersSection() {
  const { connectedEnvironments, environment: preferred } = useSettingsScope();
  const environment =
    connectedEnvironments.find((entry) => entry.environmentId === preferred?.environmentId) ??
    connectedEnvironments[0];
  if (environment === undefined) return null;
  return (
    <WatchersOf
      key={environment.environmentId}
      environmentId={environment.environmentId}
      label={connectedEnvironments.length > 1 ? environment.label : null}
    />
  );
}

function WatchersOf(props: {
  readonly environmentId: EnvironmentId;
  /** Named when more than one environment is in view, as only one shows here. */
  readonly label: string | null;
}) {
  const { environmentId, label } = props;
  const { data, error } = useEnvironmentQuery(ptsWatchersStatusAtom(environmentId));
  return (
    <SettingsSection
      title={
        <T context="background checks that watch for CI failures and stalled agents">Watchers</T>
      }
      description={
        label === null ? (
          <T>Checks that use no tokens until there is something to act on.</T>
        ) : (
          <T>
            Checks on <Var>{label}</Var> that use no tokens until there is something to act on.
          </T>
        )
      }
      variant="plain"
    >
      {error === null ? null : (
        <p role="alert" className="px-3 text-sm text-muted-foreground sm:px-4" dir="auto">
          {error}
        </p>
      )}
      {data !== null ? (
        <ul className="m-0 list-none border-t border-border/60 p-0">
          <CiFailWatcher environmentId={environmentId} status={data} />
          <StallMonitor status={data.stallMonitor} />
          <BusGuard status={data.busGuard} />
          <RenewalLoops environmentId={environmentId} status={data.renewalWorkflows} />
        </ul>
      ) : error === null ? (
        <div role="status" className="sm:px-1">
          <PtsPanelNote>
            <T>Loading watchers…</T>
          </PtsPanelNote>
        </div>
      ) : null}
    </SettingsSection>
  );
}

function WatcherRow(props: {
  readonly name: ReactNode;
  readonly badges: ReactNode;
  readonly actions?: ReactNode;
  readonly description: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <li className="border-b border-border/60 px-3 py-3 sm:px-4">
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="min-w-0 truncate text-sm font-medium text-foreground">{props.name}</h3>
        {props.badges}
        {props.actions ? (
          <div className="ms-auto flex shrink-0 flex-wrap items-center gap-2">{props.actions}</div>
        ) : null}
      </div>
      <p className="mt-0.5 text-xs text-pretty text-muted-foreground">{props.description}</p>
      {props.children}
    </li>
  );
}

/** Figures about one watcher, on a line that wraps between them. */
function Facts({ children }: { readonly children: ReactNode }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
      {children}
    </div>
  );
}

function OpenThreadButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  return (
    <Button
      size="xs"
      variant="outline"
      render={
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(scopeThreadRef(props.environmentId, props.threadId))}
        />
      }
    >
      <T>Open thread</T>
    </Button>
  );
}

function CiFailWatcher(props: {
  readonly environmentId: EnvironmentId;
  readonly status: PtsWatchersStatus;
}) {
  const { environmentId, status } = props;
  const gt = useGT();
  const report = usePtsResult();
  const { scope } = useSettingsScope();
  const canSetUp = useAtomValue(ptsEnsureCiFailWatcher.permissionAtom(environmentId));
  const ensure = useAtomCommand(ptsEnsureCiFailWatcher, { reportFailure: false });
  const inScope = (projectId: ProjectId) =>
    matchesScheduledTaskScope(scope, environmentId, projectId);
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && inScope(project.id),
  );
  const [picked, setPicked] = useState<ProjectId | null>(null);
  const [sending, setSending] = useState(false);
  const watcherOf = (projectId: ProjectId) =>
    status.ciFailWatchers.find((watcher) => watcher.projectId === projectId);
  const project =
    projects.find(({ id }) => id === picked) ??
    projects.find(({ id }) => watcherOf(id) !== undefined) ??
    projects[0];
  const watcher = project === undefined ? undefined : watcherOf(project.id);

  const setUp = async (projectId: ProjectId, title: string) => {
    setSending(true);
    const result = await ensure({ environmentId, input: { projectId } });
    setSending(false);
    if (!report(gt`Could not set up ci-fail-watcher`, result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`ci-fail-watcher is set up`,
        description: title,
      }),
    );
  };
  return (
    <WatcherRow
      name={<span className="font-mono">ci-fail-watcher</span>}
      badges={
        project === undefined ? null : watcher === undefined ? (
          <Badge variant="secondary">
            <T context="a watcher that is not set up for a project">Not installed</T>
          </Badge>
        ) : watcher.enabled ? (
          <Badge variant="success">
            <T context="a watcher that is set up for a project">Installed</T>
          </Badge>
        ) : (
          <Badge variant="warning">
            <T context="a watcher that is set up but switched off">Turned off</T>
          </Badge>
        )
      }
      actions={
        project === undefined ? null : (
          <>
            <div className="w-44">
              <PtsChoiceSelect
                label={gt`Project to watch`}
                value={project.id}
                choices={projects.map(({ id, title }) => ({ value: id, label: title }))}
                onChange={setPicked}
              />
            </div>
            {watcher === undefined ? (
              <Button
                size="xs"
                disabled={sending || !canSetUp}
                onClick={() => void setUp(project.id, project.title)}
              >
                <T>Set up ci-fail-watcher</T>
              </Button>
            ) : null}
          </>
        )
      }
      description={
        <T>
          Checks the project's latest CI run every 60 seconds and opens a thread only when it
          failed.
        </T>
      }
    >
      {project === undefined ? (
        <p className="mt-1.5 text-xs text-muted-foreground">
          <T>Add a project to watch its CI runs.</T>
        </p>
      ) : (
        <>
          {watcher?.lastRunAt == null ? null : (
            <Facts>
              <span>
                <T>
                  Last run{" "}
                  <Var>
                    <RelativeTime timestamp={watcher.lastRunAt} />
                  </Var>
                </T>
              </span>
            </Facts>
          )}
          <TestTrigger key={project.id} environmentId={environmentId} projectId={project.id} />
        </>
      )}
      <RecentSignals
        environmentId={environmentId}
        signals={status.recentSignals.filter((signal) => inScope(signal.projectId))}
        projectTitle={(id) => projects.find((candidate) => candidate.id === id)?.title ?? null}
      />
    </WatcherRow>
  );
}

function TestTrigger(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const { environmentId, projectId } = props;
  const gt = useGT();
  const report = usePtsResult();
  const permitted = useAtomValue(ptsTestWatcherTrigger.permissionAtom(environmentId));
  const trigger = useAtomCommand(ptsTestWatcherTrigger, { reportFailure: false });
  const [signal, setSignal] = useState(SAMPLE_SIGNAL);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<PtsTestWatcherTriggerResult | null>(null);
  const enabled = permitted && !sending;
  const ready = enabled && signal.trim() !== "";
  const send = async (dryRunNoSignal: boolean) => {
    setSending(true);
    setResult(null);
    const settled = await trigger({
      environmentId,
      input: { watcherId: "ci-fail-watcher", projectId, summary: signal.trim(), dryRunNoSignal },
    });
    setSending(false);
    if (report(gt`Could not test the watcher`, settled) && settled._tag === "Success") {
      setResult(settled.value);
    }
  };
  return (
    <form
      className="mt-2"
      aria-label={gt`Test ci-fail-watcher`}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void send(false);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-48 flex-1">
          <Input
            size="sm"
            maxLength={MAX_SIGNAL_LENGTH}
            value={signal}
            disabled={!permitted}
            aria-label={gt`Signal to test with`}
            placeholder={gt`What the failure says`}
            onChange={(event) => setSignal(event.currentTarget.value)}
          />
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={!ready}>
          <T context="verb, sends a made-up signal to a watcher">Test trigger</T>
        </Button>
        <Button size="sm" variant="ghost" disabled={!enabled} onClick={() => void send(true)}>
          <T context="verb, checks a watcher when nothing is wrong">Test empty signal (0 tok)</T>
        </Button>
      </div>
      <div role="status" className="flex flex-wrap items-center gap-2 text-xs not-empty:mt-2">
        {result === null ? null : (
          <PtsWatcherTriggerResult environmentId={environmentId} result={result} />
        )}
      </div>
      {permitted ? null : (
        <p className="mt-1.5 text-xs text-muted-foreground">
          <T>This connection may look at watchers but not change them.</T>
        </p>
      )}
    </form>
  );
}

/** What a test of ci-fail-watcher did, and the thread it led to. */
export function PtsWatcherTriggerResult(props: {
  readonly environmentId: EnvironmentId;
  readonly result: PtsTestWatcherTriggerResult;
}) {
  const { outcome, threadId, triggerCount } = props.result;
  const gt = useGT();
  return (
    <>
      <span className="text-foreground tabular-nums">
        {outcome === "opened"
          ? gt`Opened new thread · 0 tok`
          : outcome === "deduplicated"
            ? gt`Deduplicated · reused thread (${{ count: triggerCount }}×) · 0 tok`
            : outcome === "no_signal"
              ? gt`No signal detected · 0 threads · 0 tok`
              : gt`Project is paused · 0 threads · 0 tok`}
      </span>
      {threadId === null ? null : (
        <OpenThreadButton environmentId={props.environmentId} threadId={threadId} />
      )}
    </>
  );
}

function RecentSignals(props: {
  readonly environmentId: EnvironmentId;
  readonly signals: readonly PtsWatcherSignal[];
  readonly projectTitle: (projectId: ProjectId) => string | null;
}) {
  const { environmentId, signals, projectTitle } = props;
  const gt = useGT();
  const [all, setAll] = useState(false);
  if (signals.length === 0) return null;
  const hidden = signals.length - SHOWN_ENTRIES;
  return (
    <div className="mt-3">
      <h4 className="text-xs font-medium text-muted-foreground">
        <T>Recent signals</T>
      </h4>
      <ul className="m-0 mt-1 list-none divide-y divide-border/60 p-0">
        {(all ? signals : signals.slice(0, SHOWN_ENTRIES)).map((signal) => {
          const project = projectTitle(signal.projectId);
          return (
            <li key={signal.id} className="flex min-w-0 items-center gap-2 py-1.5 text-xs">
              <div className="min-w-0 flex-1">
                <p className="truncate text-foreground" dir="auto">
                  {signal.summary || signal.fingerprint}
                </p>
                <p className="flex min-w-0 gap-1.5 text-muted-foreground tabular-nums">
                  {project === null ? null : (
                    <span className="min-w-0 truncate" dir="auto">
                      {project}
                    </span>
                  )}
                  <span className="shrink-0">
                    <RelativeTime timestamp={signal.lastSeenAt} />
                  </span>
                </p>
              </div>
              <span
                className="shrink-0 text-muted-foreground tabular-nums"
                aria-label={gt`Seen ${{ count: signal.triggerCount }} times`}
                role="img"
              >
                {signal.triggerCount}×
              </span>
              {signal.threadId === null ? null : (
                <OpenThreadButton environmentId={environmentId} threadId={signal.threadId} />
              )}
            </li>
          );
        })}
      </ul>
      {hidden > 0 && !all ? (
        <Button size="xs" variant="ghost-muted" onClick={() => setAll(true)}>
          {gt`Show ${{ count: hidden }} more`}
        </Button>
      ) : null}
    </div>
  );
}

function StallMonitor({ status }: { readonly status: PtsWatchersStatus["stallMonitor"] }) {
  const gt = useGT();
  return (
    <WatcherRow
      name={<span className="font-mono">stall-monitor</span>}
      badges={
        status.status === "running" ? (
          <Badge variant="success">
            <T context="a background check that is active">Running</T>
          </Badge>
        ) : (
          <Badge variant="secondary">
            <T context="a background check that has not run yet">Idle</T>
          </Badge>
        )
      }
      description={
        <T>
          Checks every 30 seconds and retires an agent that shows no sign of work for{" "}
          <Var>{status.retireAfterMinutes}</Var>m.{" "}
          <Link to="/settings/swarm" className={LINK}>
            Change in swarm settings
          </Link>
        </T>
      }
    >
      {status.lastTickAt === null ? null : (
        <Facts>
          <span>
            <T>
              Last check{" "}
              <Var>
                <RelativeTime timestamp={status.lastTickAt} />
              </Var>
            </T>
          </span>
          <span>{gt`Swarms checked: ${{ count: status.checkedSwarms }}`}</span>
          <span>{gt`Agents retired: ${{ count: status.retiredCount }}`}</span>
          <span>{gt`Paused projects skipped: ${{ count: status.pausedProjectsSkipped }}`}</span>
        </Facts>
      )}
    </WatcherRow>
  );
}

/** Belongs to the machine's own task scheduler, so it is only shown here. */
function BusGuard({ status }: { readonly status: PtsBusGuardStatus }) {
  const m = useMessages();
  return (
    <WatcherRow
      name={<span className="font-mono">{status.taskName}</span>}
      badges={
        <Badge variant={TASK_STATUS_BADGES[status.status]}>
          {m(TASK_STATUS_LABELS[status.status])}
        </Badge>
      }
      description={
        <T>
          Keeps agent-bus running from the machine's own task scheduler. T3 Code only reads its
          status.
        </T>
      }
    >
      <Facts>
        <span>
          <T>
            agent-bus daemon: <Var>{m(TASK_STATUS_LABELS[status.agentBusStatus])}</Var>
          </T>
        </span>
        <span className="min-w-0 wrap-anywhere" dir="auto">
          {status.detail}
        </span>
        <span>
          <T>
            Checked{" "}
            <Var>
              <RelativeTime timestamp={status.checkedAt} />
            </Var>
          </T>
        </span>
      </Facts>
    </WatcherRow>
  );
}

function InstalledBadge({ installed }: { readonly installed: boolean }) {
  return installed ? (
    <Badge variant="success">
      <T context="a workflow file that is present">Installed</T>
    </Badge>
  ) : (
    <Badge variant="secondary">
      <T context="a workflow file that is missing">Not installed</T>
    </Badge>
  );
}

function RenewalLoops(props: {
  readonly environmentId: EnvironmentId;
  readonly status: PtsWatchersStatus["renewalWorkflows"];
}) {
  const { environmentId, status } = props;
  const gt = useGT();
  const report = usePtsResult();
  const canInstall = useAtomValue(ptsInstallRenewalWorkflows.permissionAtom(environmentId));
  const install = useAtomCommand(ptsInstallRenewalWorkflows, { reportFailure: false });
  const [sending, setSending] = useState(false);
  const installed = status.weeklyInstalled && status.monthlyInstalled;
  const blockedReason = installed ? null : (status.installBlockedReason ?? null);
  const snapshots = status.recentSnapshots.slice(0, SHOWN_ENTRIES);
  const run = async () => {
    setSending(true);
    const result = await install({ environmentId, input: {} });
    setSending(false);
    if (!report(gt`Could not install the renewal workflows`, result)) return;
    toastManager.add(
      stackedThreadToast({ type: "success", title: gt`Renewal workflows installed` }),
    );
  };
  return (
    <WatcherRow
      name={<T context="workflows that review the setup every week and month">Renewal loops</T>}
      badges={null}
      actions={
        <>
          {installed ? null : (
            <Button
              size="xs"
              disabled={sending || !canInstall || blockedReason !== null}
              onClick={() => void run()}
            >
              <T>Install renewal workflows</T>
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            render={<Link to="/workflows" search={{ env: environmentId }} />}
          >
            <T>Open review inbox</T>
          </Button>
        </>
      }
      description={
        <T>
          Propose two options for the swarm settings each week and a project's instructions each
          month. Nothing changes until you pick one.
        </T>
      }
    >
      <ul className="m-0 mt-2 flex list-none flex-wrap gap-x-6 gap-y-1.5 p-0 text-xs">
        <li className="flex items-center gap-2">
          <span className="font-mono text-foreground">pts-weekly-renewal</span>
          <InstalledBadge installed={status.weeklyInstalled} />
        </li>
        <li className="flex items-center gap-2">
          <span className="font-mono text-foreground">pts-monthly-retro</span>
          <InstalledBadge installed={status.monthlyInstalled} />
        </li>
      </ul>
      {blockedReason === null ? null : (
        <p className="mt-2 text-xs wrap-anywhere text-warning-foreground" dir="auto">
          {blockedReason}
        </p>
      )}
      {status.workflowsEnabled ? null : (
        <p className="mt-2 text-xs text-warning-foreground">
          <T>
            Workflows are off, so these do not run. Turn them on in{" "}
            <Link to="/settings/labs" className={LINK}>
              Settings → Labs
            </Link>
            .
          </T>
        </p>
      )}
      {snapshots.length === 0 ? null : (
        <div className="mt-3">
          <h4 className="text-xs font-medium text-muted-foreground">
            <T>Recently applied</T>
          </h4>
          <ul className="m-0 mt-1 list-none divide-y divide-border/60 p-0">
            {snapshots.map((snapshot) => (
              <li key={snapshot.id} className="flex min-w-0 items-center gap-2 py-1.5 text-xs">
                <PtsRenewalCadenceBadge cadence={snapshot.cadence} />
                <span className="min-w-0 flex-1 truncate text-foreground" dir="auto">
                  {snapshot.summary}
                </span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  <RelativeTime timestamp={snapshot.appliedAt} />
                </span>
                <PtsRenewalUndo environmentId={environmentId} snapshot={snapshot} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </WatcherRow>
  );
}
