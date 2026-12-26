import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Guard from "./PtsBusGuardProbe.ts";

it.effect.each([
  {
    platform: "win32",
    code: 0,
    xml: "<Task><Settings><Enabled>true</Enabled></Settings></Task>",
    status: "ready",
  },
  {
    platform: "win32",
    code: 0,
    xml: "<Task><Settings><Enabled>false</Enabled></Settings></Task>",
    status: "disabled",
  },
  { platform: "win32", code: 0, xml: "<Task><State>Running</State></Task>", status: "running" },
  { platform: "win32", code: -2147024894, xml: "", stderr: "", status: "not_installed" },
  {
    platform: "win32",
    code: 1,
    xml: "",
    stderr: "ERROR: The system cannot find the file specified.",
    stderrInvalidUtf8: false,
    status: "not_installed",
  },
  {
    platform: "win32",
    code: 1,
    xml: "",
    stderr: "\ufffd\ufffd\ufffd\ufffd",
    stderrInvalidUtf8: true,
    status: "unavailable",
  },
  {
    platform: "win32",
    code: 1,
    xml: "",
    stderr: "오류: 지정된 파일을 찾을 수 없습니다.",
    stderrInvalidUtf8: false,
    status: "not_installed",
  },
  {
    platform: "win32",
    code: 1,
    xml: "",
    stderr: "ERROR: The system cannot find the file specified.",
    stderrInvalidUtf8: true,
    status: "unavailable",
  },
  {
    platform: "win32",
    code: 1,
    xml: "",
    stderr: "ERROR: Access is denied.",
    stderrInvalidUtf8: false,
    status: "unavailable",
  },
  { platform: "linux", code: 0, xml: "", stderr: "", status: "unavailable" },
] as const)(
  "reads $platform task state as $status without exposing XML",
  ({ platform, code, xml, status, ...rest }) => {
    const stderr = "stderr" in rest ? rest.stderr : "";
    const stderrInvalidUtf8 = "stderrInvalidUtf8" in rest ? rest.stderrInvalidUtf8 : false;
    const calls: string[] = [];
    return Effect.gen(function* () {
      const guard = yield* Guard.PtsBusGuardProbe;
      const sample = yield* guard.getStatus();
      assert.equal(sample.status, status);
      assert.equal(sample.agentBusStatus, "unavailable");
      assert.strictEqual(yield* guard.getStatus(), sample);
      assert.deepEqual(calls.sort(), platform === "win32" ? ["agent-bus-daemon", "bus-guard"] : []);
    }).pipe(
      Effect.provide(Guard.layer),
      Effect.provideService(Guard.TaskQuery, {
        query: (name) =>
          Effect.sync(() => {
            calls.push(name);
            return {
              code,
              stdout: xml,
              stderr,
              stderrInvalidUtf8,
              timedOut: name === "agent-bus-daemon",
            };
          }),
      }),
      Effect.provideService(HostProcess.Platform, platform),
    );
  },
);
