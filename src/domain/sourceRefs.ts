import type { SourceRef } from "../contracts/common.js";

export function mergeSourceRefs(
  left: readonly SourceRef[],
  right: readonly SourceRef[],
): readonly SourceRef[] {
  const seen = new Set<string>();
  const merged: SourceRef[] = [];
  for (const ref of [...left, ...right]) {
    const key = `${ref.source_kind}\u0000${ref.source_id}\u0000${ref.object_revision ?? 0}\u0000${ref.observed_at}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(ref);
    }
  }
  return merged;
}

export function maxSourceRevision(refs: readonly SourceRef[]): number {
  let maximum = 0;
  for (const ref of refs) {
    if (ref.object_revision !== undefined && ref.object_revision > maximum) {
      maximum = ref.object_revision;
    }
  }
  return maximum;
}
