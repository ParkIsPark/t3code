import { expect, it } from "@effect/vitest";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ApiProviderSettings, ServerSettingsError } from "@t3tools/contracts/settings";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { describe } from "vite-plus/test";
import * as ServerSettingsModule from "../../serverSettings.ts";
import * as ProviderRegistry from "../ProviderRegistry.ts";
import * as ApiBalanceService from "./ApiBalanceService.ts";
import * as ApiModelCatalogCache from "./ApiModelCatalogCache.ts";

const INSTANCE_ID = ProviderInstanceId.make("api-openai-1");
const decodeApiSettings = Schema.decodeUnknownEffect(ApiProviderSettings);

const makeTestLayer = (input: {
  readonly providerInstances: ProviderInstanceConfigMap;
  readonly beforeWrite?: (
    settings: ServerSettingsModule.ServerSettingsService["Service"],
  ) => Effect.Effect<unknown, ServerSettingsError>;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
  readonly httpHandler: (
    request: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  ) => Response | Effect.Effect<Response>;
  readonly onSecretRead?: () => void;
  readonly resolvedSecret?: string;
  readonly providers?: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "models">>;
  readonly onRefreshInstance?: (instanceId: ProviderInstanceId) => void;
}) => {
  const { beforeWrite } = input;
  const settingsLayer = ServerSettingsModule.layerTest(
    { providerInstances: input.providerInstances },
    input.managedPolicy,
  );
  const secretResolverLayer = Layer.succeed(
    SecretResolver.SecretResolver,
    SecretResolver.SecretResolver.of({
      read: (references) =>
        Effect.sync(() => {
          input.onSecretRead?.();
          return references.map(() => input.resolvedSecret);
        }),
      label: (providerId) => Effect.succeed(providerId),
      invalidate: () => Effect.void,
    }),
  );
  const httpLayer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const response = input.httpHandler(request);
      return (Effect.isEffect(response) ? response : Effect.succeed(response)).pipe(
        Effect.map((value) => HttpClientResponse.fromWeb(request, value)),
      );
    }),
  );
  const providerRegistryLayer = input.onRefreshInstance
    ? Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed(input.providers ?? []),
        refreshInstance: (instanceId: ProviderInstanceId) =>
          Effect.sync(() => {
            input.onRefreshInstance!(instanceId);
            return [];
          }),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"])
    : Layer.empty;

  return ApiBalanceService.ApiBalanceServiceLive.pipe(
    Layer.provideMerge(ApiModelCatalogCache.layer),
    Layer.provideMerge(
      beforeWrite
        ? Layer.effect(
            ServerSettingsModule.ServerSettingsService,
            Effect.gen(function* () {
              const settings = yield* ServerSettingsModule.ServerSettingsService;
              return ServerSettingsModule.ServerSettingsService.of({
                ...settings,
                updateProviderInstance: (...args) =>
                  beforeWrite(settings).pipe(
                    Effect.andThen(settings.updateProviderInstance(...args)),
                  ),
              });
            }),
          ).pipe(Layer.provide(settingsLayer))
        : settingsLayer,
    ),
    Layer.provide(secretResolverLayer),
    Layer.provide(httpLayer),
    Layer.provide(providerRegistryLayer),
  );
};

