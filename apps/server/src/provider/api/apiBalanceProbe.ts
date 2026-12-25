import type {
  ApiBalanceStatusKind,
  ApiProviderBalanceOverride,
  ApiProviderPreset,
} from "@t3tools/contracts/apiProvider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import { SECRET_REDACTED } from "../../settingsSecrets.ts";
import { API_PRESETS } from "./apiPresets.ts";

export interface ApiBalanceClassification {
  readonly status: ApiBalanceStatusKind;
  readonly tierHint?: string;
  readonly numericBalance?: { readonly value: number; readonly unit: string };
}

const BALANCE_PROBE_TIMEOUT = "15 seconds";

export function redactApiKey(text: string, apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return text;
  return text.replaceAll(trimmed, "[REDACTED]");
}

const DEPLETION_PATTERNS = {
  openai: /insufficient_quota|credit_balance_exhausted|billing_hard_limit/i,
  anthropic: /credit balance is too low|insufficient credit/i,
  gemini: /prepayment credits are depleted/i,
} satisfies Record<ApiProviderPreset, RegExp>;

function matchesDepletionKeyword(message: string, keywords?: ReadonlyArray<string>) {
  if (!keywords?.length) return false;
  const lower = message.toLowerCase();
  return keywords.some((word) => word.trim() !== "" && lower.includes(word.trim().toLowerCase()));
}

export function isRuntimeDepletionMessage(
  preset: ApiProviderPreset,
  message: string,
  depletedKeywords?: ReadonlyArray<string>,
): boolean {
  return (
    matchesDepletionKeyword(message, depletedKeywords) || DEPLETION_PATTERNS[preset].test(message)
  );
}

export function runtimeDepletionDetail(message: string, apiKey: string) {
  return redactApiKey(message.trim(), apiKey).slice(0, 240).trimEnd();
}

export function classifyApiBalanceResponse(
  preset: ApiProviderPreset,
  status: number,
  bodyText: string,
  override?: ApiProviderBalanceOverride,
): ApiBalanceClassification {
  const body = bodyText.toLowerCase();
  if (status >= 200 && status < 300) {
    if (override?.mode === "get_json" && override.balanceJsonPath) {
      try {
        let value: unknown = JSON.parse(bodyText);
        for (const key of override.balanceJsonPath.split(".")) {
          if (
            !key ||
            ["__proto__", "prototype", "constructor"].includes(key) ||
            value === null ||
            typeof value !== "object" ||
            !Object.hasOwn(value, key)
          ) {
            return { status: "unchecked" };
          }
          value = (value as Record<string, unknown>)[key];
        }
        if (typeof value !== "number" || !Number.isFinite(value)) return { status: "unchecked" };
        return {
          status: value <= 0 ? "depleted" : "available",
          numericBalance: { value, unit: "credits" },
        };
      } catch {
        return { status: "unchecked" };
      }
    }
    return { status: "available" };
  }
  const checkMessage =
    preset === "gemini" ||
    (preset === "openai" && status === 429) ||
    (preset === "anthropic" && status === 400);
  if (
    matchesDepletionKeyword(body, override?.depletedKeywords) ||
    (preset === "gemini" && status === 402) ||
    (checkMessage && DEPLETION_PATTERNS[preset].test(body))
  ) {
    return { status: "depleted" };
  }
  if (status === 429) {
    return {
      status: "rate_limited",
      ...(preset === "gemini" && body.includes("free_tier") ? { tierHint: "Free tier limit" } : {}),
    };
  }
  if (
    status === 401 ||
    status === 403 ||
    (preset === "gemini" &&
      status === 400 &&
      /api.?key.*invalid|invalid.*api.?key|api_key_invalid/.test(body))
  ) {
    return { status: "invalid_key" };
  }
  return { status: "unchecked" };
}

function resolveBalanceProbeUrl(input: {
  readonly preset: ApiProviderPreset;
  readonly baseUrl?: string | undefined;
  readonly model: string;
  readonly override?: ApiProviderBalanceOverride | undefined;
}): string {
  const overrideUrl = input.override?.url?.trim();
  if (overrideUrl) return overrideUrl;
  const base = (input.baseUrl?.trim() || API_PRESETS[input.preset].baseUrl).replace(/\/+$/, "");
  if (input.preset === "openai") return `${base}/embeddings`;
  if (input.preset === "anthropic") {
    return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
  }
  const versionPrefix = base.endsWith("/v1beta") ? "" : "/v1beta";
  return `${base}${versionPrefix}/models/${encodeURIComponent(input.model)}:generateContent`;
}

export const probeApiBalance = Effect.fn("ApiBalanceProbe.probe")(function* (input: {
  readonly preset: ApiProviderPreset;
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly extraHeaders?:
    | ReadonlyArray<{ readonly key: string; readonly value: string }>
    | undefined;
  readonly override?: ApiProviderBalanceOverride | undefined;
  readonly probeModel?: string | undefined;
}): Effect.fn.Return<ApiBalanceClassification, never, HttpClient.HttpClient> {
  const { preset, apiKey, override } = input;
  const model = input.probeModel || API_PRESETS[preset].probeModel;
  const isGetJson = override?.mode === "get_json" && Boolean(override.url?.trim());
  const url = resolveBalanceProbeUrl({ preset, baseUrl: input.baseUrl, model, override });

  const body =
    preset === "openai"
      ? { model, input: "a" }
      : preset === "anthropic"
        ? { model, max_tokens: 1, messages: [{ role: "user", content: "." }] }
        : { generationConfig: { maxOutputTokens: 1 }, contents: [{ parts: [{ text: "." }] }] };

  let request = isGetJson
    ? HttpClientRequest.get(url)
    : HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body));

  for (const entry of input.extraHeaders ?? []) {
    const key = entry.key.replaceAll(/[\r\n]/g, "").trim();
    const value = entry.value.replaceAll(/[\r\n]/g, "").trim();
    if (key && value && value !== SECRET_REDACTED) {
      request = HttpClientRequest.setHeader(request, key, value);
    }
  }
  request = HttpClientRequest.setHeader(request, "content-type", "application/json");
  if (preset === "openai") {
    request = HttpClientRequest.bearerToken(request, apiKey);
  } else if (preset === "anthropic") {
    request = request.pipe(
      HttpClientRequest.setHeader("x-api-key", apiKey),
      HttpClientRequest.setHeader("anthropic-version", "2023-06-01"),
    );
  } else {
    request = HttpClientRequest.setHeader(request, "x-goog-api-key", apiKey);
  }

  const http = yield* HttpClient.HttpClient;
  const response = yield* http.execute(request).pipe(
    // A redirect could carry the API key to another origin.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.timeoutOption(BALANCE_PROBE_TIMEOUT),
    Effect.orElseSucceed(() => Option.none()),
  );
  if (Option.isNone(response)) {
    return { status: "unchecked" };
  }
  const bodyText = yield* response.value.text.pipe(Effect.orElseSucceed(() => ""));
  return classifyApiBalanceResponse(preset, response.value.status, bodyText, override);
});
