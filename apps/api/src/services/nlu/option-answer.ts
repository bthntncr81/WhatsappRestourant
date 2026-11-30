import { foldTr } from './flow-text-signals';
import { translateFoodWords, NEGATION_CUE } from './menu-lexicon';

/**
 * OPTION_SELECTION answers that are not one exact option name.
 *
 * 28.11 copy-env run: "pesto pesto köri" (three picks in one message),
 * "evet o işte kremalı mantarlı" (the option inside a sentence) and
 * "pepironi" (a typo) all got "Seçiminizi anlayamadım" — and every later
 * message too, so the order was stuck at the first step.
 *
 * Pure, LLM-free: finds the open options named in the text, in text order,
 * repeats included ("pesto pesto", "2 pesto", "iki pesto", "2x pesto",
 * "füme cheddar yarım iki tane"). Longest names first, so "Margherita
 * Mantarlı" is not also read as "Margherita", "Büyük Ayran" not as "Ayran",
 * "Damla Su" not as "Su".
 *
 * 28.11 G2 (40 failed scenarios at the pick step):
 *  - "cazip" / "fume cheddar" / "italiano" name "Cazip Pizza", "Füme Cheddar
 *    Yarım", "İtaliano Yarım" (the generic / size word may be left out);
 *  - "set two: hifaii", "Selection 2: Arabiatta", "2. pesto" are a position,
 *    not two picks;
 *  - "does it have mushrooms?", "cazip pizzada ne var", "can I pick the same
 *    drink 3 times?" are questions; "Anadolu'yu alabilir miyim?" and
 *    "no? ok. high five ozel" are picks;
 *  - "change that to hifaii instead", "undo that, arabiatta instead", "yok yok
 *    pesto olsun" replace the LAST pick (parseOptionEdit with `previous`).
 */

export interface OpenOption {
  name: string;
  /** Option group name; lets a "change that to X" replace the last pick of X's group. */
  group?: string;
}

/** A pick already stored on the line, oldest first. */
export interface PreviousPick {
  name: string;
  group?: string;
}

export interface OptionEdit {
  add: string[];
  remove: string[];
  /** Named only to keep them ("köri kalsın", "akdeniz doğru"): neither added nor removed. Present only when non-empty. */
  keep?: string[];
  /**
   * "change that to X", "undo that", "yok yok X olsun" with no old name: the
   * last pick (of X's group) must go. Set only when `previous` was NOT given —
   * with `previous` the pick to drop is already in `remove`.
   */
  replaceLast?: boolean;
}

const NUMBER_WORDS: Record<string, number> = {
  bir: 1, iki: 2, uc: 3, dort: 4, one: 1, two: 2, three: 3, four: 4, tek: 1, cift: 2,
};

/** English words customers use for the Turkish option words. */
const ALIASES: Array<[RegExp, string]> = [
  [/\bice\s*-?\s*tea\b/g, 'icetea'],
  [/\b(big|large)\b/g, 'buyuk'],
  [/\bpeach\b/g, 'seftali'],
  [/\blemon\b/g, 'limon'],
];

/** Words of an option name that the customer may leave out ("cazip" = Cazip Pizza). */
const GENERIC_NAME_WORDS = new Set(['pizza', 'pizzasi', 'makarna', 'makarnasi', 'sandvic', 'sandvici', 'menu', 'tam', 'yarim']);

/** A number after one of these is a position ("set two:", "selection 2"), never a multiplier. */
const POSITION_LABELS = new Set([
  'set', 'selection', 'sel', 'pick', 'choice', 'option', 'number', 'no', 'nr', 'num', 'item', 'step', 'round',
  'pack', 'package', 'menu', 'pizza', 'pasta', 'sandwich', 'drink', 'secim', 'secimi', 'sira', 'paket',
  'adim', 'urun', 'numara', 'pizzasi',
]);

interface Tok {
  w: string;
  /** Raw characters between this token and the next one. */
  sep: string;
}

/**
 * 'names': English naming words read as the menu's Turkish ones («curry» =
 * Köri, «7up» = Seven Up, «neapolitan»); 'all': taste / ingredient words too
 * («the spicy one» = Acılı, «creamy mushroom»). Option names go through the
 * same level as the text. false: folded only.
 */
