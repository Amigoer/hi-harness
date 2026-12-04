import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { petGrids, petManifestSchema } from '../dist/index.js';

for (const name of ['blue-cat', 'hi']) {
  test(`Pet ${name} accepts an optional forward pose as a frame or standalone image`, async () => {
    const manifest = JSON.parse(
      await readFile(new URL(`../../../plugins/pets/${name}/pet.json`, import.meta.url), 'utf8'),
    );
    const { lookForward: configured, ...legacy } = petManifestSchema.parse(manifest).pet;
    if (name === 'hi') assert.equal(configured, 16);
    const parse = (pet) => petManifestSchema.parse({ ...manifest, pet }).pet;
    assert.equal(parse(legacy).lookForward, undefined);
    assert.equal(parse({ ...legacy, lookForward: 0 }).lookForward, 0);
    for (const path of ['assets/forward.png', 'assets/forward.gif']) {
      const pet = parse({ ...legacy, lookForward: path });
      assert.deepEqual(petGrids(pet).at(-1), {
        atlas: path,
        columns: 1,
        rows: 1,
        animated: path.endsWith('.gif'),
      });
    }
    for (const invalid of [legacy.atlas, '../forward.gif', legacy.columns * legacy.rows]) {
      assert.equal(
        petManifestSchema.safeParse({ ...manifest, pet: { ...legacy, lookForward: invalid } })
          .success,
        false,
      );
    }
  });
}
