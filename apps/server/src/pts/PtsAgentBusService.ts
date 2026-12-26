import * as NodeOS from "node:os";
import * as Undici from "undici";
import * as Config from "effect/Config";
import {
  PtsAgentBusAddress,
  PtsBusLockHolder,
  PtsBusLockQueueEntry,
  PtsError,
  type PtsAcquireLock,
  type PtsAcquireLockResult,
  type PtsReleaseLock,
  type PtsReleaseLockResult,
  type PtsRequestLockRelease,
  type PtsRequestLockReleaseResult,
  type PtsResourceSnapshot,
} from "@t3tools/contracts/pts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Semaphore from "effect/Semaphore";
import * as Option from "effect/Option";

export class PtsBusIdentity extends Context.Service<
  PtsBusIdentity,
  Effect.Effect<string, PtsError>
>()("t3/pts/PtsAgentBusService/PtsBusIdentity") {}
export const layerIdentity = Layer.effect(
  PtsBusIdentity,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const random = yield* SecureRandom.SecureRandom;
    const file = path.join(stateDir, "pts-bus-identity");
    const load = Effect.gen(function* () {
      if (!(yield* fs.exists(file))) {
        const staging = yield* fs.makeTempFileScoped({ directory: stateDir, prefix: ".pts-bus-" });
        yield* fs.writeFileString(staging, "codex:t3code-" + (yield* random.uuidV4()).slice(-12));
        yield* fs.link(staging, file).pipe(
          Effect.catchIf(
            (e) => e.reason._tag === "AlreadyExists",
            () => Effect.void,
          ),
        );
      }
      const value = (yield* fs.readFileString(file)).trim();
      if (!/^codex:t3code-[a-f0-9]{12}$/.test(value))
        return yield* new PtsError({ message: "Invalid server bus identity." });
      return value;
    }).pipe(
      Effect.scoped,
      Effect.mapError(
        (cause) => new PtsError({ message: "Cannot load server bus identity.", cause }),
      ),
    );
    return yield* Effect.cached(load);
  }),
).pipe(Layer.provide(NodeCrypto.layer));
type Locks = PtsResourceSnapshot["locks"];
type Method = "probe" | "locks" | "acquire" | "release" | "agents" | "workers" | "send";
type Endpoint = {
  readonly pid: number;
  readonly request: (
    method: Method,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>;
};
export class PtsAgentBusTransport extends Context.Service<
  PtsAgentBusTransport,
  {
    readonly resolve: Effect.Effect<Endpoint | "offline" | "unavailable">;
  }
>()("t3/pts/PtsAgentBusService/PtsAgentBusTransport") {}

const parseInfo = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      pid: Schema.Int.check(Schema.isGreaterThan(0)),
      port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
      token: Schema.NonEmptyString,
    }),
  ),
);
const isEnvelope = Schema.is(Schema.Struct({ ok: Schema.Literal(true), result: Schema.Unknown }));
const isAddress = Schema.is(PtsAgentBusAddress);

export const layerTransport = Layer.effect(
  PtsAgentBusTransport,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const resolve = Effect.gen(function* () {
      const dir = yield* Config.String("T3_AGENT_BUS_DIR").pipe(
        Config.orElse(() => Config.String("AGENT_BRIDGE_HOME")),
        Config.withDefault(path.join(NodeOS.homedir(), ".agent-bridge")),
      );
      if (!(yield* fs.exists(dir))) return "unavailable" as const;
      const info = yield* fs
        .readFileString(path.join(dir, "state", "bus", "daemon.json"))
        .pipe(Effect.flatMap(parseInfo));
      const alive = yield* Effect.try({
        try: () => {
          process.kill(info.pid, 0);
          return true;
        },
        catch: (error) =>
          typeof error === "object" && error !== null && "code" in error && error.code === "EPERM",
      }).pipe(Effect.catch((permitted) => Effect.succeed(permitted)));
      if (!alive) return "offline" as const;
      const request: Endpoint["request"] = async (method, params, signal) => {
        const response = await Undici.fetch(`http://127.0.0.1:${info.port}/rpc`, {
          method: "POST",
          redirect: "error",
          signal,
          headers: { "content-type": "application/json", "x-bus-token": info.token },
          body: JSON.stringify({ method, params }),
        });
        if (!response.ok) throw new Error("Agent bus request rejected.");
        const body: unknown = await response.json();
        if (!isEnvelope(body) || JSON.stringify(body).includes(info.token))
          throw new Error("Invalid agent bus response.");
        return body.result;
      };
      return { pid: info.pid, request };
    }).pipe(Effect.orElseSucceed(() => "offline" as const));
    return PtsAgentBusTransport.of({ resolve });
  }),
);

