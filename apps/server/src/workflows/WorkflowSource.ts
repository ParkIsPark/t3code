import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";

// A leading dot is how a file is kept out: a draft being checked, an editor's swap file.
// One name in the folder, never a path: the name is also the key a save and a removal go by.
export const DEFINITION_FILE = /^[A-Za-z0-9_][\w.-]*\.(ts|mts|js|mjs)$/;

export const workflowSource = Effect.fn("WorkflowSource.resolve")(function* (workflowsDir: string) {
  const override = yield* Config.String("T3CODE_WORKFLOWS").pipe(Config.option);
  return Option.getOrElse(override, () => workflowsDir);
});

export function definitionLocation(path: Path.Path, where: string) {
  const target = path.resolve(where);
  const single = DEFINITION_FILE.test(path.basename(target));
  return { target, single, directory: single ? path.dirname(target) : target };
}
