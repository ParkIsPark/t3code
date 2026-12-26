import { PtsError, PtsSwarmSettings, type PtsSettingsPatch } from "@t3tools/contracts/pts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as NodeUtil from "node:util";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ServerConfig from "../config.ts";

export class PtsSettingsService extends Context.Service<
  PtsSettingsService,
  {
    readonly revision: () => number;
    readonly get: () => Effect.Effect<PtsSwarmSettings, PtsError>;
    readonly compareAndPatch: (
      expected: PtsSettingsPatch,
      patch: PtsSettingsPatch,
    ) => Effect.Effect<PtsSwarmSettings, PtsError>;
    readonly patch: (patch: PtsSettingsPatch) => Effect.Effect<PtsSwarmSettings, PtsError>;
  }
>()("t3/pts/PtsSettingsService") {}

const DEFAULT_PTS_SWARM_SETTINGS = Schema.decodeSync(PtsSwarmSettings)({});
const settingsJson = Schema.fromJsonString(PtsSwarmSettings);
const parseSettings = Schema.decodeEffect(settingsJson);
const decodeSettings = Schema.decodeEffect(PtsSwarmSettings);
const encodeSettings = Schema.encodeEffect(settingsJson);
const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, "pts-settings.json");
  let revision = 0;
  const lock = yield* Semaphore.make(1);
  const get = Effect.fn("PtsSettingsService.get")(
    function* () {
      const text = yield* fs.readFileString(filePath).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed("{}"),
        ),
      );
      return yield* parseSettings(text).pipe(
        Effect.catch(() =>
          Effect.logWarning("Invalid pts-settings.json. Using default swarm settings.").pipe(
            Effect.as(DEFAULT_PTS_SWARM_SETTINGS),
          ),
        ),
      );
    },
    Effect.mapError((cause) => new PtsError({ message: "Cannot read swarm settings.", cause })),
  );
  const compareAndPatch = Effect.fn("PtsSettingsService.compareAndPatch")(function* (
    expected: PtsSettingsPatch,
    input: PtsSettingsPatch,
  ) {
    const current = yield* get();
    for (const key of Object.keys(expected) as (keyof PtsSettingsPatch)[]) {
      if (!NodeUtil.isDeepStrictEqual(current[key], expected[key]))
        return yield* new PtsError({ message: "The renewal target has changed since review." });
    }
    const next = yield* decodeSettings({
      ...current,
      ...input,
      translate: { ...current.translate, ...input.translate },
      resources: { ...current.resources, ...input.resources },
    }).pipe(
      Effect.mapError((cause) => new PtsError({ message: "Invalid swarm settings.", cause })),
    );
    yield* writeFileStringAtomically({
      filePath,
      contents:
        (yield* encodeSettings(next).pipe(
          Effect.mapError(
            (cause) => new PtsError({ message: "Cannot encode swarm settings.", cause }),
          ),
        )) + "\n",
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError((cause) => new PtsError({ message: "Cannot save swarm settings.", cause })),
    );
    revision++;
    return next;
  }, lock.withPermits(1));
  const patch = Effect.fn("PtsSettingsService.patch")((input: PtsSettingsPatch) =>
    compareAndPatch({}, input),
  );
  return PtsSettingsService.of({ get, patch, compareAndPatch, revision: () => revision });
});
export const layer = Layer.effect(PtsSettingsService, make);
