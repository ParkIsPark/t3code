import { assert, it } from "@effect/vitest";
import { PtsSwarmSettings } from "@t3tools/contracts/pts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Bus from "./PtsAgentBusService.ts";
import * as Settings from "./PtsSettingsService.ts";

const me = "gemini-cli:server";
const resource = "build:test";
const settings = Schema.decodeSync(PtsSwarmSettings)({ resources: { agentBusAddress: me } });
const holder = {
  address: "codex:external",
  name: "worker",
  note: "test",
  state: "offered",
  offeredAt: "now",
  acceptBy: "later",
};
const makeBus = (
  reply: (method: string, params: Record<string, unknown>) => unknown,
  missing?: "offline" | "unavailable",
) => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const layer = Bus.layer.pipe(
    Layer.provide(
      Layer.merge(
        Layer.succeed(Settings.PtsSettingsService, {
          get: () => Effect.succeed(settings),
          patch: () => Effect.die("unexpected patch"),
        }),
        Layer.succeed(Bus.PtsAgentBusTransport, {
          resolve: Effect.succeed(
            missing ?? {
              pid: 77,
              request: (method: string, params: Record<string, unknown>) => {
                calls.push({ method, params });
                return Promise.resolve(reply(method, params));
              },
            },
          ),
        }),
      ),
    ),
  );
  return { calls, layer };
};

it.effect.each(["unavailable", "offline", "wrong PID", "failed probe"] as const)(
  "never fakes locks or exposes transport errors for %s",
  (mode) => {
    const { calls, layer } = makeBus(
      () => {
        if (mode === "failed probe") throw new Error("secret-token");
        return { pid: 88 };
      },
      mode === "unavailable" || mode === "offline" ? mode : undefined,
    );
    return Effect.gen(function* () {
      const bus = yield* Bus.PtsAgentBusService;
      const snapshot = yield* bus.listLocks();
      assert.equal(snapshot.status, mode === "unavailable" ? "unavailable" : "offline");
      assert.deepEqual(snapshot.locks, []);
      for (const failure of [
        yield* Effect.flip(bus.acquireLock({ resource, note: "test" })),
        yield* Effect.flip(bus.releaseLock({ resource })),
        yield* Effect.flip(bus.requestForceRelease({ resource })),
      ]) {
        assert.equal(failure._tag, "PtsError");
        assert.notInclude(JSON.stringify(failure), "secret-token");
      }
      assert.deepEqual(
        calls.map((c) => c.method),
        mode === "offline" || mode === "unavailable" ? [] : Array(4).fill("probe"),
      );
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "probes before listing, normalizes offered holders and uses only the configured identity",
  () => {
    const { calls, layer } = makeBus((method) => {
      if (method === "probe") return { pid: 77 };
      if (method === "locks") return { locks: [{ resource, holder, queue: [] }] };
      if (method === "acquire") return { granted: false, queued: true, position: 2, holder };
      if (method === "release")
        return { released: false, reason: "caller is neither holder nor queued" };
      throw new Error("unexpected");
    });
    return Effect.gen(function* () {
      const bus = yield* Bus.PtsAgentBusService;
      const snapshot = yield* bus.listLocks();
      assert.equal(snapshot.status, "connected");
      assert.equal(snapshot.locks[0]?.holder.since, "now");
      const queued = yield* bus.acquireLock({ resource, note: "build", leaseMinutes: 3 });
      assert.equal(queued.resource, resource);
      assert.equal(queued.position, 2);
      assert.deepEqual(queued.holder, snapshot.locks[0]?.holder);
      assert.isFalse((yield* bus.releaseLock({ resource })).released);
      assert.deepEqual(calls, [
        { method: "probe", params: {} },
        { method: "locks", params: {} },
        { method: "probe", params: {} },
        { method: "acquire", params: { resource, me, note: "build", lease: 3 } },
        { method: "probe", params: {} },
        { method: "release", params: { resource, me } },
      ]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each([
  [null, "not_locked", null],
  [me, "released", null],
  ["bus:generate", "non_deliverable_holder", null],
  ["claude:busy", "notified_holder", true],
  ["codex:done", "non_deliverable_holder", false],
] as const)("requests release safely for %s", ([address, outcome, alive]) => {
  const { calls, layer } = makeBus((method) => {
    if (method === "probe") return { pid: 77 };
    if (method === "locks")
      return { locks: address ? [{ resource, holder: { ...holder, address }, queue: [] }] : [] };
    if (method === "release") return { released: true };
    if (method === "agents") return { agents: [{ address: "claude:busy", state: "busy" }] };
    if (method === "workers") return { agents: [{ address: "codex:done", state: "done" }] };
    if (method === "send") return { result: alive ? "queued" : "failed" };
    throw new Error("unexpected");
  });
  return Effect.gen(function* () {
    const result = yield* (yield* Bus.PtsAgentBusService).requestForceRelease({
      resource,
      reason: "requested",
    });
    assert.equal(result.outcome, outcome);
    assert.equal(result.holderAlive, alive);
    assert.equal(result.holderAddress, address);
    assert.deepEqual(calls[1], { method: "locks", params: { resource } });
    assert.deepEqual(
      calls.filter((c) => c.method === "release").map((c) => c.params),
      address === me ? [{ me, resource }] : [],
    );
    const sent = calls.find((c) => c.method === "send");
    if (alive !== null) {
      assert.equal(sent?.params.me, me);
      assert.equal(sent?.params.to, address);
      assert.include(String(sent?.params.text), resource);
    } else assert.isUndefined(sent);
  }).pipe(Effect.provide(layer));
});

it.effect("discards daemon error details after a successful probe", () => {
  const { layer } = makeBus((method) => {
    if (method === "probe") return { pid: 77 };
    throw new Error("secret-token");
  });
  return Effect.gen(function* () {
    const bus = yield* Bus.PtsAgentBusService;
    assert.equal((yield* bus.listLocks()).status, "offline");
    const error = yield* Effect.flip(bus.acquireLock({ resource, note: "test" }));
    assert.equal(error._tag, "PtsError");
    assert.notInclude(JSON.stringify(error), "secret-token");
  }).pipe(Effect.provide(layer));
});
