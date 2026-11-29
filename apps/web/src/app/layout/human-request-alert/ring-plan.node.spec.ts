/** Run: node scripts/test-web.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterRing, planRing, REMINDER_MS, type RingState } from './ring-plan';

const empty: RingState = { rung: [], lastRingAt: 0 };
const T = 1_000_000_000;

test('a new alert rings once; the next polls (every 10 s) stay silent', () => {
  let p = planRing(['h:a'], empty, T);
  assert.equal(p.action, 'new');
  let s = afterRing(p.state, p.mark, T);
  for (let t = T + 10_000; t < T + REMINDER_MS; t += 10_000) {
    p = planRing(['h:a'], s, t);
    assert.equal(p.action, 'none', `at +${(t - T) / 1000}s`);
    s = p.state;
  }
});

test('reminder at most every 2 minutes while still open, then silence again', () => {
  let s = afterRing(empty, ['h:a'], T);
  const p = planRing(['h:a'], s, T + REMINDER_MS);
  assert.equal(p.action, 'reminder');
  s = afterRing(p.state, p.mark, T + REMINDER_MS);
  assert.equal(planRing(['h:a'], s, T + REMINDER_MS + 60_000).action, 'none');
  assert.equal(planRing(['h:a'], s, T + 2 * REMINDER_MS).action, 'reminder');
});

test('page change / reload with the stored state does not ring again', () => {
  const stored = JSON.parse(JSON.stringify(afterRing(empty, ['h:a', 'p:o1'], T))) as RingState;
  assert.equal(planRing(['p:o1', 'h:a'], stored, T + 5_000).action, 'none');
});

test('another new alert rings at once, even inside the 2 minutes', () => {
  const s = afterRing(empty, ['h:a'], T);
  const p = planRing(['h:a', 'p:o1'], s, T + 20_000);
  assert.equal(p.action, 'new');
  assert.deepEqual(p.mark, ['p:o1']);
});

test('an alert that went away and comes back rings again; nothing open → no reminder', () => {
  let s = afterRing(empty, ['h:a'], T);
  const gone = planRing([], s, T + REMINDER_MS * 3);
  assert.equal(gone.action, 'none');
  s = gone.state;
  assert.deepEqual(s.rung, []);
  assert.equal(planRing(['h:a'], s, T + REMINDER_MS * 3 + 10_000).action, 'new');
});

test('a blocked sound (not marked) is tried again on the next poll', () => {
  const p1 = planRing(['h:a'], empty, T);
  // not played → afterRing not called
  assert.equal(planRing(['h:a'], p1.state, T + 10_000).action, 'new');
});
