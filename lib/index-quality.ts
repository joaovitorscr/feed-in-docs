type Coverage = { count: number; truncated: boolean };

/** A partial rerun should never retire a more useful link. Older files may have no matching record. */
export function replacementRisk(next: Coverage & { failed: number }, previous?: Coverage) {
  if (next.truncated && !previous?.truncated) return "newly-truncated";
  if (next.failed && (!previous || next.count < previous.count)) return "missing-pages";
  if (previous && next.count * 2 < previous.count) return "shrank";
  return null;
}
