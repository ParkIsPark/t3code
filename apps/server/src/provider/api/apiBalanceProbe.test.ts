import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { describe } from "vite-plus/test";
import {
  classifyApiBalanceResponse,
  isRuntimeDepletionMessage,
  probeApiBalance,
  redactApiKey,
} from "./apiBalanceProbe.ts";
import { fetchApiModels } from "./apiModels.ts";

describe("API balance probes", () => {
  it("matches provider-specific credit failures and configured keywords without HTTP status", () => {
    expect(isRuntimeDepletionMessage("openai", "Error: CREDIT_BALANCE_EXHAUSTED")).toBe(true);
    expect(isRuntimeDepletionMessage("anthropic", "Insufficient credit for this request")).toBe(
      true,
    );
    expect(isRuntimeDepletionMessage("gemini", "Prepayment credits are depleted")).toBe(true);
    expect(isRuntimeDepletionMessage("openai", "Proxy: No funds", ["NO FUNDS"])).toBe(true);
    expect(isRuntimeDepletionMessage("gemini", "insufficient_quota", [" "])).toBe(false);
    expect(isRuntimeDepletionMessage("openai", "429 rate limit exceeded")).toBe(false);
  });

  it.each(["openai", "anthropic", "gemini"] as const)("classifies %s responses", (preset) => {
    expect(classifyApiBalanceResponse(preset, 200, "{}").status).toBe("available");
    expect(classifyApiBalanceResponse(preset, 429, "{}").status).toBe("rate_limited");
    expect(classifyApiBalanceResponse(preset, 401, "{}").status).toBe("invalid_key");
    expect(classifyApiBalanceResponse(preset, 403, "{}").status).toBe("invalid_key");
  });

  it("recognizes provider depletion and free tier limits", () => {
    expect(classifyApiBalanceResponse("openai", 429, "insufficient_quota").status).toBe("depleted");
    expect(classifyApiBalanceResponse("anthropic", 400, "credit balance is too low").status).toBe(
      "depleted",
    );
    expect(
      classifyApiBalanceResponse("anthropic", 429, "enforced_spend_limit_reached").status,
    ).toBe("rate_limited");
    expect(classifyApiBalanceResponse("gemini", 402, "{}").status).toBe("depleted");
    expect(classifyApiBalanceResponse("gemini", 429, "free_tier").tierHint).toBe("Free tier limit");
    expect(classifyApiBalanceResponse("gemini", 400, "API_KEY_INVALID").status).toBe("invalid_key");
  });

  it("extracts only finite own numeric fields", () => {
    const override = { mode: "get_json" as const, balanceJsonPath: "data.credit" };
    expect(classifyApiBalanceResponse("openai", 200, '{"data":{"credit":2}}', override)).toEqual({
      status: "available",
      numericBalance: { value: 2, unit: "credits" },
    });
    expect(
      classifyApiBalanceResponse("openai", 200, '{"data":{"credit":0}}', override).status,
    ).toBe("depleted");
    expect(
      classifyApiBalanceResponse("openai", 200, "{}", {
        ...override,
        balanceJsonPath: "__proto__.x",
      }).status,
    ).toBe("unchecked");
  });

  it("redacts API keys from diagnostic text", () => {
    expect(redactApiKey("Authorization: Bearer sk-secret-123 failed", "sk-secret-123")).toBe(
      "Authorization: Bearer [REDACTED] failed",
    );
  });

  it.effect("does not expose credentials in failures", () =>
    Effect.gen(function* () {
      const key = "super-secret-key";
      const failingClient = HttpClient.make((request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: new Error(key),
            }),
          }),
        ),
      );
      const balance = yield* probeApiBalance({ preset: "openai", apiKey: key }).pipe(
        Effect.provideService(HttpClient.HttpClient, failingClient),
      );
      expect(balance).toEqual({ status: "unchecked" });

      const modelsFailure = yield* fetchApiModels({ preset: "openai", apiKey: key }).pipe(
        Effect.provideService(HttpClient.HttpClient, failingClient),
        Effect.flip,
      );
      expect(modelsFailure.message).toBe("Unable to fetch API provider models.");
      expect(JSON.stringify(modelsFailure)).not.toContain(key);
    }),
  );

  it.effect("filters non-chat official OpenAI models while preserving chat and customModels", () =>
    Effect.gen(function* () {
      const client = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              JSON.stringify({
                data: [
                  { id: "text-embedding-3-small" },
                  { id: "whisper-1" },
                  { id: "tts-1" },
                  { id: "dall-e-3" },
                  { id: "gpt-image-1" },
                  { id: "gpt-4o-realtime-preview" },
                  { id: "gpt-4o-audio-preview" },
                  { id: "gpt-4o-transcribe" },
                  { id: "omni-moderation-latest" },
                  { id: "babbage-002" },
                  { id: "davinci-002" },
                  { id: "sora-2" },
                  { id: "gpt-4.1", display_name: "GPT-4.1" },
                  { id: "gpt-5.4" },
                  { id: "o3" },
                  { id: "o4-mini" },
                  { id: "codex-mini-latest" },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          ),
        ),
      );

      const officialModels = yield* fetchApiModels({
        preset: "openai",
        apiKey: "sk-test",
        customModels: ["my-custom-whisper-router"],
      }).pipe(Effect.provideService(HttpClient.HttpClient, client));

      expect(officialModels.map((model) => model.slug)).toEqual([
        "codex-mini-latest",
        "gpt-4.1",
        "gpt-5.4",
        "my-custom-whisper-router",
        "o3",
        "o4-mini",
      ]);

      const gatewayClient = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              JSON.stringify({
                data: [
                  { id: "deepseek/deepseek-r1" },
                  { id: "qwen-2.5-coder" },
                  { id: "gpt-image-1" },
                  { id: "openai/text-embedding-3-small" },
                  { id: "whisper-1" },
                  { id: "gpt-4o-realtime-preview" },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          ),
        ),
      );

      const gatewayModels = yield* fetchApiModels({
        preset: "openai",
        apiKey: "sk-gateway",
        baseUrl: "https://gateway.example/v1",
      }).pipe(Effect.provideService(HttpClient.HttpClient, gatewayClient));

      expect(gatewayModels.map((model) => model.slug)).toEqual([
        "deepseek/deepseek-r1",
        "qwen-2.5-coder",
      ]);
    }),
  );

  it.effect("fetches models and probes balances through HttpClient", () =>
    Effect.gen(function* () {
      const requests: Array<{ url: string; method: string; auth?: string | undefined }> = [];
      const client = HttpClient.make((request) => {
        requests.push({
          url: request.url,
          method: request.method,
          auth:
            request.headers.authorization ??
            request.headers["x-api-key"] ??
            request.headers["x-goog-api-key"],
        });
        if (request.url.endsWith("/models")) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  data: [{ id: "gpt-4o-mini" }, { id: "gpt-4.1", display_name: "GPT-4.1" }],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            ),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ data: { credit: 12.5 } }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      });

      const models = yield* fetchApiModels({
        preset: "openai",
        apiKey: "sk-test",
        customModels: ["my-custom-model"],
      }).pipe(Effect.provideService(HttpClient.HttpClient, client));

      expect(models).toEqual([
        { slug: "gpt-4.1", name: "GPT-4.1" },
        { slug: "gpt-4o-mini", name: "gpt-4o-mini" },
        { slug: "my-custom-model", name: "my-custom-model" },
      ]);

      const balance = yield* probeApiBalance({
        preset: "openai",
        apiKey: "sk-test",
        override: {
          mode: "get_json",
          url: "https://proxy.example/balance",
          balanceJsonPath: "data.credit",
        },
      }).pipe(Effect.provideService(HttpClient.HttpClient, client));

      expect(balance).toEqual({
        status: "available",
        numericBalance: { value: 12.5, unit: "credits" },
      });
      expect(requests).toEqual([
        { url: "https://api.openai.com/v1/models", method: "GET", auth: "Bearer sk-test" },
        { url: "https://proxy.example/balance", method: "GET", auth: "Bearer sk-test" },
      ]);
    }),
  );
});
