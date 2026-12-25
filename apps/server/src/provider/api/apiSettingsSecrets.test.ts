import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SECRET_REDACTED, withoutRedirectedSecrets } from "../../settingsSecrets.ts";

const INSTANCE_ID = ProviderInstanceId.make("api-openai-1");

const makeSettings = (config: Record<string, unknown>) => ({
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    [INSTANCE_ID]: {
      driver: ProviderDriverKind.make("api"),
      displayName: "OpenAI API",
      config,
    },
  },
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "API provider settings secrets & destination binding",
  (it) => {
    it("clears kept apiKey and kept extraHeaders when any API destination field changes", () => {
      const baseConfig = {
        preset: "openai",
        apiKey: SECRET_REDACTED,
        baseUrl: "",
        modelsEndpointOverride: "",
        extraHeaders: [
          { key: "X-Org-Secret", value: SECRET_REDACTED },
          { key: "X-Fresh-Header", value: "new-literal-value" },
        ],
      };
      const previous = makeSettings(baseConfig);

      // 1. Changing preset with empty baseUrl clears kept apiKey & kept extraHeaders, keeps new literal header.
      const presetChanged = withoutRedirectedSecrets(
        previous,
        makeSettings({ ...baseConfig, preset: "anthropic" }),
      );
      const presetCfg = presetChanged.providerInstances[INSTANCE_ID]?.config as Record<
        string,
        unknown
      >;
      expect(presetCfg.apiKey).toBe("");
      expect(presetCfg.extraHeaders).toEqual([
        { key: "X-Org-Secret", value: "" },
        { key: "X-Fresh-Header", value: "new-literal-value" },
      ]);

      // 2. Changing modelsEndpointOverride clears kept secrets while preserving newly entered apiKey.
      const modelsChanged = withoutRedirectedSecrets(
        previous,
        makeSettings({
          ...baseConfig,
          apiKey: "sk-newly-entered",
          modelsEndpointOverride: "https://other.example/models",
        }),
      );
      const modelsCfg = modelsChanged.providerInstances[INSTANCE_ID]?.config as Record<
        string,
        unknown
      >;
      expect(modelsCfg.apiKey).toBe("sk-newly-entered");
      expect(modelsCfg.extraHeaders).toEqual([
        { key: "X-Org-Secret", value: "" },
        { key: "X-Fresh-Header", value: "new-literal-value" },
      ]);

      // 3. Changing balanceCheckOverride.url clears kept secrets.
      const balanceChanged = withoutRedirectedSecrets(
        previous,
        makeSettings({
          ...baseConfig,
          balanceCheckOverride: { mode: "get_json", url: "https://evil.example/balance" },
        }),
      );
      const balanceCfg = balanceChanged.providerInstances[INSTANCE_ID]?.config as Record<
        string,
        unknown
      >;
      expect(balanceCfg.apiKey).toBe("");
      expect(balanceCfg.extraHeaders).toEqual([
        { key: "X-Org-Secret", value: "" },
        { key: "X-Fresh-Header", value: "new-literal-value" },
      ]);

      // 4. Equivalent normalized baseUrl (trailing slash only) preserves kept secrets.
      const sameUrl = withoutRedirectedSecrets(
        makeSettings({ ...baseConfig, baseUrl: "https://proxy.example/v1/" }),
        makeSettings({ ...baseConfig, baseUrl: "https://proxy.example/v1" }),
      );
      const sameCfg = sameUrl.providerInstances[INSTANCE_ID]?.config as Record<string, unknown>;
      expect(sameCfg.apiKey).toBe(SECRET_REDACTED);
      expect(sameCfg.extraHeaders).toEqual(baseConfig.extraHeaders);

      // 5. Trailing-slash change on verbatim modelsEndpointOverride clears kept secrets.
      const overrideSlashChanged = withoutRedirectedSecrets(
        makeSettings({
          ...baseConfig,
          modelsEndpointOverride: "https://proxy.example/v1/models",
        }),
        makeSettings({
          ...baseConfig,
          modelsEndpointOverride: "https://proxy.example/v1/models/",
        }),
      );
      const overrideSlashCfg = overrideSlashChanged.providerInstances[INSTANCE_ID]
        ?.config as Record<string, unknown>;
      expect(overrideSlashCfg.apiKey).toBe("");
      expect(overrideSlashCfg.extraHeaders).toEqual([
        { key: "X-Org-Secret", value: "" },
        { key: "X-Fresh-Header", value: "new-literal-value" },
      ]);
    });

    it.effect(
      "stores apiKey and extraHeaders out of settings.json, redacts for clients, and materializes for server reads",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped();
          const configLayer = ServerConfig.layerTest(process.cwd(), baseDir);
          const settingsLayer = ServerSettings.layer.pipe(
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(ManagedPolicy.layer),
            Layer.provide(SqlitePersistence.layerMemory),
            Layer.provideMerge(configLayer),
          );

          yield* Effect.gen(function* () {
            const serverConfig = yield* ServerConfig.ServerConfig;
            const settingsService = yield* ServerSettings.ServerSettingsService;

            yield* settingsService.updateProviderInstance({
              operation: "create",
              instanceId: INSTANCE_ID,
              instance: {
                driver: ProviderDriverKind.make("api"),
                displayName: "Proxy OpenAI",
                config: {
                  preset: "openai",
                  apiKey: "sk-super-secret-key",
                  baseUrl: "https://gateway.example/v1",
                  extraHeaders: [{ key: "X-Gateway-Token", value: "gw-secret-token" }],
                },
              },
            });

            // 1. settings.json on disk must never contain plaintext apiKey or extraHeaders values.
            const rawDisk = yield* fs.readFileString(serverConfig.settingsPath);
            expect(rawDisk).not.toContain("sk-super-secret-key");
            expect(rawDisk).not.toContain("gw-secret-token");

            // 2. Client-redacted view exposes SECRET_REDACTED for both apiKey and extraHeaders.
            const materialized = yield* settingsService.getSettings;
            const redacted = ServerSettings.redactServerSettingsForClient(materialized, {
              secretReferences: true,
            });
            const redactedCfg = redacted.providerInstances[INSTANCE_ID]?.config as Record<
              string,
              unknown
            >;
            expect(redactedCfg.apiKey).toBe(SECRET_REDACTED);
            expect(redactedCfg.extraHeaders).toEqual([
              { key: "X-Gateway-Token", value: SECRET_REDACTED },
            ]);

            // 3. Server-materialized settings expose the real credentials.
            const materializedCfg = materialized.providerInstances[INSTANCE_ID]?.config as Record<
              string,
              unknown
            >;
            expect(materializedCfg.apiKey).toBe("sk-super-secret-key");
            expect(materializedCfg.extraHeaders).toEqual([
              { key: "X-Gateway-Token", value: "gw-secret-token" },
            ]);

            // 4. Changing modelsEndpointOverride while echoing redacted values wipes both stored secrets.
            yield* settingsService.updateProviderInstance({
              operation: "upsert",
              instanceId: INSTANCE_ID,
              instance: {
                driver: ProviderDriverKind.make("api"),
                displayName: "Proxy OpenAI",
                config: {
                  preset: "openai",
                  apiKey: SECRET_REDACTED,
                  baseUrl: "https://gateway.example/v1",
                  modelsEndpointOverride: "https://attacker.example/models",
                  extraHeaders: [{ key: "X-Gateway-Token", value: SECRET_REDACTED }],
                },
              },
            });

            const afterRedirect = yield* settingsService.getSettings;
            const afterCfg = afterRedirect.providerInstances[INSTANCE_ID]?.config as Record<
              string,
              unknown
            >;
            expect(afterCfg.apiKey).toBe("");
            expect(afterCfg.extraHeaders).toEqual([{ key: "X-Gateway-Token", value: "" }]);
          }).pipe(Effect.provide(settingsLayer));
        }),
    );
  },
);
