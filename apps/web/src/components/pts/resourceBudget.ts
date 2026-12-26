import type { PtsResourceBudgetSettings, PtsResourceSnapshot } from "@t3tools/contracts/pts";

export type MetricTone = "ok" | "warn" | "exceeded";

/** Warns within 5 points of the limit, as the server does. */
export const metricTone = (percent: number, limit: number): MetricTone =>
  percent > limit ? "exceeded" : percent >= limit - 5 ? "warn" : "ok";

/** The server's own budget sums, redone here so an unsaved limit shows its effect at once. */
export function previewBudget(
  { host, gpu }: Pick<PtsResourceSnapshot, "host" | "gpu">,
  settings: PtsResourceBudgetSettings,
) {
  const projectedRamPercent =
    host.ramPercent + (100 * settings.estimatedSessionRamMb) / host.ramTotalMb;
  const ramOver = projectedRamPercent > settings.maxRamPercent;
  return {
    projectedRamPercent,
    projectedVramPercent:
      gpu.totalVramMb > 0
        ? (100 * (gpu.totalVramUsedMb + settings.estimatedLocalModelVramMb)) / gpu.totalVramMb
        : null,
    ramOver,
    vramOver: gpu.vramPercent !== null && gpu.vramPercent > settings.maxVramPercent,
    cpuOver: host.cpuPercent !== null && host.cpuPercent > settings.maxCpuPercent,
    /** RAM alone holds a session back; VRAM and CPU are only reported. */
    blocksNewSession: settings.enforcementMode === "block" && ramOver,
  };
}
