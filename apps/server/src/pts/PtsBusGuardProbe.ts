import type { PtsBusGuardStatus } from "@t3tools/contracts/pts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProcessRunner from "../processRunner.ts";

type Status = PtsBusGuardStatus["status"];
type Task = "bus-guard" | "agent-bus-daemon";
interface QueryResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr?: string;
  readonly stderrInvalidUtf8?: boolean;
  readonly timedOut: boolean;
}
const WINDOWS_TASK_NOT_FOUND = 0x80070002;
const TASK_NOT_FOUND_STDERR =
  /cannot find the (?:file|path)|does not exist|지정된 (?:파일|경로)을 찾을 수 없/i;
export class TaskQuery extends Context.Service<
  TaskQuery,
  {
    readonly query: (
      name: Task,
    ) => Effect.Effect<QueryResult, ProcessRunner.ProcessRunError | string>;
  }
>()("t3/pts/PtsBusGuardProbe/TaskQuery") {}
export const layerQuery = Layer.effect(
  TaskQuery,
  Effect.gen(function* () {
    const runner = yield* ProcessRunner.ProcessRunner;
    const env = yield* HostProcess.Environment;
    return TaskQuery.of({
      query: Effect.fn("TaskQuery.query")((name: Task) =>
        runner.run({
          command: windowsSystem32Path(env, "schtasks.exe"),
          args: ["/Query", "/TN", name, "/XML"],
          timeout: "2500 millis",
          timeoutBehavior: "timedOutResult",
          maxOutputBytes: 131072,
        }),
      ),
    });
  }),
).pipe(Layer.provide(ProcessRunner.layer));

function parse({ code, stdout, stderr, stderrInvalidUtf8, timedOut }: QueryResult): Status {
  if (timedOut) return "unavailable";
  if (Number(code) >>> 0 === WINDOWS_TASK_NOT_FOUND) return "not_installed";
  if (
    code === 1 &&
    stdout.trim().length === 0 &&
    ((typeof stderr === "string" && TASK_NOT_FOUND_STDERR.test(stderr)) ||
      stderrInvalidUtf8 === true)
  ) {
    return "not_installed";
  }
  const xml = stdout.replaceAll("\u0000", "");
  if (code !== 0 || !/<Task\b/i.test(xml) || !/<\/Task>/i.test(xml)) return "unavailable";
  const settings = /<Settings\b[^>]*>([\s\S]*?)<\/Settings>/i.exec(xml)?.[1] ?? "";
  if (/<Enabled>\s*false\s*<\/Enabled>/i.test(settings)) return "disabled";
  // A task definition normally carries no live state. Enabled alone only proves readiness.
  return /<State>\s*Running\s*<\/State>/i.test(xml) ? "running" : "ready";
}
export class PtsBusGuardProbe extends Context.Service<
  PtsBusGuardProbe,
  {
    readonly getStatus: () => Effect.Effect<PtsBusGuardStatus>;
  }
>()("t3/pts/PtsBusGuardProbe") {}
const make = Effect.gen(function* () {
  const probe = yield* TaskQuery;
  const windows = yield* HostProcess.isWindows;
  const read = Effect.fn("PtsBusGuardProbe.read")(function* (name: Task) {
    if (!windows) return "unavailable" as const;
    return yield* probe.query(name).pipe(
      Effect.timeout("3 seconds"),
      Effect.map(parse),
      Effect.orElseSucceed(() => "unavailable" as const),
    );
  });
  const sample = Effect.fn("PtsBusGuardProbe.sample")(
    function* (): Effect.fn.Return<PtsBusGuardStatus> {
      const [status, agentBusStatus] = yield* Effect.all(
        [read("bus-guard"), read("agent-bus-daemon")],
        { concurrency: 2 },
      );
      return {
        status,
        agentBusStatus,
        taskName: "bus-guard",
        detail: windows
          ? "Task Scheduler /Query /XML"
          : "Windows Task Scheduler is unavailable on this platform.",
        checkedAt: DateTime.formatIso(yield* DateTime.now),
      };
    },
  );
  const cache = yield* Cache.make({
    capacity: 1,
    timeToLive: "5 seconds",
    lookup: (_key: "guard") => sample(),
  });
  return PtsBusGuardProbe.of({
    getStatus: Effect.fn("PtsBusGuardProbe.getStatus")(() => Cache.get(cache, "guard")),
  });
});
export const layer = Layer.effect(PtsBusGuardProbe, make);