const holderSchema = Schema.Struct({
  address: Schema.String,
  name: Schema.String,
  note: Schema.String,
  since: Schema.optionalKey(Schema.String),
  renewedAt: Schema.optionalKey(PtsBusLockHolder.fields.renewedAt),
  expiresAt: Schema.optionalKey(PtsBusLockHolder.fields.expiresAt),
  state: Schema.optionalKey(PtsBusLockHolder.fields.state),
  offeredAt: Schema.optionalKey(PtsBusLockHolder.fields.offeredAt),
  acceptBy: Schema.optionalKey(PtsBusLockHolder.fields.acceptBy),
});
function normalizeHolder(h: typeof holderSchema.Type): PtsBusLockHolder {
  return {
    address: h.address,
    name: h.name,
    note: h.note,
    since: h.since ?? h.offeredAt ?? "",
    renewedAt: h.renewedAt ?? null,
    expiresAt: h.expiresAt ?? null,
    state: h.state ?? null,
    offeredAt: h.offeredAt ?? null,
    acceptBy: h.acceptBy ?? null,
  };
}
const lockList = Schema.Struct({
  locks: Schema.Array(
    Schema.Struct({
      resource: Schema.String,
      holder: holderSchema,
      queue: Schema.Array(PtsBusLockQueueEntry),
    }),
  ),
});
const acquisition = Schema.Struct({
  granted: Schema.Boolean,
  resource: Schema.optionalKey(Schema.String),
  renewed: Schema.optionalKey(Schema.Boolean),
  queued: Schema.optionalKey(Schema.Boolean),
  position: Schema.optionalKey(Schema.Int),
  expiresAt: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  holder: Schema.optionalKey(holderSchema),
});
const release = Schema.Struct({
  released: Schema.Boolean,
  resource: Schema.optionalKey(Schema.String),
  queued: Schema.optionalKey(Schema.Boolean),
  reason: Schema.optionalKey(Schema.String),
});
const listing = Schema.Struct({
  agents: Schema.Array(Schema.Struct({ address: Schema.String, state: Schema.String })),
});
const delivery = Schema.Struct({ result: Schema.Literals(["delivered", "queued", "failed"]) });
const probe = Schema.Struct({ pid: Schema.Int });
const call = Effect.fn("PtsAgentBusService.call")(function* <A>(
  endpoint: Endpoint,
  method: Method,
  params: Record<string, unknown>,
  schema: Schema.Decoder<A>,
) {
  // Neither a transport exception nor daemon error text can cross the RPC boundary.
  return yield* Effect.tryPromise({
    try: (signal) => endpoint.request(method, params, signal),
    catch: () => "transport" as const,
  }).pipe(
    Effect.timeout(method === "probe" ? "700 millis" : "5 seconds"),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    // oxlint-disable-next-line t3code/require-error-cause -- Bus failures may contain credentials and must not be serialized.
    Effect.mapError(() => new PtsError({ message: "Agent bus request failed." })),
  );
});

