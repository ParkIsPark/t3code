import {
  readInstanceCustomModels,
  withCustomModels,
} from "@t3tools/client-runtime/custom-model-editor";
import { providerModelsForDisplay } from "@t3tools/client-runtime/provider-models";
import { useAtomValue } from "@effect/atom-react";
import type { ApiProviderBalanceResult } from "@t3tools/contracts/apiProvider";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { ApiProviderSettings } from "@t3tools/contracts/settings";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { ProviderModelsSection } from "./ProviderModelsSection";

const decode = Schema.decodeUnknownOption(ApiProviderSettings);
type Saved = {
  id: ProviderInstanceId;
  instance: ProviderInstanceConfig;
  config: ApiProviderSettings;
};
const labels = { openai: "OpenAI", anthropic: "Anthropic", gemini: "Gemini" } as const;

export function ApiProvidersSettings({
  environmentId,
  readOnly,
}: {
  environmentId: EnvironmentId;
  readOnly: boolean;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.apiProviders === true,
  );
  const [editing, setEditing] = useState<Saved | "new" | null>(null);
  const [removing, setRemoving] = useState<Saved | null>(null);
  const inFlightSavesRef = useRef<Map<ProviderInstanceId, Promise<unknown>>>(new Map());
  const removedIdsRef = useRef<Set<ProviderInstanceId>>(new Set());
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  if (!supported) return null;
  const providers = Object.entries(settings.providerInstances).flatMap(([id, instance]) => {
    if (instance.driver !== "api") return [];
    const config = decode(instance.config ?? {});
    return Option.isSome(config)
      ? [{ id: ProviderInstanceId.make(id), instance, config: config.value }]
      : [];
  });
  return (
    <>
      <SettingsSection
        title={gt`API providers`}
        headerAction={
          !readOnly ? (
            <Button size="xs" variant="outline" onClick={() => setEditing("new")}>
              <T>Add API provider</T>
            </Button>
          ) : null
        }
      >
        {providers.length === 0 ? (
          <SettingsRow title={gt`No API providers yet`} />
        ) : (
          providers.map((provider) => (
            <ApiProviderRow
              key={`${provider.id}:${provider.config.preset}:${provider.config.baseUrl}:${provider.config.modelsEndpointOverride}`}
              environmentId={environmentId}
              provider={provider}
              readOnly={readOnly}
              onEdit={(instance) => {
                if (removedIdsRef.current.has(provider.id)) return;
                const config = decode(instance.config ?? {});
                if (Option.isSome(config))
                  setEditing({ ...provider, instance, config: config.value });
              }}
              onSave={(instance) => {
                if (removedIdsRef.current.has(provider.id)) return Promise.resolve(false);
                const savePromise = persist({
                  operation: "upsert",
                  instanceId: provider.id,
                  instance,
                }).then((result) => {
                  if (result._tag === "Failure") {
                    toastManager.add({ type: "error", title: gt`Could not save provider.` });
                    return false;
                  }
                  return true;
                });
                inFlightSavesRef.current.set(provider.id, savePromise);
                return savePromise;
              }}
              onDelete={() => setRemoving(provider)}
            />
          ))
        )}
      </SettingsSection>
      {editing !== null ? (
        <ApiProviderDialog
          key={editing === "new" ? "new" : editing.id}
          environmentId={environmentId}
          editing={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Delete API provider?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>This removes the provider and its stored configuration.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                const target = removing;
                if (target) {
                  removedIdsRef.current.add(target.id);
                  const pendingSave = inFlightSavesRef.current.get(target.id);
                  void (pendingSave ?? Promise.resolve())
                    .catch(() => undefined)
                    .then(() => persist({ operation: "remove", instanceId: target.id }))
                    .then((result) => {
                      inFlightSavesRef.current.delete(target.id);
                      if (result._tag === "Failure") {
                        removedIdsRef.current.delete(target.id);
                        toastManager.add({ type: "error", title: gt`Could not delete provider.` });
                      }
                    });
                }
                setRemoving(null);
              }}
            >
              <T>Delete</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function ApiProviderRow({
  environmentId,
  provider,
  readOnly,
  onEdit,
  onSave,
  onDelete,
}: {
  environmentId: EnvironmentId;
  provider: Saved;
  readOnly: boolean;
  onEdit: (instance: ProviderInstanceConfig) => void;
  onSave: (instance: ProviderInstanceConfig) => Promise<boolean>;
  onDelete: () => void;
}) {
  const gt = useGT();
  const query = serverEnvironment.apiProviderBalances({ environmentId, input: {} });
  const result = useAtomValue(query);
  const check = useAtomCommand(serverEnvironment.checkApiProviderBalance);
  const fetchModels = useAtomCommand(serverEnvironment.refreshApiProviderModels);
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const liveProvider = providers.find((item) => item.instanceId === provider.id);
  const customModels = readInstanceCustomModels(provider.instance);
  const modelsForDisplay = providerModelsForDisplay(liveProvider?.models, customModels);
  const hiddenModels = settings.providerModelPreferences[provider.id]?.hiddenModels ?? [];
  const modelOrder = settings.providerModelPreferences[provider.id]?.modelOrder ?? [];
  const favoriteModels = settings.favorites
    .filter((favorite) => favorite.provider === provider.id)
    .map((favorite) => favorite.model);
  const updatePreferences = useUpdateEnvironmentModelPreferences(environmentId);
  const toggleFavorite = useToggleEnvironmentModelFavorite(environmentId);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [pendingFetchSlugs, setPendingFetchSlugs] = useState<ReadonlyArray<string> | null>(null);
  const [savingCount, setSavingCount] = useState(0);
  const [checkedBalance, setCheckedBalance] = useState<ApiProviderBalanceResult | null>(null);
  const queryBalance = AsyncResult.isSuccess(result)
    ? result.value.balances.find((value) => value.instanceId === provider.id)
    : undefined;
  const balance =
    checkedBalance && (!queryBalance || checkedBalance.checkedAt >= queryBalance.checkedAt)
      ? checkedBalance
      : queryBalance;
  const status = balance?.status ?? "unchecked";
  const statusLabel =
    status === "available"
      ? gt`Available`
      : status === "depleted"
        ? gt`Depleted`
        : status === "rate_limited"
          ? gt`Rate limited`
          : status === "invalid_key"
            ? gt`Invalid key`
            : gt`Unchecked`;
  const name = provider.instance.displayName ?? labels[provider.config.preset];
  const latestInstanceRef = useRef(provider.instance);
  const streamedInstanceRef = useRef(provider.instance);
  const pendingRef = useRef(0);
  const queueRef = useRef(Promise.resolve());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconcile streamed settings after pending saves
  useEffect(() => {
    streamedInstanceRef.current = provider.instance;
    if (pendingRef.current === 0) latestInstanceRef.current = provider.instance;
  }, [provider.instance]);
  const fetchSettled =
    pendingFetchSlugs !== null &&
    provider.config.modelsFetched &&
    pendingFetchSlugs.every((slug) => customModels.some((entry) => entry.slug === slug));
  const fetchBusy = fetching || (pendingFetchSlugs !== null && !fetchSettled);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bound wait for streamed settings sync after model fetch
  useEffect(() => {
    if (pendingFetchSlugs === null) return;
    const timer = window.setTimeout(() => setPendingFetchSlugs(null), fetchSettled ? 0 : 1500);
    return () => window.clearTimeout(timer);
  }, [fetchSettled, pendingFetchSlugs]);
  const enqueue = (
    update: (instance: ProviderInstanceConfig) => ProviderInstanceConfig,
  ): Promise<boolean> => {
    if (pendingFetchSlugs !== null && fetchSettled) setPendingFetchSlugs(null);
    if (pendingRef.current === 0) latestInstanceRef.current = streamedInstanceRef.current;
    pendingRef.current++;
    setSavingCount((count) => count + 1);
    const save = queueRef.current
      .catch(() => undefined)
      .then(async () => {
        const next = update(latestInstanceRef.current);
        const saved = await onSave(next);
        if (saved) latestInstanceRef.current = next;
        return saved;
      })
      .finally(() => {
        pendingRef.current--;
        setSavingCount((count) => count - 1);
      });
    queueRef.current = save.then(
      () => undefined,
      () => undefined,
    );
    return save;
  };
  return (
    <SettingsRow
      title={
        <span className="inline-flex items-center gap-2">
          <ProviderInstanceIcon
            driverKind={provider.instance.driver}
            displayName={name}
            iconDataUrl={provider.config.iconDataUrl}
          />
          {name}
          <Badge variant="outline" size="sm">
            API
          </Badge>
          <Badge variant="outline" size="sm">
            <SharedTooltipTrigger
              render={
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
                />
              }
              label={
                [balance?.detail, balance?.tierHint].filter(Boolean).join(" · ") || statusLabel
              }
            >
              {statusLabel}
            </SharedTooltipTrigger>
          </Badge>
        </span>
      }
      status={
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={readOnly || checking}
              onClick={() => {
                setChecking(true);
                setError(null);
                void check({
                  environmentId,
                  input: { instanceId: provider.id, forceRefresh: true },
                })
                  .then((outcome) => {
                    if (outcome._tag === "Success") {
                      setCheckedBalance(outcome.value);
                      serverEnvironment.refreshApiProviderBalances(appAtomRegistry, environmentId);
                    } else {
                      setError(gt`Balance check failed.`);
                    }
                  })
                  .finally(() => setChecking(false));
              }}
            >
              {checking ? gt`Checking...` : gt`Check balance`}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={readOnly || fetchBusy || savingCount > 0}
              onClick={() => {
                setFetching(true);
                setError(null);
                const fetch = queueRef.current.then(() =>
                  fetchModels({ environmentId, input: { instanceId: provider.id } }),
                );
                queueRef.current = fetch.then(
                  () => undefined,
                  () => undefined,
                );
                void fetch
                  .then((outcome) => {
                    if (outcome._tag === "Success") {
                      setPendingFetchSlugs(outcome.value.models.map((model) => model.slug));
                      setModelsOpen(true);
                    } else {
                      setError(gt`Could not fetch models.`);
                    }
                  })
                  .finally(() => setFetching(false));
              }}
            >
              {fetching ? gt`Fetching...` : gt`Fetch models`}
            </Button>
            {balance?.status === "depleted" && balance.billingUrl ? (
              <a href={balance.billingUrl} target="_blank" rel="noreferrer" className="underline">
                <T>Add credit</T> ↗
              </a>
            ) : null}
            {!readOnly ? (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={fetchBusy}
                  onClick={() => {
                    void queueRef.current.then(() => onEdit(latestInstanceRef.current));
                  }}
                >
                  <T>Edit</T>
                </Button>
                <Button size="xs" variant="outline" onClick={onDelete}>
                  <T>Delete</T>
                </Button>
              </>
            ) : null}
          </div>
          {error ? (
            <span role="alert" className="text-destructive">
              {error}
            </span>
          ) : null}
          <details
            className="rounded-md border p-2.5"
            open={modelsOpen}
            onToggle={(event) => setModelsOpen(event.currentTarget.open)}
          >
            <summary className="cursor-pointer text-xs font-medium">
              {gt`${{ count: modelsForDisplay.length }} models`}
            </summary>
            <div className="mt-2">
              <ProviderModelsSection
                instanceId={provider.id}
                driverKind={provider.instance.driver}
                apiPreset={provider.config.preset}
                models={modelsForDisplay}
                customModels={customModels}
                canManageCustomModels={!readOnly && !fetchBusy}
                canWritePreferences={!readOnly}
                hiddenModels={hiddenModels}
                favoriteModels={favoriteModels}
                modelOrder={modelOrder}
                onChange={(next) => enqueue((instance) => withCustomModels(instance, next))}
                onHiddenModelsChange={(next, affectedModels) => {
                  const hidden = new Set(next);
                  void updatePreferences({
                    setModelsHidden: affectedModels.map((model) => ({
                      provider: provider.id,
                      model,
                      hidden: hidden.has(model),
                    })),
                  });
                }}
                onFavoriteModelsChange={(next) => {
                  const selected = new Set(next);
                  void updatePreferences({
                    setModelFavorites: favoriteModels
                      .filter((model) => !selected.has(model))
                      .map((model) => ({ provider: provider.id, model, favorite: false })),
                  });
                }}
                onToggleFavorite={(model) => {
                  void toggleFavorite(provider.id, model);
                }}
                onModelOrderChange={(next) => {
                  void updatePreferences({
                    setProviderModelOrder: { provider: provider.id, modelOrder: next },
                  });
                }}
              />
            </div>
          </details>
        </div>
      }
      control={
        !readOnly ? (
          <Switch
            checked={provider.instance.enabled !== false}
            disabled={fetchBusy}
            onCheckedChange={(enabled) => {
              void enqueue((instance) => ({ ...instance, enabled }));
            }}
            aria-label={gt`Enable ${{ name }}`}
          />
        ) : null
      }
    />
  );
}

export function ApiProviderDialog({
  environmentId,
  editing,
  onClose,
  onCreated,
}: {
  environmentId: EnvironmentId;
  editing: Saved | "new";
  onClose: () => void;
  onCreated?: (instanceId: ProviderInstanceId) => void;
}) {
  const gt = useGT();
  const existing = editing === "new" ? null : editing;
  const [preset, setPreset] = useState<ApiProviderSettings["preset"]>(
    existing?.config.preset ?? "openai",
  );
  const [name, setName] = useState(existing?.instance.displayName ?? "OpenAI API");
  const [key, setKey] = useState<string | SecretReference>("");
  const [valid, setValid] = useState(true);
  const [baseUrl, setBaseUrl] = useState(existing?.config.baseUrl ?? "");
  const [icon, setIcon] = useState(existing?.config.iconDataUrl ?? "");
  const [modelsEndpoint, setModelsEndpoint] = useState(
    existing?.config.modelsEndpointOverride ?? "",
  );
  const [headers, setHeaders] = useState<ReadonlyArray<{ key: string; value: string }>>(
    existing?.config.extraHeaders ?? [],
  );
  const [balanceUrl, setBalanceUrl] = useState(existing?.config.balanceCheckOverride?.url ?? "");
  const [error, setError] = useState<string | null>(null);
  const sources = useSecretSources(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "");
  const normalizeEndpoint = (url: string) => {
    const trimmed = url.trim();
    return URL.canParse(trimmed) ? new URL(trimmed).href : trimmed;
  };
  const destinationChanged =
    existing !== null &&
    (preset !== existing.config.preset ||
      normalizeUrl(baseUrl) !== normalizeUrl(existing.config.baseUrl) ||
      normalizeEndpoint(modelsEndpoint) !==
        normalizeEndpoint(existing.config.modelsEndpointOverride) ||
      normalizeEndpoint(balanceUrl) !==
        normalizeEndpoint(existing.config.balanceCheckOverride?.url ?? ""));
  const redacted = "\u2022\u2022\u2022\u2022\u2022\u2022";
  const save = async () => {
    const apiKey =
      typeof key === "string"
        ? key.trim() || (!destinationChanged ? existing?.config.apiKey : "") || ""
        : key;
    const latestRawConfig = existing ? settings.providerInstances[existing.id]?.config : undefined;
    const latestConfig = decode(latestRawConfig ?? existing?.config ?? {});
    const { balanceCheckOverride: previousBalanceOverride, ...previousConfig } = Option.isSome(
      latestConfig,
    )
      ? latestConfig.value
      : (existing?.config ?? {});
    const config = decode({
      ...previousConfig,
      preset,
      apiKey,
      baseUrl,
      iconDataUrl: icon,
      modelsEndpointOverride: modelsEndpoint,
      extraHeaders: headers
        .filter((entry) => entry.key.trim())
        .map((entry) => ({
          ...entry,
          value: entry.value === redacted && destinationChanged ? "" : entry.value,
        })),
      extraParams: existing?.config.extraParams ?? [],
      ...(balanceUrl
        ? {
            balanceCheckOverride: {
              ...previousBalanceOverride,
              mode: previousBalanceOverride?.mode ?? "ping",
              url: balanceUrl,
            },
          }
        : {}),
    });
    if (
      !valid ||
      !name.trim() ||
      !apiKey ||
      headers.some(
        (entry) =>
          entry.key.trim() && (!entry.value || (destinationChanged && entry.value === redacted)),
      ) ||
      Option.isNone(config)
    ) {
      setError(gt`Check the provider details.`);
      return;
    }
    let suffix = Date.now().toString(36);
    while (Object.hasOwn(settings.providerInstances, `api-${preset}-${suffix}`)) suffix += "0";
    const id = existing?.id ?? ProviderInstanceId.make(`api-${preset}-${suffix}`);
    const outcome = await persist({
      operation: existing ? "upsert" : "create",
      instanceId: id,
      instance: {
        ...existing?.instance,
        driver: ProviderDriverKind.make("api"),
        displayName: name.trim(),
        config: config.value,
      },
    });
    if (outcome._tag === "Success") {
      serverEnvironment.refreshApiProviderBalances(appAtomRegistry, environmentId);
      if (!existing) onCreated?.(id);
      onClose();
    } else setError(gt`Could not save provider.`);
  };
  const entries = (
    items: ReadonlyArray<{ key: string; value: string }>,
    update: (items: ReadonlyArray<{ key: string; value: string }>) => void,
    label: string,
  ) => (
    <div className="grid gap-2">
      {items.map((item, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- controlled rows have no persistent identifier
        <div key={index} className="flex gap-2">
          <Input
            aria-label={gt`${{ label }} key`}
            value={item.key}
            onChange={(event) =>
              update(
                items.map((entry, i) =>
                  i === index
                    ? {
                        ...entry,
                        key: event.target.value,
                        value:
                          entry.value === redacted && entry.key !== event.target.value
                            ? ""
                            : entry.value,
                      }
                    : entry,
                ),
              )
            }
          />
          <Input
            aria-label={gt`${{ label }} value`}
            type="password"
            placeholder={
              item.value === redacted
                ? destinationChanged
                  ? gt`Re-enter value`
                  : redacted
                : undefined
            }
            value={item.value === redacted ? "" : item.value}
            onChange={(event) =>
              update(
                items.map((entry, i) =>
                  i === index ? { ...entry, value: event.target.value } : entry,
                ),
              )
            }
          />
          <Button
            size="xs"
            variant="outline"
            onClick={() => update(items.filter((_, i) => i !== index))}
          >
            <T>Remove</T>
          </Button>
        </div>
      ))}
      <Button
        size="xs"
        variant="outline"
        onClick={() => update([...items, { key: "", value: "" }])}
      >
        {label}
      </Button>
    </div>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{existing ? gt`Edit API provider` : gt`Add API provider`}</DialogTitle>
          <DialogDescription>
            <T>Connect an API provider on this environment.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <Label>
              <T>Provider</T>
            </Label>
            <Select
              value={preset}
              onValueChange={(value) => {
                if (value === "openai" || value === "anthropic" || value === "gemini") {
                  setPreset(value);
                  if (!existing) setName(`${labels[value]} API`);
                }
              }}
            >
              <SelectTrigger>
                <SelectValue>{labels[preset]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {Object.entries(labels).map(([id, label]) => (
                  <SelectItem key={id} value={id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Label htmlFor="api-provider-name">
              <T>Name</T>
            </Label>
            <Input
              id="api-provider-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <Label htmlFor="api-provider-icon">
              <T>Icon</T>
            </Label>
            <Input
              id="api-provider-icon"
              type="file"
              accept=".svg,.png,.webp,.jpg"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (file.size > 65536) {
                  setError(gt`Icon must be 64 KB or smaller.`);
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => {
                  if (typeof reader.result === "string") setIcon(reader.result);
                };
                reader.readAsDataURL(file);
              }}
            />
            {icon ? (
              <div className="flex items-center gap-2">
                <img src={icon} alt="" className="size-8 object-contain" />
                <Button size="xs" variant="outline" onClick={() => setIcon("")}>
                  <T>Clear</T>
                </Button>
              </div>
            ) : null}
            <Label htmlFor="api-provider-key">
              <T>API key</T>
            </Label>
            <SecretSourceInput
              id="api-provider-key"
              aria-label={gt`API key`}
              value={key}
              configured={
                !destinationChanged &&
                typeof existing?.config.apiKey === "string" &&
                existing.config.apiKey !== ""
              }
              sources={sources}
              onChange={(event) => setKey(event.target.value)}
              onSecretChange={(secret) => setKey(secret ?? "")}
              onValidityChange={setValid}
            />
            {destinationChanged ? (
              <p className="text-sm text-muted-foreground">
                <T>
                  Enter the API key and saved header values again for the new provider or endpoint.
                </T>
              </p>
            ) : null}
            <details>
              <summary>
                <T>Advanced</T>
              </summary>
              <div className="grid gap-2">
                <Label htmlFor="api-base-url">
                  <T>Base URL</T>
                </Label>
                <Input
                  id="api-base-url"
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
                {entries(headers, setHeaders, gt`Add header`)}
                <p className="text-xs text-muted-foreground">
                  <T>
                    Custom headers apply to balance and model checks and Anthropic and OpenAI runs.
                  </T>
                </p>
                <Label htmlFor="api-models-url">
                  <T>Models endpoint override</T>
                </Label>
                <Input
                  id="api-models-url"
                  value={modelsEndpoint}
                  onChange={(event) => setModelsEndpoint(event.target.value)}
                />
                <Label htmlFor="api-balance-url">
                  <T>Balance check override</T>
                </Label>
                <Input
                  id="api-balance-url"
                  value={balanceUrl}
                  onChange={(event) => setBalanceUrl(event.target.value)}
                />
              </div>
            </details>
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button onClick={() => void save()}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
