import type { ApiProviderPreset } from "@t3tools/contracts/apiProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { SECRET_REDACTED } from "../../settingsSecrets.ts";
import { API_PRESETS } from "./apiPresets.ts";

const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.String));
const encodeJsonStringArray = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const EXCLUDED_CREDENTIAL_ENV_KEYS = new Set([
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GEMINI_BASE_URL",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_OAUTH_ACCESS_TOKEN",
  "CLOUDSDK_AUTH_ACCESS_TOKEN",
  "T3CODE_CODEX_LAUNCH_ARGS",
]);

export function isExcludedApiCredentialEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  return (
    EXCLUDED_CREDENTIAL_ENV_KEYS.has(upper) ||
    upper.startsWith("T3_API_CRED_") ||
    upper.startsWith("T3_API_HDR_")
  );
}

export function scrubApiCredentialEnvironment(
  environment: NodeJS.ProcessEnv | undefined,
): NodeJS.ProcessEnv {
  const cleaned: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(environment ?? {})) {
    if (!isExcludedApiCredentialEnvKey(key)) cleaned[key] = value;
  }
  return cleaned;
}

function sanitizeApiExtraHeaders(
  extraHeaders: ReadonlyArray<{ readonly key: string; readonly value: string }> | undefined,
): ReadonlyArray<{ readonly key: string; readonly value: string }> {
  const byLowerKey = new Map<string, { readonly key: string; readonly value: string }>();
  for (const entry of extraHeaders ?? []) {
    const key = entry.key.replaceAll(/[\r\n]/g, "").trim();
    const value = entry.value.replaceAll(/[\r\n]/g, "").trim();
    if (!key || !value || value === SECRET_REDACTED || /[:\s]/.test(key)) continue;
    byLowerKey.set(key.toLowerCase(), { key, value });
  }
  return [...byLowerKey.values()];
}

const quoteCliArg = (value: string) => `"${value.replace(/["\\$`]/g, "\\$&")}"`;

/** Formats argv tokens so `tokenizeCliArgs` reconstructs each argument verbatim, including TOML quotes. */
export function formatCliArgs(args: ReadonlyArray<string>): string {
  return args
    .map((arg) => (/[\s"'\\$`]/.test(arg) || arg.length === 0 ? quoteCliArg(arg) : arg))
    .join(" ");
}

export interface ApiIsolatedExecResult {
  readonly home: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly args: ReadonlyArray<string>;
  readonly envKey?: string;
  readonly headerEnvEntries?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

export const makeApiIsolatedExec = Effect.fn("ApiIsolatedExec.make")(function* (input: {
  readonly stateDir: string;
  readonly instanceId: string;
  readonly preset: ApiProviderPreset;
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly extraHeaders?:
    | ReadonlyArray<{ readonly key: string; readonly value: string }>
    | undefined;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}): Effect.fn.Return<ApiIsolatedExecResult, never, Path.Path | SecureRandom.SecureRandom> {
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const instanceDirectory = path.join(
    input.stateDir,
    "api-providers",
    Buffer.from(input.instanceId).toString("base64url"),
  );
  const environment = scrubApiCredentialEnvironment(input.environment);
  const trimmedBaseUrl = input.baseUrl?.trim() || undefined;
  const sanitizedHeaders = sanitizeApiExtraHeaders(input.extraHeaders);

  if (input.preset === "anthropic") {
    const home = path.join(instanceDirectory, "claude-home");
    const customHeaders =
      sanitizedHeaders.length > 0
        ? sanitizedHeaders.map(({ key, value }) => `${key}: ${value}`).join("\n")
        : undefined;
    return {
      home,
      environment: {
        ...environment,
        CLAUDE_CONFIG_DIR: home,
        ANTHROPIC_API_KEY: input.apiKey,
        CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
        ...(trimmedBaseUrl ? { ANTHROPIC_BASE_URL: trimmedBaseUrl } : {}),
        ...(customHeaders ? { ANTHROPIC_CUSTOM_HEADERS: customHeaders } : {}),
      },
      args: ["--bare"],
      ...(customHeaders
        ? { headerEnvEntries: [{ name: "ANTHROPIC_CUSTOM_HEADERS", value: customHeaders }] }
        : {}),
    };
  }
  if (input.preset === "gemini") {
    const home = path.join(instanceDirectory, "antigravity-home");
    return {
      home,
      environment: {
        ...environment,
        GEMINI_API_KEY: input.apiKey,
        ...(trimmedBaseUrl ? { GOOGLE_GEMINI_BASE_URL: trimmedBaseUrl } : {}),
      },
      args: [],
    };
  }
  const home = path.join(instanceDirectory, "codex-home");
  const uuid = yield* random.uuidV4().pipe(Effect.orDie);
  const envKey = `T3_API_CRED_${uuid.replaceAll("-", "_")}`;
  const headerBindings: Array<{
    readonly headerKey: string;
    readonly envKey: string;
    readonly value: string;
  }> = [];
  for (const header of sanitizedHeaders) {
    const hdrUuid = yield* random.uuidV4().pipe(Effect.orDie);
    headerBindings.push({
      headerKey: header.key,
      envKey: `T3_API_HDR_${hdrUuid.replaceAll("-", "_")}`,
      value: header.value,
    });
  }
  const excludedEnvVars = [
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    envKey,
    ...headerBindings.map((binding) => binding.envKey),
  ];
  const values = [
    `model_provider=${encodeJsonString("t3_api")}`,
    `model_providers.t3_api.name=${encodeJsonString("T3 API")}`,
    `model_providers.t3_api.base_url=${encodeJsonString(trimmedBaseUrl || API_PRESETS.openai.baseUrl)}`,
    `model_providers.t3_api.wire_api=${encodeJsonString("responses")}`,
    `model_providers.t3_api.env_key=${encodeJsonString(envKey)}`,
    "model_providers.t3_api.requires_openai_auth=false",
    ...(headerBindings.length > 0
      ? [
          `model_providers.t3_api.env_http_headers={${headerBindings
            .map(
              (binding) =>
                `${encodeJsonString(binding.headerKey)}=${encodeJsonString(binding.envKey)}`,
            )
            .join(",")}}`,
        ]
      : []),
    `shell_environment_policy.exclude=${encodeJsonStringArray(excludedEnvVars)}`,
  ];
  const headerEnv: NodeJS.ProcessEnv = Object.fromEntries(
    headerBindings.map((binding) => [binding.envKey, binding.value]),
  );
  return {
    home,
    environment: { ...environment, CODEX_HOME: home, [envKey]: input.apiKey, ...headerEnv },
    args: values.flatMap((value) => ["-c", value]),
    envKey,
    ...(headerBindings.length > 0
      ? {
          headerEnvEntries: headerBindings.map((binding) => ({
            name: binding.envKey,
            value: binding.value,
          })),
        }
      : {}),
  };
});
