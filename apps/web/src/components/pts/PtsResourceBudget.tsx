import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PtsAgentBusAddress,
  type PtsGpuProcess,
  type PtsResourceBudgetSettings,
  type PtsResourceSnapshot,
} from "@t3tools/contracts/pts";
import { formatPercent } from "@t3tools/shared/usageFormat";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useLocale } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { ptsPatchSettings } from "../../state/pts";
import { useAtomCommand } from "../../state/use-atom-command";
import { commitNumberFieldOnEnter } from "../settings/commitNumberFieldOnEnter";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { PtsChoiceSelect } from "./PtsSettingControls";
import { type MetricTone, metricTone, previewBudget } from "./resourceBudget";
import { usePendingPatches } from "./usePendingPatches";
import { usePtsResult } from "./usePtsActions";

type BudgetPatch = Partial<PtsResourceBudgetSettings>;

const SHOWN_PROCESSES = 5;
const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };
const isBusAddress = Schema.is(PtsAgentBusAddress);
const formatMb = (mb: number) => formatBytes(mb * 1024 * 1024);
const mergeBudget = (settings: PtsResourceBudgetSettings, patch: BudgetPatch) => ({
  ...settings,
  ...patch,
});

/** The machine's load against its session budget, and the limits that make up that budget. */
export function PtsResourceBudget(props: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: PtsResourceSnapshot;
}) {
  const { environmentId, snapshot } = props;
  const gt = useGT();
  const report = usePtsResult();
  const canEdit = useAtomValue(ptsPatchSettings.permissionAtom(environmentId));
  const patchSettings = useAtomCommand(ptsPatchSettings, { reportFailure: false });
  const { value: saved, patch } = usePendingPatches(
    snapshot.budget.settings,
    mergeBudget,
    async (resources: BudgetPatch) =>
      report(
        gt`Could not save the resource budget`,
        await patchSettings({ environmentId, input: { resources } }),
      ),
  );
  // Limits a slider is still being dragged over; they show their effect but are not saved yet.
  const [dragged, setDragged] = useState<BudgetPatch>({});
  const settings = mergeBudget(saved, dragged);
  const preview = (change: BudgetPatch) => setDragged((current) => ({ ...current, ...change }));
  const commit = (change: BudgetPatch) => {
    setDragged({});
    const changed = Object.entries(change).some(
      ([key, value]) => saved[key as keyof PtsResourceBudgetSettings] !== value,
    );
    if (changed) void patch(change);
  };
  return (
    <>
      <SettingsSection title={<T>Machine load</T>} variant="plain">
        <BudgetWarning snapshot={snapshot} settings={settings} />
        <MachineLoad snapshot={snapshot} settings={settings} />
      </SettingsSection>
      <BudgetSettings
        settings={settings}
        managed={
          canEdit
            ? undefined
            : gt`This connection lacks permission to change settings on the selected environment.`
        }
        onPreview={preview}
        onCommit={commit}
      />
    </>
  );
}

