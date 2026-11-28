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
  // "mantarsız", "peynirsiz", "sucuksuz" are the opposite of the option (review 28.11)
  if (/(siz|suz)$/.test(typed) && !/(siz|suz)$/.test(want)) return false;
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

const NEG_AFTER = new Set(['olmasin', 'olmayacak', 'istemiyorum', 'istemiyoruz', 'degil', 'iptal', 'cikar', 'cikarin', 'cikarir', 'kaldir', 'kaldirin', 'yerine', 'vazgectim', 'sil', 'silin']);
const NEG_BEFORE = new Set(['no', 'not', 'without', 'instead', 'remove', 'cancel', 'drop', 'change', 'swap', 'replace', 'degistir']);

/**
 * Picks AND take-backs in one answer: "o zaman pesto olmasın napolitan yazın"
 * → remove Pesto, add Napolitan; "pesto yerine köri" → remove Pesto, add Köri;
 * "no pesto, napolitan instead" → remove Pesto, add Napolitan.
 */
export function parseOptionEdit(text: string, options: OpenOption[]): { add: string[]; remove: string[] } {
  const ts = tokens(text);
  const names = parseOptionPicks(text, options);
  if (names.length === 0) return { add: [], remove: [] };
  // Locate each pick again to read the words around it (same longest-first order).
  const opts = options.map((o) => ({ name: o.name, ws: tokens(o.name) })).filter((o) => o.ws.length > 0)
    .sort((a, b) => b.ws.length - a.ws.length);
  const used = new Array(ts.length).fill(false);
  const found: Array<{ at: number; end: number; name: string }> = [];
  for (const o of opts) {
    for (let i = 0; i + o.ws.length <= ts.length; i++) {
      if (used.slice(i, i + o.ws.length).some(Boolean)) continue;
      if (!o.ws.every((w, k) => wordMatches(ts[i + k], w))) continue;
      if (o.ws.length === 1 && o.ws[0].length <= 3 && ts[i] !== o.ws[0]) continue;
      for (let k = 0; k < o.ws.length; k++) used[i + k] = true;
      found.push({ at: i, end: i + o.ws.length, name: o.name });
    }
  }
  found.sort((a, b) => a.at - b.at);
  const add: string[] = [];
  const remove: string[] = [];
  const negated = (f: { at: number; end: number }) =>
    ts.slice(f.end, f.end + 2).some((w) => NEG_AFTER.has(w) || w.startsWith('istemi') || w.startsWith('olmasi')) ||
    NEG_BEFORE.has(ts[f.at - 1] ?? '') ||
    (['the', 'my', 'that'].includes(ts[f.at - 1] ?? '') && NEG_BEFORE.has(ts[f.at - 2] ?? '')) ||
    (ts[f.at - 2] === 'instead' && ts[f.at - 1] === 'of');
  for (const f of found) (negated(f) ? remove : add).push(f.name);
  // repeats ("2 pesto") come from parseOptionPicks; keep its multiplicity for added names
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  const addOut = add.flatMap((n) => {
    const c = counts.get(n) ?? 1;
    counts.set(n, 0);
    return new Array(Math.max(0, c)).fill(n);
  });
  return { add: addOut, remove };
}

const PICK_VERBS = /\b(olsun|alayim|alalim|alirim|yaz|yazin|yazar|istiyorum|isterim|sec|secelim|sectim|koy|koyun|take|want|ill|have|choose|pick|go with|give me|make it)\b/;
const QUESTION_WORDS = new Set(['mi', 'mu', 'midir', 'mudur', 'misin', 'musun', 'misiniz', 'musunuz', 'mi?']);
const QUESTION_STARTS = new Set(['what', 'how', 'is', 'are', 'does', 'do', 'can', 'which', 'whats', 'ne', 'nasil', 'kac', 'hangi', 'hangisi', 'acaba', 'neden', 'niye']);

/** "arabiatta çok acı mıdır", "what's in the anadolu?" — a question, not a pick (unless it also picks). */
export function isQuestionNotPick(text: string): boolean {
  const ts = tokens(text);
  if (ts.length === 0) return false;
  const q = text.includes('?') || ts.some((w) => QUESTION_WORDS.has(w)) || QUESTION_STARTS.has(ts[0]);
  return q && !PICK_VERBS.test(foldTr(text));
}

/** "fark etmez sen seç", "you choose", "whatever" — the customer leaves the pick to us. */
export function isYouChooseAnswer(text: string): boolean {
  const t = foldTr(text);
  return /(fark etmez|farketmez|sen sec|siz secin|siz sec|ne olursa|hangisi olursa|you choose|you pick|your choice|whatever|surprise me|any is fine|doesnt matter|does not matter)/.test(t);
}
