import * as Layer from "effect/Layer";
import * as Board from "./PtsBoardService.ts";
import * as Items from "./PtsProjectItemService.ts";
import * as Meta from "./PtsProjectMetaService.ts";
import * as Settings from "./PtsSettingsService.ts";

export const layer = Layer.mergeAll(Board.layer, Items.layer, Meta.layer).pipe(
  Layer.provideMerge(Settings.layer),
);
