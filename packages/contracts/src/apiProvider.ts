import * as Schema from "effect/Schema";
import { IsoDateTime, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const ApiProviderPreset = Schema.Literals(["openai", "anthropic", "gemini"]);
export type ApiProviderPreset = typeof ApiProviderPreset.Type;

export const ApiProviderExtraEntry = Schema.Struct({
  key: TrimmedNonEmptyString,
  value: Schema.String,
});
export type ApiProviderExtraEntry = typeof ApiProviderExtraEntry.Type;

export const ApiProviderModelNote = Schema.Struct({
  modelId: TrimmedNonEmptyString,
  note: TrimmedString,
});
export type ApiProviderModelNote = typeof ApiProviderModelNote.Type;

export const ApiProviderBalanceOverride = Schema.Struct({
  mode: Schema.Literals(["ping", "get_json"]),
  url: Schema.optionalKey(TrimmedNonEmptyString),
  balanceJsonPath: Schema.optionalKey(TrimmedNonEmptyString),
  depletedKeywords: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type ApiProviderBalanceOverride = typeof ApiProviderBalanceOverride.Type;

export const ApiBalanceStatusKind = Schema.Literals([
  "available",
  "depleted",
  "rate_limited",
  "invalid_key",
  "unchecked",
]);
export type ApiBalanceStatusKind = typeof ApiBalanceStatusKind.Type;

export const ApiProviderBalanceResult = Schema.Struct({
  instanceId: ProviderInstanceId,
  preset: ApiProviderPreset,
  status: ApiBalanceStatusKind,
  checkedAt: IsoDateTime,
  detail: Schema.optionalKey(TrimmedString),
  billingUrl: Schema.optionalKey(TrimmedNonEmptyString),
  tierHint: Schema.optionalKey(TrimmedString),
  probeModel: Schema.optionalKey(TrimmedNonEmptyString),
  numericBalance: Schema.optionalKey(
    Schema.Struct({ value: Schema.Number, unit: TrimmedNonEmptyString }),
  ),
});
export type ApiProviderBalanceResult = typeof ApiProviderBalanceResult.Type;

export const ApiProviderCheckBalanceInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  forceRefresh: Schema.optionalKey(Schema.Boolean),
});
export type ApiProviderCheckBalanceInput = typeof ApiProviderCheckBalanceInput.Type;

export const ApiProviderGetBalancesResult = Schema.Struct({
  balances: Schema.Array(ApiProviderBalanceResult),
});
export type ApiProviderGetBalancesResult = typeof ApiProviderGetBalancesResult.Type;

export const ApiProviderRefreshModelsInput = Schema.Struct({ instanceId: ProviderInstanceId });
export type ApiProviderRefreshModelsInput = typeof ApiProviderRefreshModelsInput.Type;

export const ApiProviderRefreshModelsResult = Schema.Struct({
  instanceId: ProviderInstanceId,
  models: Schema.Array(Schema.Struct({ slug: TrimmedNonEmptyString, name: TrimmedNonEmptyString })),
  checkedAt: IsoDateTime,
});
export type ApiProviderRefreshModelsResult = typeof ApiProviderRefreshModelsResult.Type;

export class ApiProviderError extends Schema.TaggedError<ApiProviderError>()("ApiProviderError", {
  detail: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `API provider operation failed: ${this.detail}`;
  }
}
