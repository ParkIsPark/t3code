import type { PtsError, PtsStallMonitorStatus } from "@t3tools/contracts/pts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import { forkParked } from "../serverActivation.ts";
import * as Policy from "./ProjectRuntimePolicy.ts";
import * as Board from "./PtsBoardService.ts";
import * as Settings from "./PtsSettingsService.ts";

export class PtsStallMonitor extends Context.Service<
  PtsStallMonitor,
  {
    readonly getStatus: () => Effect.Effect<PtsStallMonitorStatus, PtsError>;
    readonly runTickNow: () => Effect.Effect<PtsStallMonitorStatus, PtsError>;
  }
>()("t3/pts/PtsStallMonitor") {}

const make = Effect.gen(function* () {
  const board = yield* Board.PtsBoardService;
  const settings = yield* Settings.PtsSettingsService;
  const paused = yield* Policy.IsProjectPaused;
  const lock = yield* Semaphore.make(1);
  let last: Omit<PtsStallMonitorStatus, "retireAfterMinutes"> = {
    status: "idle",
    lastTickAt: null,
    checkedSwarms: 0,
    retiredCount: 0,
    pausedProjectsSkipped: 0,
  };
  const getStatus = Effect.fn("PtsStallMonitor.getStatus")(function* () {
    return { ...last, retireAfterMinutes: (yield* settings.get()).retireAfterMinutes };
  });
  const runTickNow = Effect.fn("PtsStallMonitor.runTickNow")(function* () {
    const { retireAfterMinutes } = yield* settings.get();
    const now = yield* DateTime.now;
    const cutoff = DateTime.formatIso(DateTime.subtract(now, { minutes: retireAfterMinutes }));
    const boards = new Set<string>();
    let pausedProjectsSkipped = 0;
    let retiredCount = 0;
    for (const [projectId, workers] of Map.groupBy(
      yield* board.activeWorkers(),
      (w) => w.projectId,
    )) {
      if (yield* paused(projectId)) {
        pausedProjectsSkipped++;
        continue;
      }
      for (const worker of workers) {
        boards.add(worker.threadId);
        if (
          !worker.waiting &&
          worker.lastActivity < cutoff &&
          (yield* board.retireStalled(worker, cutoff))
        )
          retiredCount++;
      }
    }
    last = {
      status: "running",
      lastTickAt: DateTime.formatIso(now),
      checkedSwarms: boards.size,
      retiredCount,
      pausedProjectsSkipped,
    };
    return { ...last, retireAfterMinutes };
  }, lock.withPermits(1));
  return PtsStallMonitor.of({ getStatus, runTickNow });
});
export const layer = Layer.effect(PtsStallMonitor, make);
export const layerLoop = Layer.effectDiscard(
  Effect.gen(function* () {
    const monitor = yield* PtsStallMonitor;
    yield* forkParked(
      monitor.runTickNow().pipe(
        Effect.catch(() => Effect.logWarning("PTS stall check failed.")),
        Effect.repeat(Schedule.spaced("30 seconds")),
      ),
    );
  }),
);
