import * as Watchers from "./PtsWatcherService.ts";
import * as Monitor from "./PtsStallMonitor.ts";
import * as Guard from "./PtsBusGuardProbe.ts";
import * as Renewal from "./PtsRenewalWorkflows.ts";
import * as Chat from "./PtsProjectChatService.ts";
import * as Policy from "./ProjectRuntimePolicy.ts";
import * as Layer from "effect/Layer";
import * as Board from "./PtsBoardService.ts";
import * as Items from "./PtsProjectItemService.ts";
import * as Meta from "./PtsProjectMetaService.ts";
import * as Settings from "./PtsSettingsService.ts";
import * as Bus from "./PtsAgentBusService.ts";
import * as Gpu from "./PtsGpuTelemetry.ts";
import * as Resources from "./PtsResourceService.ts";

export const layerResources = Resources.layer.pipe(
  Layer.provide(Gpu.layer.pipe(Layer.provide(Gpu.layerProbe))),
  Layer.provideMerge(
    Bus.layer.pipe(Layer.provide(Layer.merge(Bus.layerTransport, Bus.layerIdentity))),
  ),
  Layer.provideMerge(Settings.layer),
);

export const layer = Layer.mergeAll(Board.layer, Items.layer, Chat.layer).pipe(
  Layer.provideMerge(Meta.layer),
  Layer.provideMerge(Policy.layerTurnContext),
  Layer.provideMerge(layerResources),
  Layer.provideMerge(Policy.layer),
);

export const layerWatchers = Layer.merge(Watchers.layer, Monitor.layerLoop).pipe(
  Layer.provideMerge(Monitor.layer),
  Layer.provideMerge(Renewal.layer),
  Layer.provide(Guard.layer.pipe(Layer.provide(Guard.layerQuery))),
  Layer.provideMerge(layer),
);