function BudgetWarning(props: {
  readonly snapshot: PtsResourceSnapshot;
  readonly settings: PtsResourceBudgetSettings;
}) {
  const { snapshot, settings } = props;
  const gt = useGT();
  const locale = useLocale();
  const percent = (value: number) => formatPercent(value / 100, 1, locale);
  const budget = previewBudget(snapshot, settings);
  if (!budget.ramOver && !budget.vramOver && !budget.cpuOver) return null;
  return (
    // Its figures move with every sample, so it is not announced as an alert each time.
    <Alert variant={budget.blocksNewSession ? "error" : "warning"} role="note">
      <TriangleAlertIcon />
      <AlertTitle>
        {budget.blocksNewSession ? (
          <T>New sessions are blocked until memory frees up</T>
        ) : (
          <T>Over the session budget</T>
        )}
      </AlertTitle>
      <AlertDescription>
        <ul className="m-0 list-none p-0">
          {budget.ramOver ? (
            <li>
              {gt`One more session would bring RAM to ${{ projected: percent(budget.projectedRamPercent) }}, over the ${{ limit: settings.maxRamPercent }}% limit. The machine may run out of memory.`}
            </li>
          ) : null}
          {budget.vramOver ? (
            <li>
              {gt`GPU memory is at ${{ used: percent(snapshot.gpu.vramPercent ?? 0) }}, over the ${{ limit: settings.maxVramPercent }}% limit.`}
            </li>
          ) : null}
          {budget.cpuOver ? (
            <li>
              {gt`CPU is at ${{ used: percent(snapshot.host.cpuPercent ?? 0) }}, over the ${{ limit: settings.maxCpuPercent }}% limit.`}
            </li>
          ) : null}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function MachineLoad(props: {
  readonly snapshot: PtsResourceSnapshot;
  readonly settings: PtsResourceBudgetSettings;
}) {
  const { settings } = props;
  const { host, gpu } = props.snapshot;
  const gt = useGT();
  const locale = useLocale();
  const percent = (value: number) => formatPercent(value / 100, 1, locale);
  const { projectedRamPercent, projectedVramPercent } = previewBudget(props.snapshot, settings);
  return (
    <div className="border-t border-border/60">
      <MetricRow
        name={gt`RAM`}
        percent={host.ramPercent}
        projected={projectedRamPercent}
        limit={settings.maxRamPercent}
        value={gt`${{ used: formatMb(host.ramUsedMb) }} of ${{ total: formatMb(host.ramTotalMb) }} · ${{ percent: percent(host.ramPercent) }}`}
        detail={gt`With one more session: ${{ percent: percent(projectedRamPercent) }}`}
      />
      {gpu.available ? (
        <>
          {gpu.gpus.map((device) => {
            const used = (100 * device.vramUsedMb) / Math.max(1, device.vramTotalMb);
            return (
              <MetricRow
                key={device.index}
                name={device.name}
                percent={used}
                limit={settings.maxVramPercent}
                value={gt`${{ used: formatMb(device.vramUsedMb) }} of ${{ total: formatMb(device.vramTotalMb) }} · ${{ percent: percent(used) }}`}
                detail={[
                  device.utilizationPercent === null
                    ? null
                    : gt`${{ percent: formatPercent(device.utilizationPercent / 100, 0, locale) }} busy`,
                  device.temperatureC === null ? null : `${device.temperatureC} °C`,
                ]
                  .filter((part) => part !== null)
                  .join(" · ")}
              />
            );
          })}
          <GpuProcesses
            processes={gpu.processes}
            projected={
              projectedVramPercent === null
                ? null
                : gt`GPU memory with one more local model: ${{ percent: percent(projectedVramPercent) }}`
            }
          />
        </>
      ) : (
        <div className="border-b border-border/60 px-3 py-3 sm:px-4">
          <h3 className="text-sm font-medium text-foreground">
            <T>GPU</T>
          </h3>
          <p className="mt-1 text-xs text-muted-foreground" dir="auto">
            {gpu.reason ?? <T>No GPU to report on.</T>}
          </p>
        </div>
      )}
      <MetricRow
        name={gt`CPU`}
        percent={host.cpuPercent}
        limit={settings.maxCpuPercent}
        value={
          host.cpuPercent === null
            ? gt({ context: "no CPU reading yet" })`Not measured`
            : percent(host.cpuPercent)
        }
        detail={gt`${plural({ count: host.cpuCount }, { one: part`${{ count: host.cpuCount }} core`, other: part`${{ count: host.cpuCount }} cores` })}`}
      />
    </div>
  );
}

const TONE_FILLS: Record<MetricTone, string> = {
  ok: "bg-primary",
  warn: "bg-warning",
  exceeded: "bg-destructive",
};
const TONE_TEXT: Record<MetricTone, string> = {
  ok: "text-foreground",
  warn: "text-warning-foreground",
  exceeded: "text-destructive-foreground",
};
const barShare = (percent: number) => `${Math.min(100, Math.max(0, percent))}%`;

function MetricRow(props: {
  readonly name: string;
  readonly percent: number | null;
  /** Where the bar would reach after the next launch, drawn as a lighter stretch. */
  readonly projected?: number;
  readonly limit: number;
  readonly value: string;
  readonly detail: string;
}) {
  const { name, percent, projected, limit } = props;
  const gt = useGT();
  const tone = percent === null ? "ok" : metricTone(percent, limit);
  return (
    <div className="border-b border-border/60 px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
        <h3 className="min-w-0 truncate text-sm font-medium text-foreground">{name}</h3>
        <span className={cn("text-sm tabular-nums", TONE_TEXT[tone])}>{props.value}</span>
      </div>
      {percent === null ? null : (
        <div
          role="meter"
          aria-label={name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(Math.min(100, Math.max(0, percent)))}
          aria-valuetext={props.value}
          className="relative mt-2 h-1.5 overflow-hidden rounded-full bg-muted-foreground/20"
        >
          {projected === undefined ? null : (
            <div
              className={cn("absolute inset-y-0 left-0 opacity-32", TONE_FILLS[tone])}
              style={{ width: barShare(projected) }}
            />
          )}
          <div
            className={cn("absolute inset-y-0 left-0 rounded-full", TONE_FILLS[tone])}
            style={{ width: barShare(percent) }}
          />
          <div
            className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground"
            style={{ left: barShare(limit) }}
          />
        </div>
      )}
      <div className="mt-1.5 flex flex-wrap justify-between gap-x-4 text-xs text-muted-foreground tabular-nums">
        <span>{props.detail}</span>
        <span>{gt`Limit ${{ limit }}%`}</span>
      </div>
    </div>
  );
}

function GpuProcesses(props: {
  readonly processes: readonly PtsGpuProcess[];
  readonly projected: string | null;
}) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  const heaviest = props.processes.toSorted(
    (left, right) => (right.vramUsedMb ?? -1) - (left.vramUsedMb ?? -1),
  );
  const count = heaviest.length;
  return (
    <div className="border-b border-border/60 px-3 py-3 text-xs text-muted-foreground sm:px-4">
      {props.projected === null ? null : <p className="tabular-nums">{props.projected}</p>}
      {count === 0 ? (
        <p>
          <T>No compute processes on the GPU.</T>
        </p>
      ) : (
        <>
          <h4 className="mt-1 font-medium">
            <T>Processes on the GPU</T>
          </h4>
          <ul className="m-0 list-none p-0">
            {(showAll ? heaviest : heaviest.slice(0, SHOWN_PROCESSES)).map((process) => (
              <li key={process.pid} className="flex items-baseline gap-2 py-0.5 tabular-nums">
                <span className="min-w-0 truncate font-mono text-foreground">
                  {process.name.split(/[\\/]/).at(-1)}
                </span>
                <span className="shrink-0">{process.pid}</span>
                <span className="ms-auto shrink-0">
                  {process.vramUsedMb === null
                    ? gt({ context: "GPU memory of a process" })`Unknown`
                    : formatMb(process.vramUsedMb)}
                </span>
              </li>
            ))}
          </ul>
          {count > SHOWN_PROCESSES ? (
            <Button
              variant="ghost-muted"
              size="xs"
              aria-expanded={showAll}
              onClick={() => setShowAll(!showAll)}
            >
              {showAll ? <T>Show fewer</T> : gt`Show all ${{ count }}`}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

function BudgetSettings(props: {
  readonly settings: PtsResourceBudgetSettings;
  readonly managed: string | undefined;
  readonly onPreview: (change: BudgetPatch) => void;
  readonly onCommit: (change: BudgetPatch) => void;
}) {
  const { settings, managed, onPreview, onCommit } = props;
  const gt = useGT();
  const [rejectedAddress, setRejectedAddress] = useState<string | null>(null);
  const mode = gt`When over budget`;
  const address = gt`agent-bus address`;
  return (
    <SettingsSection
      title={<T>Session budget</T>}
      description={
        <T>
          These limits are checked, not enforced by the operating system. Only projected RAM can
          hold back a new session, before it starts. GPU memory and CPU over their limits are
          reported, and running sessions are never stopped.
        </T>
      }
    >
      <SettingsRow
        title={mode}
        managed={managed}
        description={gt`Observe only records a warning. Block new sessions stops one before it starts.`}
        control={
          <PtsChoiceSelect
            label={mode}
            value={settings.enforcementMode}
            choices={[
              { value: "observe", label: gt`Observe only` },
              { value: "block", label: gt`Block new sessions` },
            ]}
            onChange={(enforcementMode) => onCommit({ enforcementMode })}
          />
        }
      />
      <PercentRow
        title={gt`RAM limit`}
        managed={managed}
        value={settings.maxRamPercent}
        min={20}
        max={95}
        onPreview={(maxRamPercent) => onPreview({ maxRamPercent })}
        onCommit={(maxRamPercent) => onCommit({ maxRamPercent })}
      />
      <PercentRow
        title={gt`GPU memory limit`}
        managed={managed}
        value={settings.maxVramPercent}
        min={20}
        max={95}
        onPreview={(maxVramPercent) => onPreview({ maxVramPercent })}
        onCommit={(maxVramPercent) => onCommit({ maxVramPercent })}
      />
      <PercentRow
        title={gt`CPU limit`}
        managed={managed}
        value={settings.maxCpuPercent}
        min={20}
        max={100}
        onPreview={(maxCpuPercent) => onPreview({ maxCpuPercent })}
        onCommit={(maxCpuPercent) => onCommit({ maxCpuPercent })}
      />
      <MegabytesRow
        title={gt`RAM for one session`}
        description={gt`How much a new session is expected to use.`}
        managed={managed}
        value={settings.estimatedSessionRamMb}
        min={128}
        max={16384}
        onCommit={(estimatedSessionRamMb) => onCommit({ estimatedSessionRamMb })}
      />
      <MegabytesRow
        title={gt`GPU memory for one local model`}
        description={gt`Used for the estimate above. It does not hold back a launch.`}
        managed={managed}
        value={settings.estimatedLocalModelVramMb}
        min={512}
        max={49152}
        onCommit={(estimatedLocalModelVramMb) => onCommit({ estimatedLocalModelVramMb })}
      />
      <SettingsRow
        title={address}
        managed={managed}
        description={gt`The name T3 Code takes locks under. Locks it already holds stay with the old address.`}
        status={
          rejectedAddress === null ? undefined : (
            <span role="alert">
              {gt`${{ address: rejectedAddress }} was not saved. Use a form like codex:my-app.`}
            </span>
          )
        }
        control={
          <DraftInput
            size="sm"
            font="mono"
            aria-label={address}
            value={settings.agentBusAddress}
            onCommit={(next) => {
              const agentBusAddress = next.trim();
              const valid = isBusAddress(agentBusAddress);
              setRejectedAddress(valid ? null : agentBusAddress);
              if (valid) onCommit({ agentBusAddress });
            }}
          />
        }
      />
    </SettingsSection>
  );
}

function PercentRow(props: {
  readonly title: string;
  readonly managed: string | undefined;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onPreview: (value: number) => void;
  readonly onCommit: (value: number) => void;
}): ReactNode {
  const { title, value, min, max, onCommit } = props;
  const ratio = (value - min) / (max - min);
  return (
    <SettingsRow
      title={title}
      managed={props.managed}
      control={
        <div className="flex w-full items-center gap-3 sm:w-64">
          <input
            type="range"
            aria-label={title}
            aria-valuetext={`${value}%`}
            className="settings-slider min-w-0 flex-1"
            style={
              {
                "--settings-slider-progress": `${ratio * 100}%`,
                "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
              } as CSSProperties
            }
            min={min}
            max={max}
            step={1}
            value={value}
            onChange={(event) => props.onPreview(Number(event.currentTarget.value))}
            onPointerUp={(event) => onCommit(Number(event.currentTarget.value))}
            onKeyUp={(event) => onCommit(Number(event.currentTarget.value))}
            onBlur={(event) => onCommit(Number(event.currentTarget.value))}
          />
          <output className="w-10 text-right text-sm text-foreground tabular-nums">{value}%</output>
        </div>
      }
    />
  );
}

function MegabytesRow(props: {
  readonly title: string;
  readonly description: string;
  readonly managed: string | undefined;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onCommit: (value: number) => void;
}): ReactNode {
  const { title, min, max } = props;
  return (
    <SettingsRow
      title={title}
      description={props.description}
      managed={props.managed}
      control={
        <>
          <NumberField
            value={props.value}
            min={min}
            max={max}
            step={128}
            size="sm"
            className="w-24"
            format={NO_GROUPING}
            onValueCommitted={(value) => {
              if (value !== null) {
                props.onCommit(Math.min(max, Math.max(min, Math.round(value))));
              }
            }}
          >
            <NumberFieldGroup>
              <NumberFieldInput aria-label={title} onKeyDown={commitNumberFieldOnEnter} />
            </NumberFieldGroup>
          </NumberField>
          <span className="text-xs text-muted-foreground">MB</span>
        </>
      }
    />
  );
}
