import { assert, it } from "@effect/vitest";
import { PtsResourceSnapshot } from "@t3tools/contracts/pts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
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
    let probes = 0;
    let freshProbes = 0;
    let available = 2048;
    let online = false;
    const resource = "build:test";
    let holder: string | undefined;
    const endpoint = {
      pid: 77,
      request: (method: string, params: Record<string, unknown>) => {
        if (method === "probe") return Promise.resolve({ pid: 77 });
        if (method === "acquire") {
          holder = String(params.me);
          return Promise.resolve({ granted: true });
        }
        if (method === "release") {
          holder = undefined;
          return Promise.resolve({ released: true });
        }
        return Promise.resolve({
          locks: holder
            ? [{ resource, holder: { address: holder, name: "server", note: "" }, queue: [] }]
            : [],
        });
      },
    };
    const gpuSample = () => ({
      available: true,
      reason: null,
      gpus: [],
      totalVramUsedMb: vram,
      totalVramMb: 100,
      vramPercent: vram,
      processes: [],
    });
    const layer = Resources.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(Host.HostResources, {
            read: Effect.succeed({
              sampledAt: 0,
              cpuCount: 8,
              cpuUtilization: 0.95,
              totalMemoryBytes: 8192 * 1024 * 1024,
              availableMemoryBytes: 2048 * 1024 * 1024,
            }),
            readMemory: Effect.sync(() => ({
              totalMemoryBytes: 8192 * 1024 * 1024,
              availableMemoryBytes: available * 1024 * 1024,
            })),
            readPressure: Effect.succeed(CALM_HOST_PRESSURE),
            pressure: Stream.empty,
          }),
          Layer.succeed(Gpu.PtsGpuTelemetry, {
            read: () =>
              Effect.sync(() => {
                probes++;
                return gpuSample();
              }),
            readFresh: () =>
              Effect.sync(() => {
                freshProbes++;
                return gpuSample();
              }),
          }),
          Bus.layer.pipe(
            Layer.provide(Bus.layerIdentity),
            Layer.provide(
              Layer.succeed(Bus.PtsAgentBusTransport, {
                resolve: Effect.sync(() => {
                  lists++;
                  return online ? endpoint : ("offline" as const);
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
      yield* observed.release ?? Effect.void;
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
      const concurrent = yield* Effect.all([check(input), check(input)], { concurrency: 2 });
      assert.lengthOf(
        concurrent.filter((result) => result.allowed),
        1,
      );
      const [blocked, first] = (yield* service.getSnapshot()).recentDecisions;
      assert.equal(blocked?.outcome, "blocked");
      assert.equal(blocked?.projectedRamPercent, 87.5);
      assert.equal(first?.projectedRamPercent, 81.25);
      assert.isNull(first?.projectedVramPercent);
      for (const result of concurrent) yield* result.release ?? Effect.void;
      const again = yield* check(input);
      assert.isTrue(again.allowed);
      assert.equal((yield* service.getSnapshot()).recentDecisions[0]?.outcome, "warned");
      yield* again.settle!;
      assert.isFalse((yield* check(input)).allowed);
      yield* TestClock.adjust("3 seconds");
      available = 1024;
      assert.isFalse((yield* check(input)).allowed);
      available = 2048;
      const after = yield* check(input);
      assert.isTrue(after.allowed);
      yield* after.release!;
      vram = 60;
      assert.isFalse((yield* service.checkLocalModelBudget(31)).allowed);
      assert.equal((yield* service.getSnapshot()).recentDecisions[0]?.projectedVramPercent, 91);
      assert.isTrue((yield* service.checkLocalModelBudget(30)).allowed);
      vram = 95;
      assert.isTrue((yield* service.checkLocalModelBudget(0)).allowed);
      assert.equal(freshProbes, 3);
      const before = [lists, probes];
      yield* service.getLockSummary();
      yield* service.getLockSummary();
      assert.deepEqual([lists, probes], [before[0]! + 1, before[1]]);
      yield* TestClock.adjust("5 seconds");
      yield* service.getLockSummary();
      assert.deepEqual([lists, probes], [before[0]! + 2, before[1]]);
      assert.isFalse((yield* service.getLockSummary()).overBudget);
      yield* settings.patch({ resources: { maxRamPercent: 80 } });
      assert.isTrue((yield* service.getLockSummary()).overBudget);
      assert.deepEqual([lists, probes], [before[0]! + 3, before[1]]);
      yield* settings.patch({ resources: { maxRamPercent: 85 } });
      const bus = yield* Bus.PtsAgentBusService;
      online = true;
      yield* bus.acquireLock({ resource, note: "test" });
      assert.deepEqual((yield* service.getLockSummary()).lockResources, [resource]);
      yield* bus.releaseLock({ resource });
      assert.equal((yield* service.getLockSummary()).activeLockCount, 0);
      yield* bus.acquireLock({ resource, note: "test" });
      assert.equal((yield* service.getLockSummary()).activeLockCount, 1);
      yield* bus.requestForceRelease({ resource });
      assert.equal((yield* service.getLockSummary()).activeLockCount, 0);
      assert.equal(probes, before[1]);
      assert.equal(freshProbes, 3);
      vram = 90;
      for (let i = 0; i < 21; i++) {
        const result = yield* check({ ...input, model: String(i) });
        yield* result.release ?? Effect.void;
      }
      const recent = (yield* service.getSnapshot()).recentDecisions;
      assert.lengthOf(recent, 20);
      assert.equal(recent[0]?.model, "20");
      assert.equal(recent[0]?.outcome, "allowed");
      assert.equal(recent.at(-1)?.model, "1");
    }).pipe(Effect.provide(layer));
  },
);
