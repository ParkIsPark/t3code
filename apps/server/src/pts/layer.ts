import * as Layer from "effect/Layer";
import * as Board from "./PtsBoardService.ts";
import * as Items from "./PtsProjectItemService.ts";
import * as Settings from "./PtsSettingsService.ts";

export const layer = Layer.merge(Board.layer, Items.layer).pipe(Layer.provideMerge(Settings.layer));
