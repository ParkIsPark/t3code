import * as NodeUtil from "node:util";
import {
  ApiProviderError,
  type ApiProviderBalanceResult,
  type ApiProviderCheckBalanceInput,
  type ApiProviderGetBalancesResult,
  type ApiProviderPreset,
  type ApiProviderRefreshModelsInput,
  type ApiProviderRefreshModelsResult,
} from "@t3tools/contracts/apiProvider";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ApiProviderSettings } from "@t3tools/contracts/settings";
import { isSecretReference, settingsSecretLiteral } from "@t3tools/contracts/settingsSecretValue";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { readCustomModelEntries } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as ManagedProviders from "../../policy/managedProviders.ts";
import { resolveSettingsSecrets } from "../../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ProviderRegistry from "../ProviderRegistry.ts";
import { probeApiBalance, redactApiKey, runtimeDepletionDetail } from "./apiBalanceProbe.ts";
import * as ApiModelCatalogCache from "./ApiModelCatalogCache.ts";
import {
  mergeFetchedApiCustomModels,
  resolveApiModelCapabilities,
} from "./apiModelCapabilities.ts";
import { fetchApiModels, type ApiModelEntry } from "./apiModels.ts";
import { API_PRESETS } from "./apiPresets.ts";

const API_DRIVER_KIND = ProviderDriverKind.make("api");
const REFERENCE_DRIVERS = {
  anthropic: "claudeAgent",
  openai: "codex",
  gemini: "antigravity",
} satisfies Record<ApiProviderPreset, string>;
const decodeApiProviderSettingsEffect = Schema.decodeEffect(ApiProviderSettings);
const decodeApiProviderSettingsOption = Schema.decodeOption(ApiProviderSettings);

interface CachedBalanceEntry {
  readonly result: ApiProviderBalanceResult;
  readonly settingsFingerprint: string;
  readonly resolvedFingerprint: string;
}

function depletedBalance(
  instanceId: ProviderInstanceId,
  preset: ApiProviderPreset,
  entry: ApiModelCatalogCache.ApiRuntimeDepletionEntry,
): ApiProviderBalanceResult {
  return {
    instanceId,
    preset,
    status: "depleted",
    checkedAt: entry.checkedAt,
    billingUrl: API_PRESETS[preset].billingUrl,
    probeModel: API_PRESETS[preset].probeModel,
    ...(entry.detail ? { detail: entry.detail } : {}),
  };
}

function latestBalance(
  instanceId: ProviderInstanceId,
  preset: ApiProviderPreset,
  existing: ApiProviderBalanceResult | undefined,
  depletion: ApiModelCatalogCache.ApiRuntimeDepletionEntry | undefined,
) {
  return depletion &&
    (!existing ||
      existing.status === "unchecked" ||
      existing.status === "rate_limited" ||
      depletion.checkedAt >= existing.checkedAt)
    ? depletedBalance(instanceId, preset, depletion)
    : existing;
}

export class ApiBalanceService extends Context.Service<
  ApiBalanceService,
  {
    readonly getBalances: () => Effect.Effect<ApiProviderGetBalancesResult, ApiProviderError>;
    readonly checkBalance: (
      input: ApiProviderCheckBalanceInput,
    ) => Effect.Effect<ApiProviderBalanceResult, ApiProviderError>;
    readonly refreshModels: (
      input: ApiProviderRefreshModelsInput,
    ) => Effect.Effect<ApiProviderRefreshModelsResult, ApiProviderError>;
    readonly getCachedModels: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<ReadonlyArray<ApiModelEntry>>;
    readonly recordRuntimeDepletion: (
      instanceId: ProviderInstanceId,
      detail?: string,
    ) => Effect.Effect<void>;
  }
