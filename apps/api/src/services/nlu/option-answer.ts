import { foldTr } from './flow-text-signals';

/**
 * OPTION_SELECTION answers that are not one exact option name.
 *
 * 28.11 copy-env run: "pesto pesto köri" (three picks in one message),
 * "evet o işte kremalı mantarlı" (the option inside a sentence) and
 * "pepironi" (a typo) all got "Seçiminizi anlayamadım" — and every later
 * message too, so the order was stuck at the first step.
 *
 * Pure, LLM-free: finds the open options named in the text, in text order,
 * repeats included ("pesto pesto", "2 pesto", "iki pesto", "2x pesto").
 * Longest names first, so "Margherita Mantarlı" is not also read as
 * "Margherita", "Büyük Ayran" not as "Ayran", "Damla Su" not as "Su".
 */

export interface OpenOption {
  name: string;
}

const NUMBER_WORDS: Record<string, number> = {
  bir: 1, iki: 2, uc: 3, dort: 4, one: 1, two: 2, three: 3, four: 4, tek: 1, cift: 2,
};

function tokens(text: string): string[] {
  return foldTr(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Small edit distance (bounded), for typo tolerance on longer words. */
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  const prev = new Array(b.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    let rowMin = prev[0];
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
      rowMin = Math.min(rowMin, prev[j]);
    }
    if (rowMin > max) return false;
  }
  return prev[b.length] <= max;
}

function wordMatches(typed: string, want: string): boolean {
  if (typed === want) return true;
  // Turkish suffixes on the last word: "pestoyu", "köriden", "napolitanı"
  if (want.length >= 4 && typed.startsWith(want) && typed.length - want.length <= 3) return true;
  if (want.length >= 5) return within(typed, want, want.length >= 8 ? 2 : 1);
  return false;
}

/**
 * Option names found in `text`, in order, with repeats. Each returned value is
 * one of `options[].name` exactly. Empty when nothing matches.
 */
export function parseOptionPicks(text: string, options: OpenOption[]): string[] {
  const ts = tokens(text);
  if (ts.length === 0 || options.length === 0) return [];
  const opts = options
    .map((o) => ({ name: o.name, ws: tokens(o.name) }))
    .filter((o) => o.ws.length > 0)
    .sort((a, b) => b.ws.length - a.ws.length || b.ws.join('').length - a.ws.join('').length);

  const used = new Array(ts.length).fill(false);
  const hits: Array<{ at: number; name: string; count: number }> = [];
  for (const o of opts) {
    for (let i = 0; i + o.ws.length <= ts.length; i++) {
      if (used.slice(i, i + o.ws.length).some(Boolean)) continue;
      const ok = o.ws.every((w, k) => wordMatches(ts[i + k], w));
      if (!ok) continue;
      // A one-word option of ≤3 letters ("su") only as a whole word, never by typo
      if (o.ws.length === 1 && o.ws[0].length <= 3 && ts[i] !== o.ws[0]) continue;
      for (let k = 0; k < o.ws.length; k++) used[i + k] = true;
      // multiplier right before: "2 pesto", "2x pesto", "iki pesto"
      let count = 1;
      const before = ts[i - 1];
      if (before !== undefined && !used[i - 1]) {
        const m = before.match(/^(\d)x?$/);
        if (m) count = Math.max(1, Math.min(4, Number(m[1])));
        else if (NUMBER_WORDS[before]) count = NUMBER_WORDS[before];
      }
      hits.push({ at: i, name: o.name, count });
    }
  }
  return hits
    .sort((a, b) => a.at - b.at)
    .flatMap((h) => new Array(h.count).fill(h.name));
}

/** "aynısı", "aynısından olsun", "o da aynı", "the same", "same again": repeat the previous pick. */
export function isSameAgainAnswer(text: string): boolean {
  const ws = tokens(text);
  return ws.some((w) => w.startsWith('ayni')) || /\bsame\b/.test(foldTr(text));
}
