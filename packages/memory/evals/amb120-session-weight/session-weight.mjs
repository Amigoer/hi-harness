// Evaluation-only hook called after chunk-level fusion, before age weighting and truncation.
// Each entry in ranks represents one eligible chunk; memoryId identifies its source session.
export function applySessionWeight(ranks, enabled) {
  if (!enabled) return;

  const sessions = new Map();
  for (const { hit, score } of ranks.values()) {
    const id = hit.memoryId;
    if (!sessions.has(id)) sessions.set(id, []);
    sessions.get(id).push(score);
  }

  const strongest = [...sessions].map(([id, scores]) => [
    id,
    scores
      .sort((a, b) => b - a)
      .slice(0, 5)
      .reduce((sum, value) => sum + value, 0),
  ]);
  strongest.sort(([idA, a], [idB, b]) => b - a || idA.localeCompare(idB));
  const bonuses = new Map(strongest.map(([id], index) => [id, 0.5 / (11 + index)]));
  for (const rank of ranks.values()) rank.score += bonuses.get(rank.hit.memoryId);
}
