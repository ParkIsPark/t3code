import { useAtomValue } from "@effect/atom-react";
import type { ApiProviderBalanceResult } from "@t3tools/contracts/apiProvider";
import { AuthDiagnosticsReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { ApiProviderSettings } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT, useLocale } from "gt-react";
import { ServerIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentSettings, usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const decode = Schema.decodeUnknownOption(ApiProviderSettings);
const PRESET_LABELS = { openai: "OpenAI", anthropic: "Anthropic", gemini: "Gemini" } as const;
const STATUS_CLASSES = {
  available: { dot: "bg-success", text: "text-success-foreground" },
  depleted: { dot: "bg-destructive", text: "text-destructive" },
  rate_limited: { dot: "bg-warning", text: "text-warning-foreground" },
  invalid_key: { dot: "bg-destructive", text: "text-destructive" },
  unchecked: { dot: "bg-muted-foreground/60", text: "text-muted-foreground" },
} satisfies Record<ApiProviderBalanceResult["status"], { dot: string; text: string }>;

interface ApiProvider {
  readonly id: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly config: ApiProviderSettings;
}

export function UsageCreditsSection({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel?: string | undefined;
}) {
  const gt = useGT();
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.apiProviders === true,
  );
  const canRead = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const settings = useEnvironmentSettings(environmentId);
  if (!supported || !canRead) return null;
  const providers = Object.entries(settings.providerInstances).flatMap(([id, instance]) => {
    if (instance.driver !== "api") return [];
    const config = decode(instance.config ?? {});
    return Option.isSome(config)
      ? [{ id: ProviderInstanceId.make(id), instance, config: config.value }]
      : [];
  });
  if (providers.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" data-usage-api-providers="true">
      <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
        <span className="inline-flex size-5 shrink-0 items-center justify-center">
          <ServerIcon className="size-4 text-foreground/80" aria-hidden="true" />
        </span>
        {gt`API providers`}
        {environmentLabel ? (
          <span className="text-xs font-normal text-muted-foreground">
            · <bdi>{environmentLabel}</bdi>
          </span>
        ) : null}
      </h2>
      <div className="divide-y divide-border/60 rounded-lg border border-border/60">
        {providers.map((provider) => (
          <ApiProviderRow
            key={`${provider.id}:${provider.config.preset}:${provider.config.baseUrl}`}
            environmentId={environmentId}
            provider={provider}
          />
        ))}
      </div>
    </section>
  );
}

function ApiProviderRow({
  environmentId,
  provider: { id, instance, config },
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ApiProvider;
}) {
  const gt = useGT();
  const locale = useLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const canCheck = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const balances = useAtomValue(
    serverEnvironment.apiProviderBalances({ environmentId, input: {} }),
  );
  const check = useAtomCommand(serverEnvironment.checkApiProviderBalance);
  const [checking, setChecking] = useState(false);
  const [checkedBalance, setCheckedBalance] = useState<ApiProviderBalanceResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const queryBalance = AsyncResult.isSuccess(balances)
    ? balances.value.balances.find((item) => item.instanceId === id)
    : undefined;
  const balance =
    checkedBalance && (!queryBalance || checkedBalance.checkedAt >= queryBalance.checkedAt)
      ? checkedBalance
      : queryBalance;
  const status = balance?.status ?? "unchecked";
  const label = {
    available: gt`Available`,
    depleted: gt`Depleted`,
    rate_limited: gt`Rate limited`,
    invalid_key: gt`Invalid key`,
    unchecked: gt`Unchecked`,
  }[status];

  const presetLabel = PRESET_LABELS[config.preset];
  const name = instance.displayName ?? presetLabel;
  const checkedTime =
    balance && status !== "unchecked"
      ? formatDateTimeTimestamp(balance.checkedAt, timestampFormat)
      : "";
  const metadata = [
    name === presetLabel ? null : presetLabel,
    balance?.numericBalance
      ? `${balance.numericBalance.value.toLocaleString(locale)} ${balance.numericBalance.unit}`
      : null,
    checkedTime ? gt`Checked ${{ time: checkedTime }}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const problem =
    status === "depleted" || status === "invalid_key" || status === "rate_limited"
      ? balance?.detail
      : undefined;

  const checkBalance = () => {
    setChecking(true);
    setError(null);
    void check({ environmentId, input: { instanceId: id, forceRefresh: true } })
      .then((outcome) => {
        if (outcome._tag === "Success") {
          setCheckedBalance(outcome.value);
          serverEnvironment.refreshApiProviderBalances(appAtomRegistry, environmentId);
        } else {
          setError(gt`Balance check failed.`);
        }
      })
      .finally(() => setChecking(false));
  };

  return (
    <div
      className="flex flex-col gap-x-6 gap-y-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
      data-usage-api-provider={id}
    >
      <div className="flex min-w-0 items-center gap-3">
        <ProviderInstanceIcon
          driverKind={instance.driver}
          displayName={name}
          iconDataUrl={config.iconDataUrl}
          className="size-5 shrink-0"
          iconClassName="size-4"
        />
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <span dir="auto" className="truncate text-sm font-medium text-foreground">
              {name}
            </span>
            <Badge variant="outline" size="sm">
              API
            </Badge>
          </div>
          {metadata || problem ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              {metadata ? <span className="tabular-nums">{metadata}</span> : null}
              {problem ? (
                <span dir="auto" className="w-full truncate">
                  {problem}
                </span>
              ) : null}
            </div>
          ) : null}
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-4 ps-8 sm:ps-0">
        <SharedTooltipTrigger
          render={
            <span
              className={cn(
                "inline-flex items-center gap-1.5 text-xs whitespace-nowrap",
                STATUS_CLASSES[status].text,
              )}
            />
          }
          label={[balance?.detail, balance?.tierHint].filter(Boolean).join(" · ") || label}
        >
          <span
            className={cn("size-1.5 shrink-0 rounded-full", STATUS_CLASSES[status].dot)}
            aria-hidden="true"
          />
          {label}
        </SharedTooltipTrigger>
        <Button
          size="xs"
          variant="outline"
          disabled={!canCheck || checking}
          aria-label={gt`Check ${{ name }} balance`}
          onClick={checkBalance}
        >
          <RefreshIcon size="xs" refreshing={checking} />
          {checking ? gt`Checking...` : gt`Check balance`}
        </Button>
      </div>
    </div>
  );
}
