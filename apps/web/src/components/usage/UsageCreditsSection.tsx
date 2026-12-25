import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ApiProviderSettings } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const decode = Schema.decodeUnknownOption(ApiProviderSettings);

export function UsageCreditsSection({ environmentId }: { environmentId: EnvironmentId }) {
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.apiProviders === true,
  );
  const allowed = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const settings = useEnvironmentSettings(environmentId);
  const providers = Object.entries(settings.providerInstances).filter(
    ([, instance]) => instance.driver === "api",
  );
  if (!supported || !allowed || providers.length === 0) return null;
  return <UsageCredits environmentId={environmentId} providers={providers} />;
}

function UsageCredits({
  environmentId,
  providers,
}: {
  environmentId: EnvironmentId;
  providers: ReturnType<
    typeof Object.entries<import("@t3tools/contracts/providerInstance").ProviderInstanceConfig>
  >;
}) {
  const gt = useGT();
  const query = serverEnvironment.apiProviderBalances({ environmentId, input: {} });
  const balances = useAtomValue(query);
  const check = useAtomCommand(serverEnvironment.checkApiProviderBalance);
  return (
    <div className="flex flex-wrap gap-2">
      {providers.map(([id, instance]) => {
        const config = decode(instance.config ?? {});
        if (Option.isNone(config)) return null;
        const balance = AsyncResult.isSuccess(balances)
          ? balances.value.balances.find((item) => item.instanceId === id)
          : undefined;
        const status = balance?.status ?? "unchecked";
        const label =
          status === "available"
            ? gt`Available`
            : status === "depleted"
              ? gt`Depleted`
              : status === "rate_limited"
                ? gt`Rate limited`
                : status === "invalid_key"
                  ? gt`Invalid key`
                  : gt`Unchecked`;
        const name = instance.displayName ?? config.value.preset;
        return (
          <div key={id} className="flex items-center gap-2 rounded-md border px-2 py-1 text-xs">
            <ProviderInstanceIcon
              driverKind={instance.driver}
              displayName={name}
              iconDataUrl={config.value.iconDataUrl}
              iconClassName="size-4"
            />
            <span>{name}</span>
            <Badge variant="outline" size="sm">
              API
            </Badge>
            <span
              className={
                status === "available"
                  ? "text-success-foreground"
                  : status === "depleted" || status === "invalid_key"
                    ? "text-destructive"
                    : status === "rate_limited"
                      ? "text-warning-foreground"
                      : "text-muted-foreground"
              }
            >
              ● {label}
            </span>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Check ${{ name }} balance`}
              onClick={() =>
                void check({
                  environmentId,
                  input: { instanceId: ProviderInstanceId.make(id), forceRefresh: true },
                }).then((result) => {
                  if (result._tag === "Success") {
                    serverEnvironment.refreshApiProviderBalances(appAtomRegistry, environmentId);
                  }
                })
              }
            >
              <RefreshCwIcon />
            </Button>
            {status === "depleted" && balance?.billingUrl ? (
              <a className="underline" href={balance.billingUrl} target="_blank" rel="noreferrer">
                <T>Add credit</T> ↗
              </a>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
