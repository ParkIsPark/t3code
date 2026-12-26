import * as NodeOS from "node:os";
import type {
  PtsError,
  PtsLockSummary,
  PtsPreSpawnDecision,
  PtsResourceSnapshot,
  PtsResourceBudgetSettings,
} from "@t3tools/contracts/pts";
import * as Semaphore from "effect/Semaphore";
import * as Clock from "effect/Clock";
import * as Cache from "effect/Cache";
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
    readonly getLockSummary: () => Effect.Effect<PtsLockSummary, PtsError>;
    readonly checkLocalModelBudget: (
      estimatedVramMb?: number,
    ) => Effect.Effect<{ allowed: boolean; warnings: ReadonlyArray<string> }, PtsError>;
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
  inFlightTotalMb: number,
): PtsResourceSnapshot["budget"] {
  const projectedNewSessionRamPercent =
    (100 * (host.ramUsedMb + inFlightTotalMb + settings.estimatedSessionRamMb)) / host.ramTotalMb;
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
  const permit = yield* Semaphore.make(1);
  const freshMemory = Option.isSome(hostService)
    ? (hostService.value.readMemory ?? hostRead)
    : hostRead;
  const inFlightRamMb = new Map<symbol, { mb: number; until: number }>();
  const reserved = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    let sum = 0;
    for (const [id, entry] of inFlightRamMb) {
      if (entry.until <= now) inFlightRamMb.delete(id);
      else sum += entry.mb;
    }
    return sum;
  });
  const summaries = yield* Cache.make({
    capacity: 1,
    timeToLive: "5 seconds",
    lookup: Effect.fn("PtsResourceService.summary")(function* (_key: string) {
      const [locks, current, host] = yield* Effect.all(
        [bus.listLocks(), settings.get(), hostRead],
        {
          concurrency: "unbounded",
        },
      );
      const lockResources = locks.locks
        .filter((lock) => lock.holder.state !== "offered")
        .map((lock) => lock.resource);
      const total = host.totalMemoryBytes;
      const projected =
        total -
        host.availableMemoryBytes +
        ((yield* reserved) + current.resources.estimatedSessionRamMb) * MB;
      return {
        status: locks.status,
        activeLockCount: lockResources.length,
        lockResources,
        overBudget: 100 * projected > total * current.resources.maxRamPercent,
      };
    }),
  });
  const getLockSummary = Effect.fn("PtsResourceService.getLockSummary")(() =>
    Cache.get(summaries, `${bus.revision()}:${settings.revision()}`),
  );
  const decisions = yield* Ref.make<ReadonlyArray<PtsPreSpawnDecision>>([]);
  const sample = Effect.fn("PtsResourceService.sample")(function* (
    purpose: "snapshot" | "session" | "local" = "snapshot",
  ) {
    const [host, gpu, current] = yield* Effect.all(
      [
        purpose === "session"
          ? freshMemory.pipe(
              Effect.map((memory) => hostMetrics({ ...memory, cpuCount: 0, cpuUtilization: null })),
            )
          : hostRead.pipe(Effect.map(hostMetrics)),
        purpose === "local" ? telemetry.readFresh() : telemetry.read(),
        settings.get(),
      ],
      { concurrency: "unbounded" },
    );
    return { host, gpu, budget: budgetFor(host, gpu, current.resources, yield* reserved) };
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
      const { budget } = yield* sample("session");
      const allowed = !budget.wouldBlockNewSession;
      const warnings = budget.warnings;
      const decision: PtsPreSpawnDecision = {
        ...input,
        at: DateTime.formatIso(yield* DateTime.now),
        outcome: !allowed ? "blocked" : warnings.length ? "warned" : "allowed",
        reason: warnings.join(" ") || "Within the session budget.",
        projectedRamPercent: budget.projectedNewSessionRamPercent,
        projectedVramPercent: null,
      };
      yield* Ref.update(decisions, (previous) => [decision, ...previous.slice(0, 19)]);
      if (!allowed) return { allowed, warnings };
      const key = Symbol();
      const reservation = { mb: budget.settings.estimatedSessionRamMb, until: Infinity };
      inFlightRamMb.set(key, reservation);
      return {
        allowed,
        warnings,
        // A new process can return from openSession before its working set is resident.
        settle: Effect.map(Clock.currentTimeMillis, (now) => {
          reservation.until = now + 3000;
        }),
        release: Effect.sync(() => {
          inFlightRamMb.delete(key);
        }),
      };
    },
    permit.withPermits(1),
    Effect.catchTags({
      PtsError: () =>
        Effect.succeed({ allowed: true, warnings: ["Cannot read session resource settings."] }),
    }),
  );
  const checkLocalModelBudget = Effect.fn("PtsResourceService.checkLocalModelBudget")(function* (
    estimatedVramMb?: number,
  ) {
    const { gpu, host, budget } = yield* sample("local");
    const { settings: limits } = budget;
    const projectedVramPercent =
      gpu.totalVramMb > 0
        ? (100 * (gpu.totalVramUsedMb + (estimatedVramMb ?? limits.estimatedLocalModelVramMb))) /
          gpu.totalVramMb
        : null;
    const over = projectedVramPercent !== null && projectedVramPercent > limits.maxVramPercent;
    const allowed = !(over && estimatedVramMb !== 0 && limits.enforcementMode === "block");
    const warnings = over
      ? [
          `Projected VRAM ${projectedVramPercent.toFixed(1)}% exceeds the ${limits.maxVramPercent}% limit.`,
        ]
      : [];
    const decision: PtsPreSpawnDecision = {
      at: DateTime.formatIso(yield* DateTime.now),
      threadId: null,
      driver: "local",
      model: "local GPU model",
      projectedRamPercent: host.ramPercent,
      projectedVramPercent,
      outcome: !allowed ? "blocked" : over ? "warned" : "allowed",
      reason:
        warnings[0] ??
        (projectedVramPercent === null ? "VRAM unavailable." : "Within the GPU budget."),
    };
    yield* Ref.update(decisions, (previous) => [decision, ...previous.slice(0, 19)]);
    return { allowed, warnings };
  });
  return Context.make(PtsResourceService, {
    getSnapshot,
    getLockSummary,
    checkLocalModelBudget,
  }).pipe(Context.add(Policy.CheckSessionResourceBudget, check));
});
export const layer = Layer.effectContext(make);
