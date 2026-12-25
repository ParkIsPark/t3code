import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ApiProviderSettings } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { ApiModelEntry } from "./apiModels.ts";

function normalizeFingerprintUrl(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  if (!URL.canParse(trimmed)) return trimmed;
  const parsed = new URL(trimmed);
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed.href;
}

function normalizeExactFingerprintUrl(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  return URL.canParse(trimmed) ? new URL(trimmed).href : trimmed;
}

/** Deterministic non-secret fingerprint for invalidating cached API provider balances and models. */
export function apiProviderConfigFingerprint(config: ApiProviderSettings): string {
  return canonicalJsonDigest({
    preset: config.preset,
    apiKey: config.apiKey,
    baseUrl: normalizeFingerprintUrl(config.baseUrl),
    modelsEndpointOverride: normalizeExactFingerprintUrl(config.modelsEndpointOverride),
    balanceCheckOverride: config.balanceCheckOverride
      ? {
          mode: config.balanceCheckOverride.mode,
          url: normalizeExactFingerprintUrl(config.balanceCheckOverride.url),
          balanceJsonPath: config.balanceCheckOverride.balanceJsonPath ?? "",
          depletedKeywords: config.balanceCheckOverride.depletedKeywords ?? [],
        }
      : null,
    extraHeaders: config.extraHeaders.map((entry) => ({
      key: entry.key.trim().toLowerCase(),
      value: entry.value,
    })),
  });
}

interface CachedModelCatalogEntry {
  readonly fingerprint: string;
  readonly models: ReadonlyArray<ApiModelEntry>;
}

/** Standalone cache shared by ApiDriver and ApiBalanceService so their layers stay acyclic. */
export class ApiModelCatalogCache extends Context.Service<
  ApiModelCatalogCache,
  {
    readonly get: (
      instanceId: ProviderInstanceId,
      fingerprint: string,
    ) => Effect.Effect<ReadonlyArray<ApiModelEntry>>;
    readonly set: (
      instanceId: ProviderInstanceId,
      fingerprint: string,
      models: ReadonlyArray<ApiModelEntry>,
    ) => Effect.Effect<void>;
  }
>()("t3/provider/api/ApiModelCatalogCache") {}

const make = Effect.gen(function* () {
  const modelsRef = yield* Ref.make<ReadonlyMap<ProviderInstanceId, CachedModelCatalogEntry>>(
    new Map(),
  );

  const get = Effect.fn("ApiModelCatalogCache.get")(function* (
    instanceId: ProviderInstanceId,
    fingerprint: string,
  ) {
    const entry = (yield* Ref.get(modelsRef)).get(instanceId);
    return entry !== undefined && entry.fingerprint === fingerprint ? entry.models : [];
  });

  const set = Effect.fn("ApiModelCatalogCache.set")(function* (
    instanceId: ProviderInstanceId,
    fingerprint: string,
    models: ReadonlyArray<ApiModelEntry>,
  ) {
    yield* Ref.update(modelsRef, (current) =>
      new Map(current).set(instanceId, { fingerprint, models }),
    );
  });

  return ApiModelCatalogCache.of({ get, set });
});

export const layer = Layer.effect(ApiModelCatalogCache, make);
