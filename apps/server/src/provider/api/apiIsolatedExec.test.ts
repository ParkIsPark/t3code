import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { SECRET_REDACTED } from "../../settingsSecrets.ts";
import { formatCliArgs, makeApiIsolatedExec } from "./apiIsolatedExec.ts";

const common = {
  stateDir: "/state",
  instanceId: "instance",
  apiKey: "new-key",
  environment: {
    OPENAI_API_KEY: "old",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth",
    ANTHROPIC_CUSTOM_HEADERS: "Old: header",
    T3_API_HDR_STALE: "stale-secret",
    google_api_key: "old-google",
    T3CODE_CODEX_LAUNCH_ARGS: "--strict-config",
  },
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "isolated API execution configuration",
  (it) => {
    it.effect(
      "isolates Claude configuration, clears inherited credentials, and forwards extraHeaders",
      () =>
        Effect.gen(function* () {
          const result = yield* makeApiIsolatedExec({
            ...common,
            preset: "anthropic",
            baseUrl: "https://proxy.example/anthropic",
            extraHeaders: [
              { key: "X-Org\r\nInjected", value: "org-secret\r\nline2" },
              { key: "X-Empty", value: "" },
              { key: "X-Redacted", value: SECRET_REDACTED },
            ],
          });
          expect(result.environment.CLAUDE_CONFIG_DIR).toBe(result.home);
          expect(result.home).toContain("claude-home");
          expect(result.environment.ANTHROPIC_API_KEY).toBe("new-key");
          expect(result.environment.ANTHROPIC_BASE_URL).toBe("https://proxy.example/anthropic");
          expect(result.environment.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe("1");
          expect(result.environment.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
          expect(result.environment.T3_API_HDR_STALE).toBeUndefined();
          expect(result.environment.ANTHROPIC_CUSTOM_HEADERS).toBe(
            "X-OrgInjected: org-secretline2",
          );
          expect(result.headerEnvEntries).toEqual([
            { name: "ANTHROPIC_CUSTOM_HEADERS", value: "X-OrgInjected: org-secretline2" },
          ]);
          expect(result.args).toContain("--bare");
        }),
    );

    it.effect(
      "sets ephemeral Codex key and env_http_headers excluded from shell environments without secrets in argv",
      () =>
        Effect.gen(function* () {
          const headerSecret = "super-secret-gateway-token";
          const result = yield* makeApiIsolatedExec({
            ...common,
            preset: "openai",
            extraHeaders: [
              { key: "X-Gateway-Auth", value: headerSecret },
              { key: "X-Skip-Redacted", value: SECRET_REDACTED },
            ],
          });
          const second = yield* makeApiIsolatedExec({ ...common, preset: "openai" });
          expect(result.environment.CODEX_HOME).toBe(result.home);
          expect(result.environment.OPENAI_API_KEY).toBeUndefined();
          expect(result.environment.T3CODE_CODEX_LAUNCH_ARGS).toBeUndefined();
          expect(result.environment.T3_API_HDR_STALE).toBeUndefined();
          expect(result.envKey).toMatch(/^T3_API_CRED_/);
          expect(result.environment[result.envKey!]).toBe("new-key");
          expect(result.headerEnvEntries).toHaveLength(1);
          const hdrEnvKey = result.headerEnvEntries![0]!.name;
          expect(hdrEnvKey).toMatch(/^T3_API_HDR_/);
          expect(result.environment[hdrEnvKey]).toBe(headerSecret);

          const joinedArgs = result.args.join(" ");
          expect(joinedArgs).toContain('model_providers.t3_api.name="T3 API"');
          expect(joinedArgs).toContain(result.envKey);
          expect(joinedArgs).toContain("model_providers.t3_api.env_http_headers=");
          expect(joinedArgs).toContain(`"X-Gateway-Auth"="${hdrEnvKey}"`);
          expect(joinedArgs).toContain("shell_environment_policy.exclude");
          expect(joinedArgs).toContain(hdrEnvKey);
          expect(joinedArgs).not.toContain(headerSecret);
          expect(joinedArgs).not.toContain("new-key");
          expect(second.envKey).not.toBe(result.envKey);
          expect(tokenizeCliArgs(formatCliArgs(result.args))).toEqual(result.args);
        }),
    );

    it.effect("uses a separate Gemini profile without inherited Google credentials", () =>
      Effect.gen(function* () {
        const result = yield* makeApiIsolatedExec({
          ...common,
          preset: "gemini",
          baseUrl: "https://proxy.example/gemini",
        });
        expect(result.home).toContain("antigravity-home");
        expect(result.environment.GEMINI_API_KEY).toBe("new-key");
        expect(result.environment.GOOGLE_GEMINI_BASE_URL).toBe("https://proxy.example/gemini");
        expect(result.environment.google_api_key).toBeUndefined();
      }),
    );
  },
);