type Level = 'names' | 'all';
function toks(text: string, aliases: boolean | Level = true): Tok[] {
  const level: Level | null = aliases === false ? null : aliases === true ? 'names' : aliases;
  let f = level ? translateFoodWords(text, level) : foldTr(text);
  if (aliases) for (const [re, to] of ALIASES) f = f.replace(re, to);
  const out: Tok[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  let lastEnd = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(f))) {
    if (out.length) out[out.length - 1].sep = f.slice(lastEnd, m.index);
    out.push({ w: m[0], sep: '' });
    lastEnd = m.index + m[0].length;
  }
  if (out.length) out[out.length - 1].sep = f.slice(lastEnd);
  return out;
}

function tokens(text: string, level: Level = 'names'): string[] {
  return toks(text, level).map((t) => t.w);
}

/**
 * Mentions at the 'names' level; only when nothing is named there and nothing
 * negates or softens, at the 'all' level («the spicy one» = Acılı, but
 * «kıymalı with cheese» stays Kıymalı and «margherita, not too spicy» stays
 * Margherita — review 30.11).
 */
function mentionsOf(text: string, options: OpenOption[]): { ts: Tok[]; found: Mention[] } {
  const ts = toks(text, 'names');
  const found = findMentions(ts, options, 'names');
  if (NEGATION_CUE.test(foldTr(text))) return { ts, found };
  const tsAll = toks(text, 'all');
  const english = tsAll.length === ts.length ? tsAll.map((t, k) => t.w !== ts[k].w) : [];
  const foundAll = findMentions(tsAll, options, 'all', english);
  if (found.length === 0) return { ts: tsAll, found: foundAll };
  // A taste word only lengthened a name already found («mushroom margherita»:
  // Margherita → Margherita Mantarlı): same count, every name inside a longer one.
  // Both levels keep one token per word, so positions compare.
  const longer =
    tsAll.length === ts.length &&
    foundAll.length === found.length &&
    found.every((h, k) => foundAll[k].at <= h.at && foundAll[k].end >= h.end) &&
    foundAll.some((h, k) => h.end - h.at > found[k].end - found[k].at);
  return longer ? { ts: tsAll, found: foundAll } : { ts, found };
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

interface Mention {
  at: number;
  end: number;
  name: string;
  count: number;
}

function numberValue(w: string): number | null {
  const m = w.match(/^(\d)x?$/) ?? w.match(/^x(\d)$/);
  if (m) return Math.max(1, Math.min(4, Number(m[1])));
  return NUMBER_WORDS[w] ?? null;
}

/** Every open option named in `ts`, in text order, with its multiplier. */
/**
 * `english`: per token, true when it came from an English taste / ingredient
 * word. Words in another order («mushroom margherita») are read only around
 * such a token — never in a Turkish text («ayran büyük kola» is Ayran + Büyük
 * Kola; second review 30.11).
 */
function findMentions(ts: Tok[], options: OpenOption[], level: Level = 'names', english: boolean[] = []): Mention[] {
  if (ts.length === 0 || options.length === 0) return [];
  const words = ts.map((t) => t.w);
  const full = options
    .map((o) => ({ name: o.name, ws: tokens(o.name, level) }))
    .filter((o) => o.ws.length > 0);
  // Short forms: the name without its generic / size words, when no other option shares it.
  const key = (ws: string[]) => ws.join(' ');
  const shortOf = (ws: string[]) => ws.filter((w) => !GENERIC_NAME_WORDS.has(w));
  const fullKeys = new Set(full.map((o) => key(o.ws)));
  const shortCount = new Map<string, number>();
  for (const o of full) {
    const s = key(shortOf(o.ws));
    if (s) shortCount.set(s, (shortCount.get(s) ?? 0) + 1);
  }
  const short = full
    .map((o) => ({ name: o.name, ws: shortOf(o.ws) }))
    .filter((o) => {
      const s = key(o.ws);
      return o.ws.length > 0 && o.ws.join('').length >= 4 && shortCount.get(s) === 1 && !fullKeys.has(s) &&
        !(o.ws.length === 1 && NUMBER_WORDS[o.ws[0]] !== undefined);
    });
  const byLength = (a: { ws: string[] }, b: { ws: string[] }) =>
    b.ws.length - a.ws.length || b.ws.join('').length - a.ws.join('').length;

  const used = new Array(ts.length).fill(false);
  const hits: Mention[] = [];
  // Any order only inside one phrase (no "," between the words) and only when
  // no part of the window is itself another option in order: «kaşarlı pide
  // sucuklu pide» is two picks, never «Sucuklu Kaşarlı Pide» (review 30.11).
  const unordered = (o: { name: string; ws: string[] }, i: number): boolean => {
    const n = o.ws.length;
    for (let k = i; k < i + n - 1; k++) if (/[,;/]/.test(ts[k].sep)) return false;
    for (const other of full) {
      // a one-word option inside («margherita» in «mushroom margherita») does not block
      if (other.name === o.name || other.ws.length >= n || other.ws.length < 2) continue;
      for (let k = i; k + other.ws.length <= i + n; k++) {
        if (other.ws.every((w, x) => wordMatches(words[k + x], w))) return false;
      }
    }
    const free = words.slice(i, i + o.ws.length);
    return o.ws.every((w) => {
      const k = free.findIndex((t) => wordMatches(t, w));
      if (k < 0) return false;
      free.splice(k, 1);
      return true;
    });
  };
  for (const [p, pass] of [full.sort(byLength), short.sort(byLength)].entries()) {
    for (const o of pass) {
      // Words in another order: «mushroom margherita» = Margherita Mantarlı
      // (English puts the describing word first) — full names of 2+ words,
      // a window of exactly that many free words, before shorter names.
      for (const anyOrder of p === 0 && o.ws.length >= 2 && english.some(Boolean) ? [false, true] : [false]) {
        for (let i = 0; i + o.ws.length <= ts.length; i++) {
          if (used.slice(i, i + o.ws.length).some(Boolean)) continue;
          if (anyOrder && !english.slice(i, i + o.ws.length).some(Boolean)) continue;
          if (anyOrder ? !unordered(o, i) : !o.ws.every((w, k) => wordMatches(words[i + k], w))) continue;
          // A one-word option of ≤3 letters ("su") only as a whole word, never by typo
          if (o.ws.length === 1 && o.ws[0].length <= 3 && words[i] !== o.ws[0]) continue;
          const end = i + o.ws.length;
          for (let k = i; k < end; k++) used[k] = true;
          hits.push({ at: i, end, name: o.name, count: 1 });
        }
      }
    }
  }
  hits.sort((a, b) => a.at - b.at);
  for (const h of hits) {
    // multiplier right before: "2 pesto", "2x pesto", "iki pesto" — not "set two: hifaii",
    // "Selection 2: Arabiatta", "2. pesto" (a position)
    const b = h.at - 1;
    if (b >= 0 && !used[b]) {
      const n = numberValue(words[b]);
      if (n !== null && /^\s*$/.test(ts[b].sep) && !POSITION_LABELS.has(words[b - 1] ?? '')) {
        h.count = n;
        used[b] = true;
        continue;
      }
    }
    // multiplier right after: "füme cheddar yarım iki tane", "salamanca 2 adet", "pesto x2"
    const a = h.end;
    if (a < ts.length && !used[a]) {
      const n = numberValue(words[a]);
      const xForm = /^(\d)x$|^x(\d)$/.test(words[a]);
      if (n !== null && (xForm || /^(tane|adet|tanesi|adet)$/.test(words[a + 1] ?? ''))) {
        h.count = n;
        used[a] = true;
      }
    }
  }
  return hits;
}

/**
 * Option names found in `text`, in order, with repeats. Each returned value is
 * one of `options[].name` exactly. Empty when nothing matches.
 */
export function parseOptionPicks(text: string, options: OpenOption[]): string[] {
  return mentionsOf(text, options).found.flatMap((h) => new Array(h.count).fill(h.name));
}

// ---------------------------------------------------------------- sentence helpers

const PICK_VERBS = /\b(olsun|alayim|alalim|alirim|yaz|yazin|yazar|istiyorum|isterim|sec|secelim|sectim|koy|koyun|take|want|ill|have|choose|pick|go with|give me|make it)\b/;
const QUESTION_WORDS = new Set(['mi', 'mu', 'midir', 'mudur', 'misin', 'musun', 'misiniz', 'musunuz', 'miyim', 'muyum', 'miyiz', 'muyuz', 'miymis', 'muymus', 'miydi', 'muydu', 'misiniz']);
const QUESTION_STARTS = new Set(['what', 'how', 'is', 'are', 'does', 'do', 'can', 'could', 'which', 'whats', 'ne', 'nasil', 'kac', 'hangi', 'hangisi', 'acaba', 'neden', 'niye']);
/** Asks about an option, never picks it. */
const INFO_CUE = /\b(ne var|neler var|icinde ne|icinde neler|uzerinde ne|nedir|nelerdir|whats in|what is in|whats on|what is on|what s in|what s on|does it|do they|is it|is there|are there|how big|how much|how many|how spicy|ingredients|icerik\w*|before i choose|secmeden once)\b/;
/** A request in question form: "can I get X?", "X alabilir miyim?", "X olur mu?". */
const REQUEST = /\b((can|could|may) (i|we) (get|have|take|order|pick|choose|go with|change|swap)|i d like|id like|alabilir (miyim|miyiz|mi)|alsam|alsak|olur mu|olsun mu|olabilir mi|verir misiniz|verebilir misiniz|yapar misiniz|yapabilir misiniz|ekler misiniz|yazar misiniz|yazabilir misiniz|rica)\b/;
/** A question about the rules, not a pick: "the same drink 3 times?", "hepsi aynı olabilir mi". */
const QUANTIFIER = /\b(\d+|two|three|four|iki|uc|dort) (times|kere|kez)\b|\b(times|kere|kez|hepsi|hepsini|all of|every|each|both|ikisi de|ucu de)\b/;
/** "half hifaii half anadolu on one pizza" — a split pizza, not two picks. */
const SPLIT_CUE = /\bhalf\b.*\bhalf\b|\byarim yarim\b|\byarisi\b|\bon one\b|\btek pizzada\b|\bbir pizzada\b|\bmixed\b/;
const FILLERS = new Set(['hmm', 'hm', 'um', 'uh', 'ee', 'eee', 'sey', 'well', 'oh', 'ah', 'habibi', 'abi', 'abla', 'lutfen', 'please', 'pls', 'yani', 'valla', 'ya', 'sagol', 'thanks']);
const COMMIT_START = /^(ok|okay|okey|tamam|tamamdir|peki|then|alright|fine|so|evet|yes|sure|o zaman|o halde)\b/;
/** Thinking out loud before the real answer ("then arabiatta is spicy too probably"). */
const SPECULATIVE = /\?|\b(is|are|was|probably|maybe|belki|galiba|sanirim|bilmem|think|spicy|aci)\b/;
/** "yok yok", "no no": everything before the last one is taken back. */
const SELF_CORRECTION = /\b(yok yok|hayir hayir|no no|wait no|no wait|bi dk yok|bir dakika yok|pardon yok)\b/g;
const REPLACE_MARKER = /\b(change (that|it|this|my|the last)|make that|instead|undo|go back|scratch that|switch (that|it)|actually make|degistir\w*|geri al\w*|onun yerine|bunun yerine|o yerine|vazgectim|yanlis (yazdim|soyledim|sectim))\b/;
/** Takes back a pick by pronoun: "undo that", "yok onu geri alın". */
const TAKEBACK_PRONOUN = /\b(undo (that|it|this)|remove (that|it|this)|cancel (that|it|this)|take (that|it) (back|off)|scratch that|(onu|bunu|sunu) (geri al\w*|iptal\w*|cikar\w*|sil\w*|kaldir\w*|istemiyorum))\b/;
/** A change command; such a message is an edit even with a question suffix in it. */
const EDIT_CMD = /\b(change|swap|replace|undo|scratch that|instead|degistir\w*|geri al\w*|yerine|vazgectim|iptal et\w*|cikar\w*|olmasin|istemiyorum)\b/;
/** "geçen hafta akdeniz yerine karışık almıştım" — the past, not an order. */
const NARRATIVE = /\b\w+m(i|u)st(i|u)(m|k)\b|\bgecen (hafta|sefer|gun|ay|sene)\b|\blast (time|week)\b|\bpreviously\b/;
const COMMAND_VERB = /\b(olsun|yaz|yazin|istiyorum|isteriz|isterim|alayim|alalim|sec|koy|koyun|want|ill have|give me|make it)\b/;
const NEG_AFTER = new Set(['olmasin', 'olmayacak', 'istemiyorum', 'istemiyoruz', 'degil', 'iptal', 'cikar', 'cikarin', 'cikarir', 'kaldir', 'kaldirin', 'yerine', 'vazgectim', 'sil', 'silin']);
const NEG_BEFORE = new Set(['no', 'not', 'without', 'instead', 'remove', 'cancel', 'drop', 'change', 'swap', 'replace', 'degistir']);
/** Small words that may sit between an option and its negation ("pesto da olmasın"). */
const NEG_GAP = new Set(['de', 'da', 'hic', 'artik', 'ise', 'yine']);
/** "köri kalsın", "akdeniz doğru": the pick stays. */
const KEEP_AFTER = new Set(['kalsin', 'dogru', 'dogruydu', 'stays']);
const KEEP_RIGHT = new Set(['dogru', 'dogruydu']);

interface Sentence {
  text: string;
  q: boolean;
  info: boolean;
}

function joined(text: string): string {
  return ` ${tokens(text).join(' ')} `;
}

function firstWords(text: string): string {
  return toks(text, false).map((t) => t.w).filter((w, i, a) => !(FILLERS.has(w) && a.slice(0, i).every((x) => FILLERS.has(x)))).join(' ');
}

/** Sentences on . ! ? and new lines ("2. pesto" keeps its dot: not after a digit). */
function sentences(text: string): Sentence[] {
  const f = foldTr(text);
  const out: Sentence[] = [];
  const re = /(\?+|!+|(?<!\d)\.+|\n+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const push = (raw: string, mark: string) => {
    const ws = toks(raw, false).map((t) => t.w);
    if (ws.length === 0) return;
    const j = ` ${ws.join(' ')} `;
    const q = mark.includes('?') || ws.some((w) => QUESTION_WORDS.has(w)) || QUESTION_STARTS.has(firstWords(raw).split(' ')[0]) || INFO_CUE.test(j);
    const request = REQUEST.test(j) && !INFO_CUE.test(j) && !QUANTIFIER.test(j) && !SPLIT_CUE.test(j);
    out.push({ text: raw, q, info: q && !request });
  };
  while ((m = re.exec(f))) {
    push(f.slice(last, m.index), m[0]);
    last = m.index + m[0].length;
  }
  push(f.slice(last), '');
  return out;
}

/** The last meaningful words are a "keep" ("yok yok akdeniz doğru", "limon kalsın habibi"). */
function isKeepOnly(text: string): boolean {
  const ws = tokens(text).filter((w) => !FILLERS.has(w));
  const lastW = ws[ws.length - 1];
  if (!lastW || ws.length < 2) return false;
  if (KEEP_RIGHT.has(lastW)) return true;
  SELF_CORRECTION.lastIndex = 0;
  return lastW === 'kalsin' && (SELF_CORRECTION.test(joined(text)) || /\b(degil|hayir|pardon)\b/.test(joined(text)));
}

function isNarrative(text: string): boolean {
  const j = joined(text);
  return NARRATIVE.test(j) && !COMMAND_VERB.test(j);
}

/**
 * The part of the answer that carries the pick:
 *  - after the last "yok yok" / "no no" (self-correction);
 *  - after the last information question, when a sentence follows it;
 *  - from the last "ok / tamam / peki …" sentence, when the sentences before
 *    it only think out loud ("then arabiatta is spicy too probably. ok kori").
 */
function editScope(text: string, options: OpenOption[]): { text: string; corrected: boolean } {
  let f = foldTr(text);
  let corrected = false;
  SELF_CORRECTION.lastIndex = 0;
  let cut = -1;
  let m: RegExpExecArray | null;
  while ((m = SELF_CORRECTION.exec(f))) cut = m.index + m[0].length;
  if (cut >= 0) {
    f = f.slice(cut);
    corrected = true;
  }
  let sents = sentences(f);
  let lastInfo = -1;
  sents.forEach((s, i) => {
    if (s.info) lastInfo = i;
  });
  if (lastInfo >= 0 && lastInfo < sents.length - 1) sents = sents.slice(lastInfo + 1);
  const named = sents.map((s) => mentionsOf(s.text, options).found.length > 0);
  for (let i = sents.length - 1; i >= 1; i--) {
    if (!COMMIT_START.test(firstWords(sents[i].text))) continue;
    if (!named.slice(i).some(Boolean)) continue;
    const before = sents.slice(0, i);
    if (before.some((s, k) => named[k] && SPECULATIVE.test(joined(s.text)))) sents = sents.slice(i);
    break;
  }
  return { text: sents.map((s) => s.text).join(' . '), corrected };
}

// ---------------------------------------------------------------- same again

const SAME_NOT_PICK = /\b(ayni|same) (fiyat\w*|ucret\w*|tutar\w*|para|saat\w*|sure\w*|adres\w*|kisi\w*|price|cost|time|address|amount|total)\b/;

/**
 * "aynısı", "aynısından olsun", "o da aynı", "the same", "same again": repeat the previous pick.
 * Also in question form ("can I take the same one again?" is asking FOR the same one);
 * whether a question is answered first is the caller's call (isQuestionNotPick).
 * "hâlâ aynı fiyat mı" / "same price?" is not a pick.
 */
export function isSameAgainAnswer(text: string): boolean {
  const ws = tokens(text);
  if (SAME_NOT_PICK.test(` ${ws.join(' ')} `)) return false;
  return ws.some((w) => w.startsWith('ayni')) || ws.includes('same');
}

const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, ilk: 1, ilki: 1, ilkinin: 1, birinci: 1, birincinin: 1, birincisi: 1,
  ikinci: 2, ikincinin: 2, ikincisi: 2, ucuncu: 3, ucuncunun: 3, ucuncusu: 3, dorduncu: 4, dorduncunun: 4,
};

/**
 * Which earlier pick of the group "the same" points at: "same as the first one" → 1,
 * "ilkinin aynısı" → 1. null = the last pick (plain "the same").
 */
export function sameAgainOrdinal(text: string): number | null {
  if (!isSameAgainAnswer(text)) return null;
  const ws = tokens(text);
  // English: the ordinal after "same (as the)": "third, same as the first one" → 1
  const s = ws.indexOf('same');
  if (s >= 0) {
    for (const w of ws.slice(s + 1, s + 5)) if (ORDINALS[w]) return ORDINALS[w];
  }
  // Turkish: the ordinal right before "aynı": "ilkinin aynısı" → 1
  const a = ws.findIndex((w) => w.startsWith('ayni'));
  if (a > 0) {
    for (const w of ws.slice(Math.max(0, a - 2), a).reverse()) if (ORDINALS[w]) return ORDINALS[w];
  }
  return null;
}

// ---------------------------------------------------------------- edits

/**
 * Picks AND take-backs in one answer: "o zaman pesto olmasın napolitan yazın"
 * → remove Pesto, add Napolitan; "pesto yerine köri" → remove Pesto, add Köri;
 * "no pesto, napolitan instead" → remove Pesto, add Napolitan;
 * "hifaii ananaslı mıymış yok onu geri alın" → remove HİFAİİ.
 *
 * "change that to hifaii instead" / "undo that, arabiatta instead" / "yok yok
 * pesto olsun" name no old pick: with `previous` (the picks on the line, oldest
 * first) the last one — of the new pick's group when groups are given — goes to
 * `remove`; without it `replaceLast: true` says so.
 */
export function parseOptionEdit(text: string, options: OpenOption[], previous?: PreviousPick[]): OptionEdit {
  if (isNarrative(text)) return { add: [], remove: [] };
  const scope = editScope(text, options);
  const { ts, found } = mentionsOf(scope.text, options);
  const words = ts.map((t) => t.w);
  const j = ` ${words.join(' ')} `;
  const whole = joined(text);

  const negated = (f: Mention) => {
    let a = f.end;
    if (NEG_GAP.has(words[a] ?? '')) a++;
    const after = words[a] ?? '';
    return NEG_AFTER.has(after) || after.startsWith('istemi') || after.startsWith('olmasi') ||
      NEG_BEFORE.has(words[f.at - 1] ?? '') ||
      (['the', 'my', 'that'].includes(words[f.at - 1] ?? '') && NEG_BEFORE.has(words[f.at - 2] ?? '')) ||
      (words[f.at - 2] === 'instead' && words[f.at - 1] === 'of');
  };
  const keepMarked = (f: Mention) =>
    KEEP_AFTER.has(words[f.end] ?? '') || words[f.at - 1] === 'keep' || (words[f.at - 2] === 'keep' && ['the', 'my'].includes(words[f.at - 1] ?? ''));

  const adds: Mention[] = [];
  const remove: string[] = [];
  const keepCand: Mention[] = [];
  for (const f of found) {
    if (negated(f)) remove.push(f.name);
    else if (keepMarked(f)) keepCand.push(f);
    else adds.push(f);
  }

  // "yok onu geri alın" / "undo that": a pronoun take-back
  let replaceLast = false;
  const tb = j.match(TAKEBACK_PRONOUN);
  if (tb && tb.index !== undefined) {
    const tbAt = j.slice(0, tb.index).trim().split(' ').filter(Boolean).length;
    const before = adds.filter((f) => f.end <= tbAt);
    const after = adds.filter((f) => f.at >= tbAt);
    if (before.length && !after.length) {
      const last = before[before.length - 1];
      adds.splice(adds.indexOf(last), 1);
      remove.push(last.name);
    } else if (!before.length) {
      replaceLast = true;
    }
  }
  const distinctAdds = new Set(adds.map((f) => f.name));
  if (!replaceLast && remove.length === 0 && distinctAdds.size === 1 && adds.length === 1 && adds[0].count === 1 &&
      (scope.corrected || REPLACE_MARKER.test(whole))) {
    replaceLast = true;
  }

  // keeps: never a new pick when it is already on the line; without the line,
  // only when something else is picked, or "doğru" / a self-correction says so
  const keep: string[] = [];
  for (const f of keepCand) {
    const stays = previous
      ? previous.some((p) => p.name === f.name)
      : adds.length > 0 || scope.corrected || KEEP_RIGHT.has(words[f.end] ?? '');
    if (stays) keep.push(f.name);
    else adds.push(f);
  }
  adds.sort((a, b) => a.at - b.at);

  const add = adds.flatMap((f) => new Array(f.count).fill(f.name));
  const out: OptionEdit = { add, remove };
  if (replaceLast && remove.length === 0) {
    if (previous) {
      const groupOf = (n: string) => options.find((o) => o.name === n)?.group;
      const g = add.length ? groupOf(add[0]) : undefined;
      const pool = g !== undefined ? previous.filter((p) => p.group === g) : previous;
      const target = pool[pool.length - 1];
      if (target) remove.push(target.name);
    } else {
      out.replaceLast = true;
    }
  }
  if (keep.length) out.keep = keep;
  return out;
}

// ---------------------------------------------------------------- questions

/**
 * "arabiatta çok acı mıdır", "what's in the anadolu?", "cazip pizzada ne var",
 * "does it have mushrooms?" — a question, not a pick (unless it also picks:
 * "pesto olsun mu? evet pesto olsun", "no? ok. high five ozel", "Anadolu'yu
 * alabilir miyim?"). Also not a pick: "yok yok akdeniz doğru" (the pick stays)
 * and "geçen hafta karışık almıştım" (the past).
 *
 * `ctx.options` (optional): with the open options, a question followed by a
 * sentence is a pick only when that sentence names one of them.
 */
export function isQuestionNotPick(text: string, ctx?: { options?: OpenOption[] }): boolean {
  const ts = tokens(text);
  if (ts.length === 0) return false;
  if (isKeepOnly(text)) return true;
  if (isNarrative(text)) return true;
  if (EDIT_CMD.test(joined(text))) return false;
  const sents = sentences(text);
  if (sents.some((s) => !s.q && PICK_VERBS.test(joined(s.text)))) return false;
  let lastInfo = -1;
  sents.forEach((s, i) => {
    if (s.info) lastInfo = i;
  });
  if (lastInfo < 0) return false;
  const tail = sents.slice(lastInfo + 1);
  if (tail.length === 0) return true;
  if (ctx?.options) return !tail.some((s) => findMentions(toks(s.text), ctx.options!).length > 0);
  return !tail.some((s) => COMMIT_START.test(firstWords(s.text)));
}

/** "fark etmez sen seç", "you choose", "whatever" — the customer leaves the pick to us. */
export function isYouChooseAnswer(text: string): boolean {
  const t = foldTr(text);
  return /(fark etmez|farketmez|sen sec|siz secin|siz sec|ne olursa|hangisi olursa|you choose|you pick|your choice|whatever|surprise me|any is fine|doesnt matter|does not matter)/.test(t);
}