>()("t3/provider/api/ApiBalanceService") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const modelCatalogCache = yield* ApiModelCatalogCache.ApiModelCatalogCache;
  // Optional so isolated unit tests do not have to construct the full provider registry.
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const balancesRef = yield* Ref.make<ReadonlyMap<ProviderInstanceId, CachedBalanceEntry>>(
    new Map(),
  );

  const policyBlockedReason = () =>
    ManagedProviders.disallowedDriverReason(settingsService.managedPolicy, API_DRIVER_KIND);

  const readSettings = Effect.fn("ApiBalanceService.readSettings")(function* () {
    return yield* settingsService.getSettings.pipe(
      Effect.mapError(
        (cause) => new ApiProviderError({ detail: "Could not read server settings.", cause }),
      ),
    );
  });

  const loadResolvedInstance = Effect.fn("ApiBalanceService.loadResolvedInstance")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const blocked = policyBlockedReason();
    if (blocked !== undefined) {
      return yield* new ApiProviderError({ detail: blocked });
    }
    const settings = yield* readSettings();
    const entry = settings.providerInstances[instanceId];
    if (entry === undefined || entry.driver !== "api") {
      return yield* new ApiProviderError({ detail: "API provider instance was not found." });
    }
    const decodedResult = yield* decodeApiProviderSettingsEffect(entry.config ?? {}).pipe(
      Effect.result,
    );
    if (decodedResult._tag === "Failure") {
      return yield* new ApiProviderError({ detail: "Invalid API provider configuration." });
    }
    const decoded = decodedResult.success;
    const resolved = yield* resolveSettingsSecrets(secrets, ApiProviderSettings, decoded);
    const apiKey = settingsSecretLiteral(resolved.apiKey);
    const missingKeyReason =
      apiKey === ""
        ? isSecretReference(resolved.apiKey)
          ? "Could not read the API key from its secret provider."
          : "No API key configured."
        : undefined;
    return {
      entry,
      decoded,
      resolved,
      apiKey,
      missingKeyReason,
      settingsFingerprint: ApiModelCatalogCache.apiProviderConfigFingerprint(decoded),
      resolvedFingerprint: ApiModelCatalogCache.apiProviderConfigFingerprint(resolved),
    };
  });

  const getBalances = Effect.fn("ApiBalanceService.getBalances")(function* () {
    if (policyBlockedReason() !== undefined) {
      return { balances: [] } satisfies ApiProviderGetBalancesResult;
    }
    const settings = yield* readSettings();
    const cached = yield* Ref.get(balancesRef);
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const balances: Array<ApiProviderBalanceResult> = [];

    for (const [rawId, entry] of Object.entries(settings.providerInstances)) {
      if (entry.driver !== "api") continue;
      const decoded = decodeApiProviderSettingsOption(entry.config ?? {});
      if (Option.isNone(decoded)) continue;
      const instanceId = ProviderInstanceId.make(rawId);
      const preset = decoded.value.preset;
      const currentFingerprint = ApiModelCatalogCache.apiProviderConfigFingerprint(decoded.value);
      const cachedEntry = cached.get(instanceId);
      const existing =
        cachedEntry?.settingsFingerprint === currentFingerprint ? cachedEntry : undefined;
      // The registry supplies resolved keys to drivers. Avoid reading a secret just to list balances.
      const needsKey =
        isSecretReference(decoded.value.apiKey) &&
        (existing?.result.status === "depleted" ||
          (yield* modelCatalogCache.hasDepletion(instanceId)));
      const fingerprint = needsKey
        ? ApiModelCatalogCache.apiProviderConfigFingerprint(
            yield* resolveSettingsSecrets(secrets, ApiProviderSettings, decoded.value),
          )
        : currentFingerprint;
      const depletion = yield* modelCatalogCache.getDepletion(instanceId, fingerprint);
      const latest = latestBalance(
        instanceId,
        preset,
        needsKey && existing?.resolvedFingerprint !== fingerprint ? undefined : existing?.result,
        depletion,
      );
      if (latest) {
        balances.push(latest);
      } else {
        balances.push({
          instanceId,
          preset,
          status: "unchecked",
          checkedAt,
          billingUrl: API_PRESETS[preset].billingUrl,
          probeModel: API_PRESETS[preset].probeModel,
        });
      }
    }
    return { balances } satisfies ApiProviderGetBalancesResult;
  });

  const checkBalance = Effect.fn("ApiBalanceService.checkBalance")(function* (
    input: ApiProviderCheckBalanceInput,
  ) {
    const { resolved, apiKey, missingKeyReason, settingsFingerprint, resolvedFingerprint } =
      yield* loadResolvedInstance(input.instanceId);
    const priorDepletion = yield* modelCatalogCache.getDepletion(
      input.instanceId,
      resolvedFingerprint,
    );
    if (input.forceRefresh !== true) {
      const existing = (yield* Ref.get(balancesRef)).get(input.instanceId);
      const latest = latestBalance(
        input.instanceId,
        resolved.preset,
        existing?.settingsFingerprint === settingsFingerprint &&
          existing.resolvedFingerprint === resolvedFingerprint
          ? existing.result
          : undefined,
        priorDepletion,
      );
      if (latest && latest.status !== "unchecked") return latest;
    }

    const preset = resolved.preset;
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const presetMeta = API_PRESETS[preset];

    if (missingKeyReason !== undefined) {
      const result: ApiProviderBalanceResult = {
        instanceId: input.instanceId,
        preset,
        status: "invalid_key",
        checkedAt,
        detail: missingKeyReason,
        billingUrl: presetMeta.billingUrl,
        probeModel: presetMeta.probeModel,
      };
      yield* Ref.update(balancesRef, (current) =>
        new Map(current).set(input.instanceId, {
          result,
          settingsFingerprint,
          resolvedFingerprint,
        }),
      );
      return result;
    }

    const classification = yield* probeApiBalance({
      preset,
      apiKey,
      baseUrl: resolved.baseUrl || undefined,
      extraHeaders: resolved.extraHeaders,
      override: resolved.balanceCheckOverride,
      probeModel: presetMeta.probeModel,
    }).pipe(Effect.provideService(HttpClient.HttpClient, http));

    if (
      priorDepletion &&
      (classification.status === "available" || classification.status === "invalid_key")
    ) {
      yield* modelCatalogCache.clearDepletion(
        input.instanceId,
        resolvedFingerprint,
        priorDepletion,
      );
    }
    // A turn may have exhausted the balance while the probe was in flight.
    const survivingDepletion = yield* modelCatalogCache.getDepletion(
      input.instanceId,
      resolvedFingerprint,
    );
    if (
      !survivingDepletion &&
      (classification.status === "unchecked" || classification.status === "rate_limited")
    ) {
      const cached = (yield* Ref.get(balancesRef)).get(input.instanceId);
      if (
        cached?.resolvedFingerprint === resolvedFingerprint &&
        cached.result.status === "depleted"
      ) {
        return cached.result;
      }
    }
    const result: ApiProviderBalanceResult = survivingDepletion
      ? depletedBalance(input.instanceId, preset, survivingDepletion)
      : {
          instanceId: input.instanceId,
          preset,
          status: classification.status,
          checkedAt,
          billingUrl: presetMeta.billingUrl,
          probeModel: presetMeta.probeModel,
          ...(classification.tierHint ? { tierHint: classification.tierHint } : {}),
          ...(classification.numericBalance
            ? { numericBalance: classification.numericBalance }
            : {}),
        };
    yield* Ref.update(balancesRef, (current) =>
      new Map(current).set(input.instanceId, {
        result,
        settingsFingerprint,
        resolvedFingerprint,
      }),
    );
    return result;
  });

  const refreshModels = Effect.fn("ApiBalanceService.refreshModels")(function* (
    input: ApiProviderRefreshModelsInput,
  ) {
    const { entry, decoded, resolved, apiKey, missingKeyReason, resolvedFingerprint } =
      yield* loadResolvedInstance(input.instanceId);
    if (missingKeyReason !== undefined) {
      return yield* new ApiProviderError({ detail: missingKeyReason });
    }
    const fetchedModels = yield* fetchApiModels({
      preset: resolved.preset,
      apiKey,
      baseUrl: resolved.baseUrl || undefined,
      modelsEndpointOverride: resolved.modelsEndpointOverride || undefined,
      extraHeaders: resolved.extraHeaders,
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.mapError((error) => new ApiProviderError({ detail: error.message })),
    );
    const providers = Option.isSome(providerRegistry)
      ? yield* providerRegistry.value.getProviders.pipe(Effect.orElseSucceed(() => []))
      : [];
    const referenceModels = providers.flatMap((provider) =>
      provider.driver === REFERENCE_DRIVERS[decoded.preset] ||
      provider.instanceId === input.instanceId
        ? provider.models
        : [],
    );
    const customModels = mergeFetchedApiCustomModels({
      existingCustomModels: decoded.customModels,
      fetchedModels,
      resolveCapabilities: (slug) =>
        resolveApiModelCapabilities(decoded.preset, slug, referenceModels),
    });
    const needsWrite =
      !decoded.modelsFetched || customModels.length !== decoded.customModels.length;
    let guardPassed = false;
    yield* settingsService
      .updateProviderInstance(
        {
          operation: "upsert",
          instanceId: input.instanceId,
          instance: {
            ...entry,
            config: {
              ...(entry.config && typeof entry.config === "object" ? entry.config : {}),
              customModels,
              modelsFetched: true,
            },
          },
        },
        {},
        (snapshot) => {
          // Even a refresh with no new models must validate its cache against the locked snapshot.
          guardPassed = NodeUtil.isDeepStrictEqual(
            snapshot.providerInstances[input.instanceId],
            entry,
          );
          return guardPassed && needsWrite;
        },
      )
      .pipe(
        Effect.mapError(
          (cause) => new ApiProviderError({ detail: "Could not save API provider models.", cause }),
        ),
      );
    if (!guardPassed) {
      return yield* new ApiProviderError({
        detail: "API provider settings changed. Refresh models again.",
      });
    }
    const models = readCustomModelEntries(customModels).map(({ slug, name }) => ({ slug, name }));
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    yield* modelCatalogCache.set(input.instanceId, resolvedFingerprint, models);
    if (Option.isSome(providerRegistry)) {
      yield* providerRegistry.value.refreshInstance(input.instanceId).pipe(Effect.ignore);
    }
    return {
      instanceId: input.instanceId,
      models,
      checkedAt,
    } satisfies ApiProviderRefreshModelsResult;
  });

  const getCachedModels = Effect.fn("ApiBalanceService.getCachedModels")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const loaded = yield* loadResolvedInstance(instanceId).pipe(Effect.orElseSucceed(() => null));
    if (loaded === null) return [];
    return yield* modelCatalogCache.get(instanceId, loaded.resolvedFingerprint);
  });

  const recordRuntimeDepletion = Effect.fn("ApiBalanceService.recordRuntimeDepletion")(function* (
    instanceId: ProviderInstanceId,
    detail?: string,
  ) {
    const loaded = yield* loadResolvedInstance(instanceId).pipe(Effect.option);
    if (Option.isNone(loaded)) return;
    const { resolved, apiKey, settingsFingerprint, resolvedFingerprint } = loaded.value;
    const redacted =
      detail && apiKey
        ? [apiKey, ...resolved.extraHeaders.map(({ value }) => value.trim())]
            .sort((left, right) => right.length - left.length)
            .reduce(redactApiKey, detail)
        : undefined;
    const depletion = {
      fingerprint: resolvedFingerprint,
      checkedAt: DateTime.formatIso(yield* DateTime.now),
      detail: redacted ? runtimeDepletionDetail(redacted, apiKey) : undefined,
    };
    yield* modelCatalogCache.recordDepletion(instanceId, depletion);
    yield* Ref.update(balancesRef, (current) =>
      new Map(current).set(instanceId, {
        result: depletedBalance(instanceId, resolved.preset, depletion),
        settingsFingerprint,
        resolvedFingerprint,
      }),
    );
  });

  return ApiBalanceService.of({
    getBalances,
    checkBalance,
    refreshModels,
    getCachedModels,
    recordRuntimeDepletion,
  });
});

export const ApiBalanceServiceLive = Layer.effect(ApiBalanceService, make);
