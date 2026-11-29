/**
 * When the panel alert may make a sound (manager 29.11.2026, after the owner
 * heard a test panel ringing again and again):
 *  - a NEW alert (person request / order that never reached the POS) rings
 *    once — 3 beeps;
 *  - after that only the banner and the badge stay; while anything is still
 *    open a single-beep reminder at most every 2 minutes;
 *  - what has rung is remembered for the browser session (sessionStorage),
 *    so moving between pages or reloading does not ring again.
 * Pure: no DOM, no clock — tested in ring-plan.node.spec.ts.
 */
export const REMINDER_MS = 2 * 60 * 1000;

export interface RingState {
  rung: string[];
  lastRingAt: number;
}

export interface RingPlan {
  action: 'new' | 'reminder' | 'none';
  /** Keys that count as rung once the sound has really played (or sound is off). */
  mark: string[];
  /** State with gone alerts forgotten (they ring again if they come back). */
  state: RingState;
}

export function planRing(live: string[], prev: RingState, now: number, reminderMs = REMINDER_MS): RingPlan {
  const alive = new Set(live);
  const rung = prev.rung.filter((k) => alive.has(k));
  const state: RingState = { rung, lastRingAt: prev.lastRingAt };
  const fresh = live.filter((k) => !rung.includes(k));
  if (fresh.length > 0) return { action: 'new', mark: fresh, state };
  if (live.length > 0 && now - prev.lastRingAt >= reminderMs) return { action: 'reminder', mark: [], state };
  return { action: 'none', mark: [], state };
}

/** After the sound really played (or sound is off): remember the keys and the time. */
export function afterRing(state: RingState, mark: string[], now: number): RingState {
  return { rung: [...new Set([...state.rung, ...mark])], lastRingAt: now };
}
