import { assert, it } from "@effect/vitest";
import { PtsResourceSnapshot } from "@t3tools/contracts/pts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Host from "../resourceTelemetry/HostResources.ts";
import * as Policy from "./ProjectRuntimePolicy.ts";
import * as Bus from "./PtsAgentBusService.ts";
import * as Gpu from "./PtsGpuTelemetry.ts";
import * as Resources from "./PtsResourceService.ts";
import * as Settings from "./PtsSettingsService.ts";

const isSnapshot = Schema.is(PtsResourceSnapshot);

it.effect(
  "observes by default, blocks only projected RAM, and shares the latest 20 decisions with snapshots",
  () => {
    let vram = 95;
    let lists = 0;
    const layer = Resources.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Host.HostResources, {
            read: Effect.succeed({
              sampledAt: 0,
              cpuCount: 8,
              cpuUtilization: 0.95,
              totalMemoryBytes: 8192 * 1024 * 1024,
              availableMemoryBytes: 2048 * 1024 * 1024,
            }),
            readPressure: Effect.succeed(CALM_HOST_PRESSURE),
            pressure: Stream.empty,
          }),
          Layer.succeed(Gpu.PtsGpuTelemetry, {
            read: () =>
              Effect.sync(() => ({
                available: true,
                reason: null,
                gpus: [],
                totalVramUsedMb: vram,
                totalVramMb: 100,
                vramPercent: vram,
                processes: [],
              })),
          }),
          Bus.layer.pipe(
            Layer.provide(
              Layer.succeed(Bus.PtsAgentBusTransport, {
                resolve: Effect.sync(() => {
                  lists++;
                  return "offline" as const;
                }),
              }),
            ),
          ),
        ),
      ),
      Layer.provideMerge(Settings.layer),
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "pts-budget-" })),
      Layer.provide(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const check = yield* Policy.CheckSessionResourceBudget;
      const settings = yield* Settings.PtsSettingsService;
      const service = yield* Resources.PtsResourceService;
      const input = { threadId: null, driver: "test", model: "cloud" };
      const observed = yield* check(input);
      assert.isTrue(observed.allowed);
      assert.lengthOf(observed.warnings, 2);
      yield* settings.patch({ resources: { enforcementMode: "block" } });
      assert.isFalse((yield* check(input)).allowed);
      assert.equal(lists, 0);
      const snapshot = yield* service.getSnapshot();
      assert.isTrue(isSnapshot(snapshot));
      assert.equal(snapshot.host.ramUsedMb, 6144);
      assert.equal(snapshot.budget.cpuStatus, "exceeded");
      assert.equal(snapshot.budget.vramStatus, "exceeded");
      assert.equal(snapshot.budget.projectedNewSessionRamPercent, 87.5);
      assert.isTrue(snapshot.budget.wouldBlockNewSession);
      assert.equal(snapshot.locks.status, "offline");
      assert.deepEqual(
        snapshot.recentDecisions.map((d) => d.outcome),
        ["blocked", "warned"],
      );
      yield* settings.patch({
        resources: { enforcementMode: "block", estimatedSessionRamMb: 512 },
      });
      assert.isTrue((yield* check(input)).allowed);
      assert.equal((yield* service.getSnapshot()).recentDecisions[0]?.outcome, "warned");
      vram = 90;
      for (let i = 0; i < 21; i++) yield* check({ ...input, model: String(i) });
      const recent = (yield* service.getSnapshot()).recentDecisions;
      assert.lengthOf(recent, 20);
      assert.equal(recent[0]?.model, "20");
      assert.equal(recent[0]?.outcome, "allowed");
      assert.equal(recent.at(-1)?.model, "1");
    }).pipe(Effect.provide(layer));
  },
);
