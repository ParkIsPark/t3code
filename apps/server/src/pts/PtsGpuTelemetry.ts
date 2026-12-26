import type { PtsGpuDevice, PtsGpuProcess, PtsResourceSnapshot } from "@t3tools/contracts/pts";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

type Sample = PtsResourceSnapshot["gpu"];
const queries = {
  devices: "--query-gpu=index,name,memory.used,memory.total,utilization.gpu,temperature.gpu",
  processes: "--query-compute-apps=pid,process_name,used_memory",
};
export class PtsGpuProbe extends Context.Service<
  PtsGpuProbe,
  {
    readonly query: (
      kind: keyof typeof queries,
    ) => Effect.Effect<string, PlatformError.PlatformError | string>;
  }
>()("t3/pts/PtsGpuTelemetry/PtsGpuProbe") {}

export const layerProbe = Layer.effect(
  PtsGpuProbe,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const query = Effect.fn("PtsGpuProbe.query")(function* (kind: keyof typeof queries) {
      const child = yield* spawner.spawn(
        ChildProcess.make("nvidia-smi", [queries[kind], "--format=csv,noheader,nounits"], {
          stdin: "ignore",
          stderr: "ignore",
        }),
      );
      const output = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString);
      if ((yield* child.exitCode) !== 0) return yield* Effect.fail("nvidia-smi failed.");
      return output;
    }, Effect.scoped);
    return PtsGpuProbe.of({ query });
  }),
);

export class PtsGpuTelemetry extends Context.Service<
  PtsGpuTelemetry,
  {
    readonly read: () => Effect.Effect<Sample>;
    readonly readFresh: () => Effect.Effect<Sample>;
  }
>()("t3/pts/PtsGpuTelemetry") {}

function unavailable(reason: string): Sample {
  return {
    available: false,
    reason,
    gpus: [],
    totalVramUsedMb: 0,
    totalVramMb: 0,
    vramPercent: null,
    processes: [],
  };
}
function numberField(value: string | undefined) {
  return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}
function rows(csv: string) {
  return csv
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(",").map((field) => field.trim()));
}
function parse(devices: string, apps: string): Sample {
  const gpus: PtsGpuDevice[] = [];
  for (const fields of rows(devices)) {
    const index = numberField(fields.shift());
    const temperatureC = numberField(fields.pop());
    const utilizationPercent = numberField(fields.pop());
    const vramTotalMb = numberField(fields.pop());
    const vramUsedMb = numberField(fields.pop());
    const name = fields.join(", ").replace(/^"|"$/g, "");
    if (index === null || !vramTotalMb || vramUsedMb === null || !name) continue;
    gpus.push({ index, name, vramUsedMb, vramTotalMb, utilizationPercent, temperatureC });
  }
  if (!gpus.length) return unavailable("No NVIDIA GPU with readable VRAM.");
  const processes: PtsGpuProcess[] = [];
  for (const fields of rows(apps)) {
    const pid = numberField(fields.shift());
    const vramUsedMb = numberField(fields.pop());
    const name = fields.join(", ").replace(/^"|"$/g, "").split(/[\\/]/).at(-1);
    if (pid && name) processes.push({ pid, name, vramUsedMb });
  }
  const totalVramMb = gpus.reduce((sum, g) => sum + g.vramTotalMb, 0);
  const totalVramUsedMb = gpus.reduce((sum, g) => sum + g.vramUsedMb, 0);
  return {
    available: true,
    reason: null,
    gpus,
    totalVramUsedMb,
    totalVramMb,
    vramPercent: (100 * totalVramUsedMb) / totalVramMb,
    processes,
  };
}
const make = Effect.gen(function* () {
  const probe = yield* PtsGpuProbe;
  const sample = Effect.fn("PtsGpuTelemetry.sample")(
    function* () {
      const [devices, apps] = yield* Effect.all(
        [probe.query("devices"), probe.query("processes")],
        { concurrency: 2 },
      );
      return parse(devices, apps);
    },
    Effect.timeout("2500 millis"),
    Effect.orElseSucceed(() => unavailable("nvidia-smi unavailable or timed out.")),
  );
  const cache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "gpu") => sample(),
    timeToLive: "5 seconds",
  });
  return PtsGpuTelemetry.of({
    readFresh: sample,
    read: Effect.fn("PtsGpuTelemetry.read")(() => Cache.get(cache, "gpu")),
  });
});
export const layer = Layer.effect(PtsGpuTelemetry, make);
