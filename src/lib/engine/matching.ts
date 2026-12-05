/**
 * Picks one product (or customer) from fuzzy-search candidates when the words make it clear:
 * an exact name, a single candidate, or exactly one candidate containing every word typed
 * ("rebar y10" → "Rebar Y10 6m", not "Rebar Y12 6m").
 */
export function clearWinner<T extends { name: string }>(query: string, candidates: T[]): T | null {
  if (candidates.length === 0) return null;
  const q = query.trim().toLowerCase();
  const exact = candidates.find((c) => c.name.toLowerCase() === q);
  if (exact) return exact;
  if (candidates.length === 1) return candidates[0];
  const words = q.split(/[^a-z0-9.]+/).filter((w) => w.length >= 2);
  if (words.length === 0) return null;
  const containsAll = candidates.filter((c) => {
    const name = c.name.toLowerCase();
    return words.every((w) => name.includes(w));
  });
  return containsAll.length === 1 ? containsAll[0] : null;
}