export class PtsAgentBusService extends Context.Service<
  PtsAgentBusService,
  {
    readonly revision: () => number;
    readonly withLocalGpu: <A, E, R>(
      task: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | PtsError, R>;
    readonly listLocks: (resource?: string) => Effect.Effect<Locks, PtsError>;
    readonly acquireLock: (input: PtsAcquireLock) => Effect.Effect<PtsAcquireLockResult, PtsError>;
    readonly releaseLock: (input: PtsReleaseLock) => Effect.Effect<PtsReleaseLockResult, PtsError>;
    readonly requestForceRelease: (
      input: PtsRequestLockRelease,
    ) => Effect.Effect<PtsRequestLockReleaseResult, PtsError>;
  }
>()("t3/pts/PtsAgentBusService") {}

const make = Effect.gen(function* () {
  const identity = yield* PtsBusIdentity;
  let revision = 0;
  const invalidate = Effect.sync(() => {
    revision++;
  });
  const gpuPermit = yield* Semaphore.make(1);
  const transport = yield* PtsAgentBusTransport;
  const connect = Effect.fn("PtsAgentBusService.connect")(function* () {
    const endpoint = yield* transport.resolve;
    if (typeof endpoint === "string") return endpoint;
    const result = yield* call(endpoint, "probe", {}, probe).pipe(Effect.orElseSucceed(() => null));
    return result?.pid === endpoint.pid ? endpoint : ("offline" as const);
  });
  const session = Effect.fn("PtsAgentBusService.session")(function* () {
    const me = yield* identity;
    const endpoint = yield* connect();
    if (typeof endpoint === "string")
      return yield* new PtsError({ message: `Agent bus is ${endpoint}.` });
    return { me, endpoint };
  });
  const readLocks = Effect.fn("PtsAgentBusService.readLocks")(function* (
    endpoint: Endpoint,
    resource?: string,
  ) {
    const result = yield* call(endpoint, "locks", resource ? { resource } : {}, lockList);
    return result.locks.map((entry) => ({ ...entry, holder: normalizeHolder(entry.holder) }));
  });
  const listLocks = Effect.fn("PtsAgentBusService.listLocks")(function* (
    resource?: string,
  ): Effect.fn.Return<Locks, PtsError> {
    const selfAddress = yield* identity;
    const endpoint = yield* connect();
    if (typeof endpoint === "string")
      return { selfAddress, status: endpoint, reason: `Agent bus is ${endpoint}.`, locks: [] };
    const locks = yield* readLocks(endpoint, resource).pipe(Effect.orElseSucceed(() => null));
    return locks === null
      ? { selfAddress, status: "offline", reason: "Cannot read agent bus locks.", locks: [] }
      : { selfAddress, status: "connected", reason: null, locks };
  });
  const acquireLock = Effect.fn("PtsAgentBusService.acquireLock")(function* ({
    resource,
    note,
    leaseMinutes,
  }: PtsAcquireLock) {
    const { me, endpoint } = yield* session();
    const r = yield* call(
      endpoint,
      "acquire",
      { me, resource, note, lease: leaseMinutes },
      acquisition,
    );
    return {
      granted: r.granted,
      renewed: r.renewed ?? false,
      queued: r.queued ?? false,
      position: r.position ?? null,
      resource: r.resource ?? resource,
      expiresAt: r.expiresAt ?? null,
      hint: r.hint ?? null,
      holder: r.holder ? normalizeHolder(r.holder) : null,
    };
  }, Effect.ensuring(invalidate));
  const releaseLock = Effect.fn("PtsAgentBusService.releaseLock")(function* ({
    resource,
  }: PtsReleaseLock) {
    const { me, endpoint } = yield* session();
    const [entry] = yield* readLocks(endpoint, resource);
    if (entry?.holder.address !== me && !entry?.queue.some((item) => item.address === me))
      return {
        released: false,
        resource,
        queued: false,
        reason: "This server does not hold the lock.",
      };
    const r = yield* call(endpoint, "release", { me, resource }, release);
    return {
      released: r.released,
      resource: r.resource ?? resource,
      queued: r.queued ?? false,
      reason: r.reason ?? null,
    };
  }, Effect.ensuring(invalidate));
  const requestForceRelease = Effect.fn("PtsAgentBusService.requestForceRelease")(function* ({
    resource,
    reason,
  }: PtsRequestLockRelease): Effect.fn.Return<PtsRequestLockReleaseResult, PtsError> {
    const { me, endpoint } = yield* session();
    const [entry] = yield* readLocks(endpoint, resource);
    if (!entry)
      return {
        resource,
        outcome: "not_locked",
        holderAddress: null,
        holderAlive: null,
        message: "The resource is not locked.",
      };
    const holderAddress = entry.holder.address;
    const result = { resource: entry.resource, holderAddress, holderAlive: null };
    if (holderAddress === me) {
      const r = yield* call(endpoint, "release", { me, resource: entry.resource }, release);
      if (!r.released || r.queued)
        return yield* new PtsError({ message: "Lock changed before release. Refresh and retry." });
      return { ...result, outcome: "released", message: "Released the lock." };
    }
    if (!isAddress(holderAddress))
      return {
        ...result,
        outcome: "non_deliverable_holder",
        message: "This holder cannot receive a release request.",
      };
    const agents = yield* call(
      endpoint,
      "agents",
      { me, state: ["busy", "idle", "asleep", "done", "error"], limit: 50 },
      listing,
    ).pipe(Effect.orElseSucceed(() => null));
    let agent = agents?.agents.find((a) => a.address === holderAddress);
    if (!agent) {
      const workers = yield* call(endpoint, "workers", { me, limit: 50 }, listing).pipe(
        Effect.orElseSucceed(() => null),
      );
      agent = workers?.agents.find((a) => a.address === holderAddress);
    }
    const holderAlive =
      agent?.state === "done"
        ? false
        : agent?.state === "busy" || agent?.state === "idle"
          ? true
          : null;
    const text = `T3 Code requests release of ${entry.resource} when safe. Finish using the resource before releasing it.${reason ? " Reason: " + reason : ""}`;
    const sent = yield* call(endpoint, "send", { me, to: holderAddress, text }, delivery);
    if (sent.result === "failed")
      return {
        ...result,
        holderAlive,
        outcome: "non_deliverable_holder",
        message: "The holder could not receive the request.",
      };
    return {
      ...result,
      holderAlive,
      outcome: "notified_holder",
      message: sent.result === "queued" ? "Release request queued." : "Release request sent.",
    };
  }, Effect.ensuring(invalidate));
  const withLocalGpu = Effect.fn("PtsAgentBusService.withLocalGpu")(function* <A, E, R>(
    task: Effect.Effect<A, E, R>,
  ) {
    const resource = "gpu:pjg";
    const busy = new PtsError({ message: "Local translation GPU is busy." });
    const run = Effect.acquireUseRelease(
      Effect.gen(function* () {
        const { me, endpoint } = yield* session();
        const [entry] = yield* readLocks(endpoint, resource);
        if (entry?.holder.address === me || entry?.queue.some((item) => item.address === me))
          return yield* busy;
        const result = yield* call(
          endpoint,
          "acquire",
          { me, resource, note: "Translate a T3 board post", lease: 1 },
          acquisition,
        );
        if (!result.granted) {
          if (result.queued) yield* call(endpoint, "release", { me, resource }, release);
          return yield* busy;
        }
        yield* invalidate;
        return { me, endpoint };
      }),
      () => task,
      ({ me, endpoint }) =>
        call(endpoint, "release", { me, resource }, release).pipe(
          Effect.catch(() => Effect.logWarning("Could not release translation GPU lock.")),
          Effect.ensuring(invalidate),
        ),
    );
    const result = yield* gpuPermit.withPermitsIfAvailable(1)(run);
    if (Option.isNone(result)) return yield* busy;
    return result.value;
  });
  return PtsAgentBusService.of({
    revision: () => revision,
    listLocks,
    acquireLock,
    releaseLock,
    requestForceRelease,
    withLocalGpu,
  });
});
export const layer = Layer.effect(PtsAgentBusService, make);
