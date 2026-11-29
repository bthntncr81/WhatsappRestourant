/**
 * Worker POS retry loop (review 29.11): its own "running" flag — a tick that
 * waits on slow POS answers is never overlapped by the next one — and every
 * order is dated with its own `new Date()`, not the tick's start.
 * Run: node scripts/test-api.mjs worker-pos-retry
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { singleFlight } from '../single-flight';

test('singleFlight: a call while the previous run is going is skipped; the next one after it runs', async () => {
  let runs = 0;
  let release!: () => void;
  const tick = singleFlight(async () => {
    runs += 1;
    await new Promise<void>((r) => (release = r));
    return runs;
  });
  const first = tick();
  assert.equal(await tick(), undefined, 'overlapping call skipped');
  assert.equal(await tick(), undefined);
  assert.equal(runs, 1);
  release();
  assert.equal(await first, 1);
  const third = tick();
  release();
  assert.equal(await third, 2, 'runs again once the previous one ended');
});

test('singleFlight: a run that throws clears the flag', async () => {
  let n = 0;
  const tick = singleFlight(async () => {
    n += 1;
    if (n === 1) throw new Error('db down');
    return n;
  });
  await assert.rejects(tick(), /db down/);
  assert.equal(await tick(), 2);
});

test('worker main.ts: the POS retry runs in its own singleFlight loop, not inside the inactivity loop', () => {
  const apiSrc = process.env.API_SRC_DIR || path.resolve(__dirname, '..', '..');
  const src = fs.readFileSync(path.resolve(apiSrc, '..', '..', 'worker', 'src', 'main.ts'), 'utf8');
  assert.equal(src.match(/retryPosPushes\(/g)?.length, 1, 'retryPosPushes called once');
  const guarded = src.match(/const (\w+) = singleFlight\(async \(\) => \{[\s\S]*?retryPosPushes\(\)[\s\S]*?\n\}\);/);
  assert.ok(guarded, 'retryPosPushes is wrapped in singleFlight');
  assert.ok(new RegExp(`setInterval\\(${guarded![1]}, `).test(src), 'the guarded tick has its own interval');
  const inactivity = src.slice(src.indexOf('async function processInactivityTimeouts'), src.indexOf('const POS_RETRY_INTERVAL_MS'));
  assert.ok(inactivity.length > 0 && !inactivity.includes('retryPosPushes'), 'not inside processInactivityTimeouts');
  // the other loops are unchanged
  for (const loop of ['processCampaignSends', 'syncProfiles', 'processInactivityTimeouts', 'processSubscriptionLifecycle', 'syncPosMenus']) {
    assert.ok(new RegExp(`setInterval\\(${loop}, `).test(src), loop);
  }
});
