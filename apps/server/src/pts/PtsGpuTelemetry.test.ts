import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Gpu from "./PtsGpuTelemetry.ts";

it.effect("shares a five-second GPU sample and handles unsupported process memory", () =>
  Effect.gen(function* () {
    let calls = 0;
    yield* Effect.gen(function* () {
      const gpu = yield* Gpu.PtsGpuTelemetry;
      const [a, b] = yield* Effect.all([gpu.read(), gpu.read()], { concurrency: 2 });
      assert.equal(a, b);
      assert.equal(a.totalVramUsedMb, 6144);
      assert.equal(a.totalVramMb, 12288);
      assert.equal(a.vramPercent, 50);
      assert.equal(a.gpus[1]?.temperatureC, null);
      assert.deepEqual(a.processes, [
        { pid: 42, name: "app, helper.exe", vramUsedMb: null },
        { pid: 43, name: "other", vramUsedMb: 256 },
      ]);
      yield* TestClock.adjust("4999 millis");
      yield* gpu.read();
      assert.equal(calls, 2);
      yield* TestClock.adjust("1 millis");
      yield* gpu.read();
      assert.equal(calls, 4);
      yield* gpu.readFresh();
      assert.equal(calls, 6);
    }).pipe(
      Effect.provide(Gpu.layer),
      Effect.provideService(Gpu.PtsGpuProbe, {
        query: (kind) =>
          Effect.sync(() => {
            calls++;
            return kind === "devices"
              ? "0, GPU A, 4096, 8192, 80, 72\r\n1, GPU B, 2048, 4096, 50, [N/A]\n"
              : '42, "C:\\apps\\app, helper.exe", [N/A]\n43, /bin/other, 256';
          }),
      }),
    );
  }),
);

it.effect.each(["missing", "empty", "timeout"])(
  "reports unavailable GPU when the probe is %s",
  (kind) =>
    Effect.gen(function* () {
      const gpu = yield* Gpu.PtsGpuTelemetry;
      const fiber = yield* gpu.read().pipe(Effect.forkScoped);
      yield* TestClock.adjust("2500 millis");
      const result = yield* Fiber.join(fiber);
      assert.isFalse(result.available);
      assert.isNotNull(result.reason);
      assert.isNull(result.vramPercent);
      assert.deepEqual(result.gpus, []);
      assert.deepEqual(result.processes, []);
    }).pipe(
      Effect.provide(Gpu.layer),
      Effect.provideService(Gpu.PtsGpuProbe, {
        query: () =>
          kind === "missing"
            ? Effect.fail("missing")
            : kind === "empty"
              ? Effect.succeed("")
              : Effect.never,
      }),
    ),
);
