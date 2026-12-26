import * as Chat from "./PtsProjectChatService.ts";
import * as Policy from "./ProjectRuntimePolicy.ts";
import * as Layer from "effect/Layer";
import * as Board from "./PtsBoardService.ts";
import * as Items from "./PtsProjectItemService.ts";
import * as Meta from "./PtsProjectMetaService.ts";
import * as Settings from "./PtsSettingsService.ts";

export const layer = Layer.mergeAll(Board.layer, Items.layer, Chat.layer).pipe(
  Layer.provideMerge(Meta.layer),
  Layer.provideMerge(Settings.layer),
  Layer.provide(Policy.layer),
);
