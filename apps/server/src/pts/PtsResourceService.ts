import * as NodeOS from "node:os";
import type {
  PtsError,
  PtsPreSpawnDecision,
  PtsResourceSnapshot,
  PtsResourceBudgetSettings,
} from "@t3tools/contracts/pts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Host from "../resourceTelemetry/HostResources.ts";
import * as Policy from "./ProjectRuntimePolicy.ts";
import * as Bus from "./PtsAgentBusService.ts";
import * as Gpu from "./PtsGpuTelemetry.ts";
import * as Settings from "./PtsSettingsService.ts";

export class PtsResourceService extends Context.Service<
  PtsResourceService,
  {
    readonly getSnapshot: () => Effect.Effect<PtsResourceSnapshot, PtsError>;
  }
>()("t3/pts/PtsResourceService") {}

const MB = 1024 * 1024;
function hostMetrics(input: {
  cpuUtilization: number | null;
  cpuCount: number;
  totalMemoryBytes: number;
  availableMemoryBytes: number;
}): PtsResourceSnapshot["host"] {
  const used = Math.max(0, input.totalMemoryBytes - input.availableMemoryBytes);
  return {
    cpuPercent: input.cpuUtilization === null ? null : input.cpuUtilization * 100,
    cpuCount: input.cpuCount,
    ramUsedMb: Math.round(used / MB),
    ramTotalMb: Math.max(1, Math.round(input.totalMemoryBytes / MB)),
    ramPercent: (100 * used) / Math.max(1, input.totalMemoryBytes),
  };
}

function status(percent: number, limit: number) {
  if (percent > limit) return "exceeded";
  return percent >= limit - 5 ? "warn" : "ok";
}
function budgetFor(
  host: PtsResourceSnapshot["host"],
  gpu: PtsResourceSnapshot["gpu"],
  settings: PtsResourceBudgetSettings,
): PtsResourceSnapshot["budget"] {
  const projectedNewSessionRamPercent =
    host.ramPercent + (100 * settings.estimatedSessionRamMb) / host.ramTotalMb;
  const overRam = projectedNewSessionRamPercent > settings.maxRamPercent;
  const warnings: string[] = [];
  if (overRam)
    warnings.push(
      `Projected RAM ${projectedNewSessionRamPercent.toFixed(1)}% exceeds the ${settings.maxRamPercent}% limit.`,
    );
  if (gpu.vramPercent !== null && gpu.vramPercent > settings.maxVramPercent)
    warnings.push(
      `VRAM ${gpu.vramPercent.toFixed(1)}% exceeds the ${settings.maxVramPercent}% limit.`,
    );
  return {
    settings,
    ramStatus: status(host.ramPercent, settings.maxRamPercent),
    vramStatus:
      gpu.vramPercent === null ? "unavailable" : status(gpu.vramPercent, settings.maxVramPercent),
    cpuStatus:
      host.cpuPercent === null ? "unavailable" : status(host.cpuPercent, settings.maxCpuPercent),
    projectedNewSessionRamPercent,
    wouldBlockNewSession: settings.enforcementMode === "block" && overRam,
    warnings,
  };
}

const make = Effect.gen(function* () {
  const hostService = yield* Effect.serviceOption(Host.HostResources);
  const hostRead = Option.isSome(hostService)
    ? hostService.value.read
    : Effect.sync(() => ({
        cpuUtilization: null,
        cpuCount: NodeOS.availableParallelism(),
        totalMemoryBytes: NodeOS.totalmem(),
        availableMemoryBytes: NodeOS.freemem(),
      }));
  const telemetry = yield* Gpu.PtsGpuTelemetry;
  const bus = yield* Bus.PtsAgentBusService;
  const settings = yield* Settings.PtsSettingsService;
  const decisions = yield* Ref.make<ReadonlyArray<PtsPreSpawnDecision>>([]);
  const sample = Effect.fn("PtsResourceService.sample")(function* () {
    const [host, gpu, current] = yield* Effect.all(
      [hostRead.pipe(Effect.map(hostMetrics)), telemetry.read(), settings.get()],
      { concurrency: "unbounded" },
    );
    return { host, gpu, budget: budgetFor(host, gpu, current.resources) };
  });
  const getSnapshot = Effect.fn("PtsResourceService.getSnapshot")(function* () {
    const [metrics, locks, recentDecisions] = yield* Effect.all(
      [sample(), bus.listLocks(), Ref.get(decisions)],
      { concurrency: "unbounded" },
    );
    return {
      ...metrics,
      locks,
      recentDecisions,
      sampledAt: DateTime.formatIso(yield* DateTime.now),
    };
  });
  const check = Effect.fn("PtsResourceService.checkSessionResourceBudget")(
    function* (input: Policy.SessionBudgetInput) {
      const { gpu, budget } = yield* sample();
      const allowed = !budget.wouldBlockNewSession;
      const warnings = budget.warnings;
      const decision: PtsPreSpawnDecision = {
        ...input,
        at: DateTime.formatIso(yield* DateTime.now),
        outcome: !allowed ? "blocked" : warnings.length ? "warned" : "allowed",
        reason: warnings.join(" ") || "Within the session budget.",
        projectedRamPercent: budget.projectedNewSessionRamPercent,
        projectedVramPercent: gpu.vramPercent,
      };
      yield* Ref.update(decisions, (previous) => [decision, ...previous.slice(0, 19)]);
      return { allowed, warnings };
    },
    Effect.catchTags({
      PtsError: () =>
        Effect.succeed({ allowed: true, warnings: ["Cannot read session resource settings."] }),
    }),
  );
  return Context.make(PtsResourceService, { getSnapshot }).pipe(
    Context.add(Policy.CheckSessionResourceBudget, check),
  );
});
export const layer = Layer.effectContext(make);
