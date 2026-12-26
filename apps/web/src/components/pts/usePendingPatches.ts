import { useState } from "react";

/**
 * Shows edits before their save settles, so a control never flickers back while one is on its way.
 * `save` must settle once `saved` holds the edit; a failed one then falls back to `saved`.
 */
export function usePendingPatches<Value, Patch>(
  saved: Value,
  merge: (value: Value, patch: Patch) => Value,
  save: (patch: Patch) => Promise<unknown>,
) {
  const [pending, setPending] = useState<readonly Patch[]>([]);
  const patch = async (change: Patch) => {
    setPending((current) => [...current, change]);
    await save(change);
    setPending((current) => current.filter((candidate) => candidate !== change));
  };
  return { value: pending.reduce(merge, saved), patch };
}
