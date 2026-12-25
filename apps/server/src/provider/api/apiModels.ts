import type { ApiProviderPreset } from "@t3tools/contracts/apiProvider";
import type { CustomModelSetting } from "@t3tools/contracts/model";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { SECRET_REDACTED } from "../../settingsSecrets.ts";
import { API_PRESETS } from "./apiPresets.ts";

export interface ApiModelEntry {
  readonly slug: string;
  readonly name: string;
}

export class ApiModelsFetchError extends Schema.TaggedError<ApiModelsFetchError>()(
  "ApiModelsFetchError",
  {
    reason: Schema.Literals(["timeout", "request_failed", "http_error", "decode_failed"]),
    status: Schema.optionalKey(Schema.Number),
  },
) {
  override get message(): string {
    return "Unable to fetch API provider models.";
  }
}

const MODELS_FETCH_TIMEOUT = "15 seconds";
const OFFICIAL_OPENAI_ORIGIN = "https://api.openai.com";
const OFFICIAL_OPENAI_CHAT_PREFIX = /^(gpt-|o[134](-|$)|codex-|chatgpt-)/i;
const OFFICIAL_OPENAI_NON_CHAT =
  /(realtime|audio|tts|transcribe|diarize|image|search|instruct|embedding|moderation|sora)/i;
const CUSTOM_OPENAI_NON_CHAT =
  /(^|[/:_.-])(embedding|embed|whisper|tts|dall-e|gpt-image|chatgpt-image|image|moderation|sora|transcribe|diarize|realtime|audio|text-to-speech|speech-to-text)([/:_.-]|$)/i;

function isOfficialOpenAiEndpoint(baseUrl?: string, modelsEndpointOverride?: string): boolean {
  const override = modelsEndpointOverride?.trim();
  const base = baseUrl?.trim();
  if (!override && !base) return true;
  const parsed = URL.parse(override || base || API_PRESETS.openai.baseUrl);
  return parsed?.origin === OFFICIAL_OPENAI_ORIGIN;
}

function isEligibleOpenAiModel(slug: string, officialOpenAi: boolean): boolean {
  if (officialOpenAi) {
    return OFFICIAL_OPENAI_CHAT_PREFIX.test(slug) && !OFFICIAL_OPENAI_NON_CHAT.test(slug);
  }
  return !CUSTOM_OPENAI_NON_CHAT.test(slug);
}

function resolveModelsUrl(
  preset: ApiProviderPreset,
  baseUrl?: string,
  modelsEndpointOverride?: string,
): string {
  const override = modelsEndpointOverride?.trim();
  if (override) return override;
  const base = (baseUrl?.trim() || API_PRESETS[preset].baseUrl).replace(/\/+$/, "");
  if (preset === "openai") return `${base}/models`;
  if (preset === "anthropic") {
    return base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
  }
  return base.endsWith("/v1beta") ? `${base}/models` : `${base}/v1beta/models`;
}

export const fetchApiModels = Effect.fn("ApiModels.fetch")(function* (input: {
  readonly preset: ApiProviderPreset;
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly modelsEndpointOverride?: string | undefined;
  readonly extraHeaders?:
    | ReadonlyArray<{ readonly key: string; readonly value: string }>
    | undefined;
  readonly customModels?: ReadonlyArray<CustomModelSetting> | undefined;
}): Effect.fn.Return<ReadonlyArray<ApiModelEntry>, ApiModelsFetchError, HttpClient.HttpClient> {
  const url = resolveModelsUrl(input.preset, input.baseUrl, input.modelsEndpointOverride);
  let request = HttpClientRequest.get(url);
  for (const entry of input.extraHeaders ?? []) {
    const key = entry.key.replaceAll(/[\r\n]/g, "").trim();
    const value = entry.value.replaceAll(/[\r\n]/g, "").trim();
    if (key && value && value !== SECRET_REDACTED) {
      request = HttpClientRequest.setHeader(request, key, value);
    }
  }
  if (input.preset === "openai") {
    request = HttpClientRequest.bearerToken(request, input.apiKey);
  } else if (input.preset === "anthropic") {
    request = request.pipe(
      HttpClientRequest.setHeader("x-api-key", input.apiKey),
      HttpClientRequest.setHeader("anthropic-version", "2023-06-01"),
    );
  } else {
    request = HttpClientRequest.setHeader(request, "x-goog-api-key", input.apiKey);
  }

  const http = yield* HttpClient.HttpClient;
  const responseResult = yield* http.execute(request).pipe(
    // A redirect could carry the API key to another origin.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.timeoutOption(MODELS_FETCH_TIMEOUT),
    Effect.result,
  );
  if (responseResult._tag === "Failure") {
    return yield* new ApiModelsFetchError({ reason: "request_failed" });
  }
  if (Option.isNone(responseResult.success)) {
    return yield* new ApiModelsFetchError({ reason: "timeout" });
  }
  const response = responseResult.success.value;
  if (response.status < 200 || response.status >= 300) {
    return yield* new ApiModelsFetchError({ reason: "http_error", status: response.status });
  }
  const decodedJson = yield* response.json.pipe(Effect.result);
  if (decodedJson._tag === "Failure") {
    return yield* new ApiModelsFetchError({ reason: "decode_failed" });
  }
  const data: unknown = decodedJson.success;

  const officialOpenAi =
    input.preset === "openai" &&
    isOfficialOpenAiEndpoint(input.baseUrl, input.modelsEndpointOverride);
  const result = new Map<string, ApiModelEntry>();
  const rows =
    data && typeof data === "object"
      ? (data as Record<string, unknown>)[input.preset === "gemini" ? "models" : "data"]
      : undefined;
  if (Array.isArray(rows)) {
    for (const item of rows) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      if (
        input.preset === "gemini" &&
        (!Array.isArray(row.supportedGenerationMethods) ||
          !row.supportedGenerationMethods.includes("generateContent"))
      ) {
        continue;
      }
      const id = input.preset === "gemini" ? row.name : row.id;
      if (typeof id !== "string" || !id.trim()) continue;
      const slug = id.replace(/^models\//, "");
      if (input.preset === "openai" && !isEligibleOpenAiModel(slug, officialOpenAi)) {
        continue;
      }
      const name = input.preset === "gemini" ? row.displayName : row.display_name;
      result.set(slug, { slug, name: typeof name === "string" && name.trim() ? name : slug });
    }
  }
  for (const model of input.customModels ?? []) {
    const slug = typeof model === "string" ? model : model.slug;
    const trimmedSlug = slug.trim();
    if (!trimmedSlug) continue;
    const name = typeof model === "string" ? trimmedSlug : model.name?.trim() || trimmedSlug;
    result.set(trimmedSlug, { slug: trimmedSlug, name });
  }
  return [...result.values()].sort((a, b) => a.slug.localeCompare(b.slug));
});
