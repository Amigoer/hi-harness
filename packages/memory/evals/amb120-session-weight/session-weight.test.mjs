import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applySessionWeight } from './session-weight.mjs';

test('only the five strongest eligible chunks vote; all existing chunks receive the bonus', () => {
  const rows = [
    ['z', 1],
    ['z', 1],
    ['z', 1],
    ['z', 1],
    ['z', 1],
    ['z', 1],
    ['a', 5],
    ['b', 5.5],
  ];
  const ranks = new Map(
    rows.map(([memoryId, score], index) => [index, { hit: { memoryId }, score }]),
  );
  applySessionWeight(ranks, false);
  assert.deepEqual(
    [...ranks.values()].map((row) => row.score),
    rows.map(([, score]) => score),
  );
  applySessionWeight(ranks, true);
  const places = { b: 1, a: 2, z: 3 };
  assert.deepEqual(
    [...ranks.values()].map((row) => row.score),
    rows.map(([id, score]) => score + 0.5 / (10 + places[id])),
  );
});
