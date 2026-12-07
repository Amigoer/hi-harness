import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopAnalytics } from './desktop-analytics.mjs';

const entry = './src/renderer/analytics.ts';

test('only a selected desktop adapter can request an HTTPS delivery path', () => {
  assert.equal(desktopAnalytics({}), undefined);
  assert.deepEqual(desktopAnalytics({ hhDesktopAnalytics: { entry } }), { entry });
  const remote = { entry, endpoint: 'https://events.example.com/v1/send/' };
  assert.deepEqual(desktopAnalytics({ hhDesktopAnalytics: remote }), remote);
  for (const endpoint of [
    'http://events.example.com/v1/send/',
    'https://*.example.com/track/',
    'https://events.example.com/',
    'https://events.example.com/track/ https://other.example.com/',
    'https://events.example.com/track/; script-src *',
    'https://credentials@events.example.com/track/',
    'https://events.example.com/track/?token=invalid',
  ])
    assert.throws(() => desktopAnalytics({ hhDesktopAnalytics: { entry, endpoint } }), /endpoint/);
  assert.throws(
    () => desktopAnalytics({ hhDesktopAnalytics: { entry: './src/../../outside.ts' } }),
    /entry/,
  );
});
