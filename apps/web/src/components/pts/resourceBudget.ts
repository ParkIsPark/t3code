import type { PtsResourceBudgetSettings, PtsResourceSnapshot } from "@t3tools/contracts/pts";

export type MetricTone = "ok" | "warn" | "exceeded";

/** Warns within 5 points of the limit, as the server does. */
export const metricTone = (percent: number, limit: number): MetricTone =>
  percent > limit ? "exceeded" : percent >= limit - 5 ? "warn" : "ok";

/** The server's own budget sums, redone here so an unsaved limit shows its effect at once. */
export function previewBudget(
  { host, gpu, budget }: Pick<PtsResourceSnapshot, "host" | "gpu" | "budget">,
  settings: PtsResourceBudgetSettings,
) {
  // Starts from the server's own sum, which also counts sessions still starting up.
  const projectedRamPercent =
    budget.projectedNewSessionRamPercent +
    (100 * (settings.estimatedSessionRamMb - budget.settings.estimatedSessionRamMb)) /
      host.ramTotalMb;
  const projectedVramPercent =
    gpu.totalVramMb > 0
      ? (100 * (gpu.totalVramUsedMb + settings.estimatedLocalModelVramMb)) / gpu.totalVramMb
      : null;
  const ramOver = projectedRamPercent > settings.maxRamPercent;
  const vramOver = projectedVramPercent !== null && projectedVramPercent > settings.maxVramPercent;
  const blocks = settings.enforcementMode === "block";
  return {
    projectedRamPercent,
    projectedVramPercent,
    ramOver,
    vramOver,
    cpuOver: host.cpuPercent !== null && host.cpuPercent > settings.maxCpuPercent,
    /** RAM holds back sessions and GPU memory holds back local models; CPU is only reported. */
    blocksNewSession: blocks && ramOver,
    blocksLocalModel: blocks && vramOver,
  };
}