describe("ApiBalanceService", () => {
  it.effect("lists configured api instances as unchecked and caches balance probes", () =>
    Effect.gen(function* () {
      let requestCount = 0;
      const layer = makeTestLayer({
        providerInstances: {
          [INSTANCE_ID]: {
            driver: ProviderDriverKind.make("api"),
            displayName: "OpenAI API",
            config: { preset: "openai", apiKey: "sk-live-key" },
          },
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
          },
        },
        httpHandler: () => {
          requestCount += 1;
          return new Response("{}", { status: 200 });
        },
      });

      yield* Effect.gen(function* () {
        const service = yield* ApiBalanceService.ApiBalanceService;
        const initial = yield* service.getBalances();
        expect(initial.balances).toHaveLength(1);
        expect(initial.balances[0]?.status).toBe("unchecked");
        expect(requestCount).toBe(0);

        const probed = yield* service.checkBalance({ instanceId: INSTANCE_ID });
        expect(probed.status).toBe("available");
        expect(requestCount).toBe(1);

        const cached = yield* service.checkBalance({ instanceId: INSTANCE_ID });
        expect(cached.status).toBe("available");
        expect(requestCount).toBe(1);

        const refreshed = yield* service.checkBalance({
          instanceId: INSTANCE_ID,
          forceRefresh: true,
        });
        expect(refreshed.status).toBe("available");
        expect(requestCount).toBe(2);

        const after = yield* service.getBalances();
        expect(after.balances[0]?.status).toBe("available");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "saves matched models without replacing secrets, then refreshes cache and registry",
    () =>
      Effect.gen(function* () {
        const refreshedInstances: Array<ProviderInstanceId> = [];
        const apiKey = { provider: "vault", reference: "op://vault/key" };
        const extraHeaders = [{ key: "X-Tenant", value: "tenant-a" }];
        const capabilities = {
          optionDescriptors: [{ id: "custom", label: "Custom", type: "boolean" }],
        } as const;
        const model = { slug: "claude-sonnet-4-5", name: "Sonnet", isCustom: false, capabilities };
        const layer = makeTestLayer({
          providerInstances: {
            [INSTANCE_ID]: {
              driver: ProviderDriverKind.make("api"),
              displayName: "My Claude",
              config: {
                preset: "anthropic",
                apiKey,
                extraHeaders,
                unknownField: "preserve",
                customModels: ["claude-custom"],
              },
            },
          },
          resolvedSecret: "sk-ant-test",
          providers: [
            {
              driver: ProviderDriverKind.make("api"),
              instanceId: ProviderInstanceId.make("other-api"),
              models: [
                {
                  ...model,
                  capabilities: {
                    optionDescriptors: [{ id: "wrong", label: "Other account", type: "boolean" }],
                  },
                },
              ],
            },
            {
              driver: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make("claudeAgent"),
              models: [model],
            },
          ],
          httpHandler: () =>
            new Response(
              JSON.stringify({
                data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" }],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          onRefreshInstance: (instanceId) => {
            refreshedInstances.push(instanceId);
          },
        });

        yield* Effect.gen(function* () {
          const service = yield* ApiBalanceService.ApiBalanceService;
          const result = yield* service.refreshModels({ instanceId: INSTANCE_ID });
          expect(result.instanceId).toBe(INSTANCE_ID);
          expect(result.models).toEqual([
            { slug: "claude-custom", name: "claude-custom" },
            { slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
          ]);
          expect(yield* service.getCachedModels(INSTANCE_ID)).toEqual(result.models);
          const settings = yield* ServerSettingsModule.ServerSettingsService;
          const saved = (yield* settings.getSettings).providerInstances[INSTANCE_ID];
          expect(saved).toMatchObject({
            displayName: "My Claude",
            config: {
              apiKey,
              extraHeaders,
              unknownField: "preserve",
              modelsFetched: true,
              customModels: [
                "claude-custom",
                { slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", capabilities },
              ],
            },
          });
          expect(JSON.stringify(saved)).not.toContain("sk-ant-test");
          expect(refreshedInstances).toEqual([INSTANCE_ID]);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("persists a first empty fetch and accepts an unchanged refresh", () =>
    Effect.gen(function* () {
      const layer = makeTestLayer({
        providerInstances: {
          [INSTANCE_ID]: { driver: ProviderDriverKind.make("api"), config: { apiKey: "sk-test" } },
        },
        httpHandler: () => Response.json({ data: [] }),
      });
      yield* Effect.gen(function* () {
        const service = yield* ApiBalanceService.ApiBalanceService;
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        yield* service.refreshModels({ instanceId: INSTANCE_ID });
        expect((yield* settings.getSettings).providerInstances[INSTANCE_ID]?.config).toMatchObject({
          modelsFetched: true,
          customModels: [],
        });
        expect((yield* service.refreshModels({ instanceId: INSTANCE_ID })).models).toEqual([]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("rejects a stale refresh when a concurrent edit wins the settings write lock", () =>
    Effect.gen(function* () {
      const driver = ProviderDriverKind.make("api");
      const config = { apiKey: "sk-test", modelsFetched: true, customModels: ["gpt-5-test"] };
      const edited = { ...config, customModels: [{ slug: "gpt-5-test", name: "User edit" }] };
      for (const id of ["gpt-5-new", "gpt-5-test"]) {
        const refreshed: ProviderInstanceId[] = [];
        const layer = makeTestLayer({
          providerInstances: { [INSTANCE_ID]: { driver, config } },
          beforeWrite: (settings) =>
            settings.updateProviderInstance({
              operation: "upsert",
              instanceId: INSTANCE_ID,
              instance: { driver, config: edited },
            }),
          httpHandler: () => Response.json({ data: [{ id }] }),
          onRefreshInstance: (instanceId) => refreshed.push(instanceId),
        });
        yield* Effect.gen(function* () {
          const service = yield* ApiBalanceService.ApiBalanceService;
          const error = yield* service.refreshModels({ instanceId: INSTANCE_ID }).pipe(Effect.flip);
          expect(error.detail).toBe("API provider settings changed. Refresh models again.");
          const settings = yield* ServerSettingsModule.ServerSettingsService;
          expect((yield* settings.getSettings).providerInstances[INSTANCE_ID]?.config).toEqual(
            edited,
          );
          expect(yield* service.getCachedModels(INSTANCE_ID)).toEqual([]);
          expect(refreshed).toEqual([]);
        }).pipe(Effect.provide(layer));
      }
    }),
  );

  it.effect("does not publish models when saving the provider fails", () =>
    Effect.gen(function* () {
      const writeError = new ServerSettingsError({ operation: "write-file", settingsPath: "test" });
      const refreshed: ProviderInstanceId[] = [];
      const layer = makeTestLayer({
        providerInstances: {
          [INSTANCE_ID]: { driver: ProviderDriverKind.make("api"), config: { apiKey: "sk-test" } },
        },
        beforeWrite: () => Effect.fail(writeError),
        httpHandler: () => Response.json({ data: [{ id: "gpt-5-test" }] }),
        onRefreshInstance: (id) => refreshed.push(id),
      });
      yield* Effect.gen(function* () {
        const service = yield* ApiBalanceService.ApiBalanceService;
        const error = yield* service.refreshModels({ instanceId: INSTANCE_ID }).pipe(Effect.flip);
        expect(error._tag).toBe("ApiProviderError");
        expect(error.cause).toBe(writeError);
        expect(yield* service.getCachedModels(INSTANCE_ID)).toEqual([]);
        expect(refreshed).toEqual([]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "prefers runtime depletion over cached probes until a successful recheck or key change",
    () =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("api");
        const config = { apiKey: "sk-current", preset: "openai" };
        let requests = 0;
        const layer = makeTestLayer({
          providerInstances: { [INSTANCE_ID]: { driver, config } },
          httpHandler: () => {
            requests++;
            return Response.json({});
          },
        });
        yield* Effect.gen(function* () {
          const service = yield* ApiBalanceService.ApiBalanceService;
          const cache = yield* ApiModelCatalogCache.ApiModelCatalogCache;
          const settings = yield* ServerSettingsModule.ServerSettingsService;
          const input = { instanceId: INSTANCE_ID };
          const fingerprint = ApiModelCatalogCache.apiProviderConfigFingerprint(
            yield* decodeApiSettings(config),
          );
          const probe = yield* service.checkBalance(input);
          const runtime = { fingerprint, checkedAt: probe.checkedAt, detail: "insufficient_quota" };
          yield* cache.recordDepletion(INSTANCE_ID, {
            ...runtime,
            checkedAt: "1969-12-31T23:59:59.000Z",
          });
          expect((yield* service.getBalances()).balances[0]?.status).toBe("available");
          yield* cache.recordDepletion(INSTANCE_ID, runtime);
          expect((yield* service.getBalances()).balances[0]).toMatchObject({
            status: "depleted",
            detail: runtime.detail,
            checkedAt: runtime.checkedAt,
          });
          expect((yield* service.checkBalance(input)).status).toBe("depleted");
          expect(requests).toBe(1);
          expect((yield* service.checkBalance({ ...input, forceRefresh: true })).status).toBe(
            "available",
          );
          expect(yield* cache.getDepletion(INSTANCE_ID, fingerprint)).toBeUndefined();
          expect((yield* service.getBalances()).balances[0]?.status).toBe("available");
          yield* cache.recordDepletion(INSTANCE_ID, runtime);
          yield* settings.updateProviderInstance({
            operation: "upsert",
            instanceId: INSTANCE_ID,
            instance: { driver, config: { ...config, apiKey: "sk-replacement" } },
          });
          expect((yield* service.getBalances()).balances[0]?.status).toBe("unchecked");
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("returns the new depletion when a turn fails during a successful recheck", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const config = { apiKey: "sk-current" };
      const layer = makeTestLayer({
        providerInstances: { [INSTANCE_ID]: { driver: ProviderDriverKind.make("api"), config } },
        httpHandler: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(Response.json({})),
          ),
      });
      yield* Effect.gen(function* () {
        const service = yield* ApiBalanceService.ApiBalanceService;
        const cache = yield* ApiModelCatalogCache.ApiModelCatalogCache;
        const fingerprint = ApiModelCatalogCache.apiProviderConfigFingerprint(
          yield* decodeApiSettings(config),
        );
        const checkedAt = DateTime.formatIso(yield* DateTime.now);
        yield* cache.recordDepletion(INSTANCE_ID, { fingerprint, checkedAt, detail: "first turn" });
        const pending = yield* service
          .checkBalance({ instanceId: INSTANCE_ID, forceRefresh: true })
          .pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* cache.recordDepletion(INSTANCE_ID, {
          fingerprint,
          checkedAt,
          detail: "second turn",
        });
        yield* Deferred.succeed(release, undefined);
        const result = yield* Fiber.join(pending);
        expect(result).toMatchObject({ status: "depleted", detail: "second turn" });
        expect((yield* service.getBalances()).balances).toEqual([result]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("keeps confirmed depletion through inconclusive and rate-limited probes", () =>
    Effect.gen(function* () {
      const config = { apiKey: "sk-current" };
      let status = 503;
      const layer = makeTestLayer({
        providerInstances: { [INSTANCE_ID]: { driver: ProviderDriverKind.make("api"), config } },
        httpHandler: () => Response.json({}, { status }),
      });
      yield* Effect.gen(function* () {
        const service = yield* ApiBalanceService.ApiBalanceService;
        const cache = yield* ApiModelCatalogCache.ApiModelCatalogCache;
        const fingerprint = ApiModelCatalogCache.apiProviderConfigFingerprint(
          yield* decodeApiSettings(config),
        );
        const record = { fingerprint, checkedAt: "1969-12-31T23:59:59.000Z" };
        yield* cache.recordDepletion(INSTANCE_ID, record);
        const input = { instanceId: INSTANCE_ID, forceRefresh: true };
        for (const code of [503, 429]) {
          status = code;
          expect((yield* service.checkBalance(input)).status).toBe("depleted");
          expect((yield* service.getBalances()).balances[0]?.status).toBe("depleted");
          expect(yield* cache.getDepletion(INSTANCE_ID, fingerprint)).toEqual(record);
        }
        status = 401;
        expect((yield* service.checkBalance(input)).status).toBe("invalid_key");
        expect(yield* cache.getDepletion(INSTANCE_ID, fingerprint)).toBeUndefined();
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("matches the driver's resolved fingerprint for referenced keys only when needed", () =>
    Effect.gen(function* () {
      const config = {
        preset: "anthropic",
        apiKey: { provider: "vault", reference: "op://vault/key" },
      };
      let reads = 0;
      let resolvedKey = "sk-resolved";
      const layer = makeTestLayer({
        providerInstances: { [INSTANCE_ID]: { driver: ProviderDriverKind.make("api"), config } },
        get resolvedSecret() {
          return resolvedKey;
        },
        onSecretRead: () => {
          reads++;
        },
        httpHandler: () => {
          throw new Error("unexpected probe");
        },
      });
      yield* Effect.gen(function* () {
        const service = yield* ApiBalanceService.ApiBalanceService;
        const cache = yield* ApiModelCatalogCache.ApiModelCatalogCache;
        expect((yield* service.getBalances()).balances[0]?.status).toBe("unchecked");
        expect(reads).toBe(0);
        const resolved = yield* decodeApiSettings({
          ...config,
          apiKey: "sk-resolved",
        });
        yield* cache.recordDepletion(INSTANCE_ID, {
          fingerprint: ApiModelCatalogCache.apiProviderConfigFingerprint(resolved),
          checkedAt: DateTime.formatIso(yield* DateTime.now),
        });
        expect((yield* service.getBalances()).balances[0]?.status).toBe("depleted");
        expect((yield* service.checkBalance({ instanceId: INSTANCE_ID })).status).toBe("depleted");
        yield* service.recordRuntimeDepletion(
          INSTANCE_ID,
          "Insufficient credit for " + resolvedKey,
        );
        expect((yield* service.getBalances()).balances[0]?.detail).toBe(
          "Insufficient credit for [REDACTED]",
        );
        resolvedKey = "sk-replaced";
        expect((yield* service.getBalances()).balances[0]?.status).toBe("unchecked");
        const previousFingerprint = ApiModelCatalogCache.apiProviderConfigFingerprint(resolved);
        const fingerprint = ApiModelCatalogCache.apiProviderConfigFingerprint({
          ...resolved,
          apiKey: resolvedKey,
        });
        const checkedAt = DateTime.formatIso(yield* DateTime.now);
        yield* cache.recordDepletion(INSTANCE_ID, {
          fingerprint,
          checkedAt,
          detail: "new session",
        });
        yield* cache.recordDepletion(INSTANCE_ID, {
          fingerprint: previousFingerprint,
          checkedAt,
          detail: "old session",
        });
        expect((yield* service.getBalances()).balances[0]?.detail).toBe("new session");
        yield* cache.clearDepletion(INSTANCE_ID, previousFingerprint);
        expect((yield* service.checkBalance({ instanceId: INSTANCE_ID })).detail).toBe(
          "new session",
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("redacts the API key and all header values before truncating runtime details", () =>
    Effect.gen(function* () {
      let requestCount = 0;
      const secretKey = "sk-secret-depletion-token";
      const layer = makeTestLayer({
        providerInstances: {
          [INSTANCE_ID]: {
            driver: ProviderDriverKind.make("api"),
            config: {
              preset: "openai",
              apiKey: secretKey,
              extraHeaders: [
                { key: "X-Auth", value: "private-header" },
                { key: "X-Tenant", value: "private-header-tenant" },
                { key: "X-Empty", value: "" },
              ],
            },
          },
        },
        httpHandler: () => {
          requestCount += 1;
          return new Response("{}", { status: 200 });
        },
      });

      yield* Effect.gen(function* () {
        const service = yield* ApiBalanceService.ApiBalanceService;
        yield* service.recordRuntimeDepletion(
          INSTANCE_ID,
          `Quota exceeded for key ${secretKey} private-header private-header-tenant`,
        );
        expect(requestCount).toBe(0);
        const balances = yield* service.getBalances();
        expect(balances.balances[0]?.status).toBe("depleted");
        expect(balances.balances[0]?.detail).toBe(
          "Quota exceeded for key [REDACTED] [REDACTED] [REDACTED]",
        );
        expect(balances.balances[0]?.detail).not.toContain(secretKey);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("reports invalid_key without network call when API key is missing", () =>
    Effect.gen(function* () {
      let requestCount = 0;
      const layer = makeTestLayer({
        providerInstances: {
          [INSTANCE_ID]: {
            driver: ProviderDriverKind.make("api"),
            config: { preset: "gemini", apiKey: "" },
          },
        },
        httpHandler: () => {
          requestCount += 1;
          return new Response("{}", { status: 200 });
        },
      });

      yield* Effect.gen(function* () {
        const service = yield* ApiBalanceService.ApiBalanceService;
        const result = yield* service.checkBalance({ instanceId: INSTANCE_ID });
        expect(result.status).toBe("invalid_key");
        expect(result.detail).toBe("No API key configured.");
        expect(requestCount).toBe(0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "enforces managed policy disallowed api driver with zero secret reads and zero HTTP calls",
    () =>
      Effect.gen(function* () {
        let httpCalls = 0;
        let secretReads = 0;
        const layer = makeTestLayer({
          providerInstances: {
            [INSTANCE_ID]: {
              driver: ProviderDriverKind.make("api"),
              config: {
                preset: "openai",
                apiKey: { provider: "vault" as never, reference: "op://vault/key" },
              },
            },
          },
          managedPolicy: {
            organization: "Example Corp",
            lockedSettings: [],
            limits: {
              providers: {
                allowedDrivers: [ProviderDriverKind.make("claudeAgent")],
              },
            },
          },
          httpHandler: () => {
            httpCalls += 1;
            return new Response("{}", { status: 200 });
          },
          onSecretRead: () => {
            secretReads += 1;
          },
        });

        yield* Effect.gen(function* () {
          const service = yield* ApiBalanceService.ApiBalanceService;
          expect(yield* service.getBalances()).toEqual({ balances: [] });

          const balanceError = yield* service
            .checkBalance({ instanceId: INSTANCE_ID })
            .pipe(Effect.flip);
          expect(balanceError._tag).toBe("ApiProviderError");
          expect(balanceError.detail).toContain("Example Corp");

          const modelsError = yield* service
            .refreshModels({ instanceId: INSTANCE_ID })
            .pipe(Effect.flip);
          expect(modelsError._tag).toBe("ApiProviderError");
          expect(modelsError.detail).toContain("Example Corp");

          expect(httpCalls).toBe(0);
          expect(secretReads).toBe(0);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("invalidates cached balances and cached models when config fingerprint changes", () =>
    Effect.gen(function* () {
      let balanceCalls = 0;
      const layer = makeTestLayer({
        providerInstances: {
          [INSTANCE_ID]: {
            driver: ProviderDriverKind.make("api"),
            config: {
              preset: "openai",
              apiKey: "sk-key-1",
              baseUrl: "https://gateway-a.example/v1",
              extraHeaders: [{ key: "X-Tenant", value: "tenant-a" }],
            },
          },
        },
        httpHandler: (request) => {
          if (request.url.endsWith("/models")) {
            return new Response(JSON.stringify({ data: [{ id: "gpt-4.1" }] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          balanceCalls += 1;
          return new Response("{}", { status: 200 });
        },
      });

      yield* Effect.gen(function* () {
        const service = yield* ApiBalanceService.ApiBalanceService;
        expect((yield* service.checkBalance({ instanceId: INSTANCE_ID })).status).toBe("available");
        expect(balanceCalls).toBe(1);
        yield* service.refreshModels({ instanceId: INSTANCE_ID });
        expect(yield* service.getCachedModels(INSTANCE_ID)).toEqual([
          { slug: "gpt-4.1", name: "gpt-4.1" },
        ]);

        // Update baseUrl -> cached balance resets to unchecked and cached models invalidate.
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const gatewayConfig = {
          preset: "openai",
          apiKey: "sk-key-1",
          baseUrl: "https://gateway-b.example/v1",
          extraHeaders: [{ key: "X-Tenant", value: "tenant-a" }],
        };
        yield* settings.updateProviderInstance({
          operation: "upsert",
          instanceId: INSTANCE_ID,
          instance: { driver: ProviderDriverKind.make("api"), config: gatewayConfig },
        });
        expect((yield* service.getBalances()).balances[0]?.status).toBe("unchecked");
        expect(yield* service.getCachedModels(INSTANCE_ID)).toEqual([]);

        // checkBalance without forceRefresh re-probes because fingerprint changed.
        expect((yield* service.checkBalance({ instanceId: INSTANCE_ID })).status).toBe("available");
        expect(balanceCalls).toBe(2);

        // Changing extraHeaders also invalidates cached balance.
        yield* settings.updateProviderInstance({
          operation: "upsert",
          instanceId: INSTANCE_ID,
          instance: {
            driver: ProviderDriverKind.make("api"),
            config: { ...gatewayConfig, extraHeaders: [{ key: "X-Tenant", value: "tenant-b" }] },
          },
        });
        expect((yield* service.getBalances()).balances[0]?.status).toBe("unchecked");
      }).pipe(Effect.provide(layer));
    }),
  );
});
