import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as Settings from "./PtsSettingsService.ts";

it.effect("persists validated nested patches separately from upstream server settings", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const service = Settings.layer.pipe(Layer.provide(ServerConfig.layer(config)));
    const expected = yield* Effect.gen(function* () {
      const settings = yield* Settings.PtsSettingsService;
      const defaults = yield* settings.get();
      assert.deepEqual(defaults, {
        resources: {
          enforcementMode: "observe",
          maxRamPercent: 85,
          maxVramPercent: 90,
          maxCpuPercent: 90,
          estimatedSessionRamMb: 1024,
          estimatedLocalModelVramMb: 8192,
          agentBusAddress: "codex:t3code-ui",
        },
        language: "en",
        defaultScale: "auto",
        maxWorking: 4,
        retireAfterMinutes: 10,
        pingPongLimit: 3,
        review: "cross",
        worktree: "share",
        promotable: ["decision", "finding", "artifact"],
        boardRetention: "thread",
        translate: {
          when: "demand",
          targets: ["board", "activity"],
          model: "gemma-26b",
          keepKoreanArtifacts: true,
        },
      });
      const path = yield* Path.Path;
      for (const invalid of ["{", '{"maxWorking":9}']) {
        yield* fs.writeFileString(path.join(config.stateDir, "pts-settings.json"), invalid);
        assert.deepEqual(yield* settings.get(), defaults);
      }
      yield* fs.writeFileString(
        path.join(config.stateDir, "pts-settings.json"),
        '{"maxWorking":7}',
      );
      assert.deepEqual(yield* settings.get(), { ...defaults, maxWorking: 7 });
      yield* settings.patch({ translate: { model: "local" }, resources: { maxRamPercent: 80 } });
      yield* settings.patch({ resources: { enforcementMode: "block" } });
      assert.equal(
        (yield* Effect.flip(settings.patch({ resources: { agentBusAddress: "bus:generate" } })))
          ._tag,
        "PtsError",
      );
      assert.equal(
        (yield* Effect.flip(settings.patch({ resources: { maxRamPercent: 96 } })))._tag,
        "PtsError",
      );
      const saved = yield* settings.patch({ translate: { when: "off" }, maxWorking: 6 });
      assert.deepEqual(saved.resources, {
        ...defaults.resources,
        maxRamPercent: 80,
        enforcementMode: "block",
      });
      assert.deepEqual(saved.translate, { ...defaults.translate, model: "local", when: "off" });
      assert.equal((yield* Effect.flip(settings.patch({ maxWorking: 9 })))._tag, "PtsError");
      return saved;
    }).pipe(Effect.provide(service));
    const reloaded = yield* Effect.flatMap(Settings.PtsSettingsService, (s) => s.get()).pipe(
      Effect.provide(service),
    );
    assert.deepEqual(reloaded, expected);
    assert.isFalse(yield* fs.exists(config.settingsPath));
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "pts-settings-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
