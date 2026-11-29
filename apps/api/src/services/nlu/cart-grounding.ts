/**
 * Cart grounding — one pure check between the extractor and the cart
 * (29.11.2026, yönetici onaylı yaklaşım; kurallar R1–R4 + R12).
 *
 * WHY: after the 28.11 runs most remaining defects were the model's
 * UNGROUNDED add / set decisions — a product nobody asked for, a quantity
 * that drifted, a change applied as an addition. Instead of one more guard per
 * symptom, every part of the cart change must point at something the customer
 * wrote in THIS message (or a product our last message offered and the
 * customer accepted). A part without such evidence is not applied; at most one
 * short question is asked per turn (R12).
 *
 *   R1 product evidence — name, synonym or head name ("italiano" for
 *      İtaliano Yarım) in the message; a size word against a cart line ("tam
 *      yapın"); a category word naming the only cart line of that category;
 *      our offer + an acceptance. A dish the menu does not have ("ayran aşı
 *      çorbası") is asked about, not replaced by a look-alike.
 *   R2 negation / question scope — "X istemiyorum, X olmasın, no X, X değil"
 *      and "X var mı, X kaç para, how much is X" do not add X; the order part
 *      of the same message ("1 köri 1 pesto kaç para") still does.
 *   R3 quantity evidence — a number bound to that product; "bir tane daha /
 *      one more" = +1; "X'i 3 yap / make it 3" = total 3; a bare "3 X" for a
 *      product already in the cart is one question; an unspoken quantity is 1
 *      for a new product and unchanged for a cart line; "3 kişiyiz", "for 3
 *      people", "2 farklı set" are not quantities.
 *   R4 change — a change cue ("yerine, değil, instead, make it, swap",
 *      a leading "yok / no", "hmm X") with an add-only answer becomes a
 *      replacement of the one target line (the new product takes its qty);
 *      more than one possible target is asked.
 *
 * Pure: no DB, no network, no clock. Wired in orchestrator.processMessage only
 * when NLU_DAYANAK=1 (cart-grounding.spec.ts).
 *
 * The replacement helpers below (planReplacement, inheritReplacedQuantity and
 * their word lists) moved here from orchestrator.service.ts unchanged — the
 * orchestrator re-exports them and still uses them while the switch is off.
 */
import type { LlmExtractedItem } from '@whatres/shared';
import { foldTr } from './flow-text-signals';
import { turkishNlpService } from './turkish-nlp.service';
import { isMultiPackName } from './category-request';

// =====================================================================
// Moved unchanged from orchestrator.service.ts (switch-off path)
// =====================================================================

/** Same family of categories: equal, or a shared word ("Eko Pizzalar" ~ "Gurme Pizzalar"). */
export function sameCategoryFamily(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (foldTr(a) === foldTr(b)) return true;
  const wa = foldTr(a).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4);
  const wb = new Set(foldTr(b).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4));
  return wa.some((w) => wb.has(w));
}

export const STRONG_REPLACE_RE = /\b(instead|yerine|degil|swap|switch|replace|rather)\b/;
export const SOFT_REPLACE_RE =
  /\b(final|kesin|donelim|donuyorum|go back|back to|keep the|kalsin|make it|make that|aslinda|actually|daha iyi|better|vazgectim)\b/;
export const REPLACE_ADD_RE =
  /\b(bir de|bi de|birde|bide|ayrica|also|too|plus|another|ekle\w*|add|yanina|de olsun|da olsun|one more|daha|extra)\b/;

/**
 * Change / undo that the model returned as an addition only (28.11 sınıflama
 * A: "make that 2 acili instead", "yarım değil tam olsun hepsi", "no ice tea
 * lemon, final", "no no, keep the ayran"): the cart line the new product
 * replaces. Returns the cart menuItemIds to remove, or null.
 *
 * Only one product added (no pack), no removal from the model, no addition
 * word, and exactly one other line of the same category family in the cart.
 * "instead / yerine / değil" always count; softer words ("final", "kesin",
 * "make it", "keep the", a leading "no / yok / hayır") only for a product not
 * already in the cart, and a leading "no" only right after a message of ours
 * that asked nothing (after "would you like a dessert?" "no, a cola" is an answer).
 */
export function planReplacement(opts: {
  userText: string;
  lastAssistant: string | null;
  items: Array<{ menuItemId: string; action: string; category: string; isPack: boolean }>;
  cart: Array<{ menuItemId: string; category: string; isPack: boolean }>;
  /** products named in this message (direct matches) */
  namedIds: Set<string>;
}): string[] | null {
  const t = ` ${foldTr(opts.userText).replace(/[^\p{L}\p{N}']+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  if (opts.items.some((i) => i.action === 'remove')) return null;
  if (REPLACE_ADD_RE.test(t.replace(/\bdaha (iyi|guzel)\b/g, ' '))) return null;
  const changing = opts.items.filter((i) => i.action === 'add' || i.action === 'set');
  const ids = [...new Set(changing.map((i) => i.menuItemId))];
  if (ids.length !== 1) return null;
  const added = changing.find((i) => i.menuItemId === ids[0])!;
  if (added.isPack || !added.category) return null;
  const inCart = opts.cart.some((c) => c.menuItemId === added.menuItemId);
  const strong = STRONG_REPLACE_RE.test(t);
  const leadingNo = /^\s(no|nope|hayir|yok)\b/.test(t) && !(opts.lastAssistant ?? '').includes('?');
  const soft = SOFT_REPLACE_RE.test(t) || leadingNo;
  if (!strong && !(soft && !inCart)) return null;
  const others = [...new Map(
    opts.cart
      .filter((c) => c.menuItemId !== added.menuItemId && !c.isPack && sameCategoryFamily(c.category, added.category))
      .map((c) => [c.menuItemId, c] as const),
  ).values()];
  // "X yerine Y": the named line wins
  const named = others.filter((c) => opts.namedIds.has(c.menuItemId));
  const target = named.length === 1 ? named : named.length === 0 ? others : [];
  return target.length === 1 ? [target[0].menuItemId] : null;
}

/** Number words / digits the customer wrote, with menu names ("Choco Five", "Seven Up") taken out. */
export function spokenNumbers(userText: string, productNames: string[]): { t: string; numberTokens: string[] } {
  let t = ` ${foldTr(userText).replace(/[^\p{L}\p{N}']+/gu, ' ').replace(/\s+/g, ' ')} `;
  for (const n of productNames) {
    const nw = foldTr(n).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
    if (nw.length === 0 || /^\d/.test(nw[0])) continue; // "2'li …": its number is the pack size
    // the whole name or a 2+ word prefix of it ("choco five" for "Choco Five Tam")
    for (let k = nw.length; k >= 2; k--) t = t.split(` ${nw.slice(0, k).join(' ')} `).join('  ');
  }
  const numberTokens = t.match(/\d+|\b(bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|on|one|two|three|four|five|six|seven|eight|nine|ten|tane|adet|couple|dozen|pair)\b/g) ?? [];
  return { t, numberTokens };
}

/**
 * A changed cart line keeps its quantity when the customer said none
 * ("arkadaş diyor pepsi değil seven up olsun" with 2 Pepsi → 2 Seven Up;
 * "can I get the pepsi zero version instead?"; "no, regular su is fine,
 * switch back" with 2 Damla Su). 28.11 tur 3 gerilemesi: TR-497, EN-162, EN-385.
 * One product added (no pack), the removed cart lines of the same category
 * family give the qty. Mutates the added item. Returns true when it changed.
 */
export function inheritReplacedQuantity(opts: {
  userText: string;
  items: Array<{ menuItemId: string; action: string; qty: number; category: string; isPack: boolean }>;
  cart: Array<{ menuItemId: string; qty: number; category: string }>;
  productNames?: string[];
}): boolean {
  const t = ` ${foldTr(opts.userText).replace(/[^\p{L}\p{N}']+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  if (REPLACE_ADD_RE.test(t.replace(/\bdaha (iyi|guzel)\b/g, ' '))) return false;
  if (spokenNumbers(opts.userText, opts.productNames ?? []).numberTokens.length > 0) return false;
  const adds = opts.items.filter((i) => i.action === 'add');
  if (new Set(adds.map((i) => i.menuItemId)).size !== 1 || adds.length !== 1) return false;
  const add = adds[0];
  if (add.isPack || !add.category) return false;
  const removedIds = new Set(
    opts.items
      .filter((i) => i.action === 'remove' && i.menuItemId !== add.menuItemId && sameCategoryFamily(i.category, add.category))
      .map((i) => i.menuItemId),
  );
  const qty = opts.cart.filter((c) => removedIds.has(c.menuItemId)).reduce((s, c) => s + c.qty, 0);
  if (qty <= 0 || qty === add.qty) return false;
  add.qty = Math.min(qty, 50);
  return true;
}

// Dishes a customer may ask for that a menu may not have (Turkish and common
// English). "karışık pide" must not become the Karışık pizza (TR-460).
export const DISH_TYPE_WORDS = [
  'pide', 'lahmacun', 'kebap', 'kebab', 'doner', 'durum', 'burger', 'hamburger', 'corba', 'salata', 'tost', 'borek',
  'kofte', 'kumpir', 'manti', 'iskender', 'sushi', 'taco', 'wrap', 'nugget', 'nuggets', 'soup', 'salad', 'kebabi', 'pidesi',
];

// =====================================================================
// The verifier
// =====================================================================

export interface GroundingCartLine {
  menuItemId: string;
  name: string;
  qty: number;
  options?: unknown;
  /** menu category of the line (the orchestrator looks it up) */
  category?: string;
  notes?: string | null;
}

export interface GroundingMenuItem {
  menuItemId: string;
  name: string;
  synonyms?: string[];
  category: string;
  description?: string | null;
}

export type GroundingRule = 'R1' | 'R2' | 'R3' | 'R4';

export interface GroundingReason {
  rule: GroundingRule;
  op: { menuItemId: string; name: string; action: string; qty: number };
  why: string;
}

export interface GroundingInput {
  cart: GroundingCartLine[];
  /** the extractor's items (normalizeExtraction shape) */
  ops: LlmExtractedItem[];
  message: string;
  /** our last message to the customer (null when none) */
  lastBotText: string | null;
  /** our messages before the last one, newest first (a pack we offered two messages ago: "köri olsun bir tane") */
  earlierBotTexts?: string[];
  /** the candidates of this turn (and the cart products) */
  menu: GroundingMenuItem[];
  /** indices of ops our own deterministic code produced (pending pack, plural swap): passed through */
  trusted?: Set<number>;
}

export interface GroundingResult {
  apply: LlmExtractedItem[];
  ask: string | null;
  reasons: GroundingReason[];
}

/**
 * Our messages the check reads, from the conversation history (the customer's
 * current message, when it is the last entry, left out): the last one, and up
 * to three before it, newest first.
 */
export function groundingBotTexts(history: Array<{ role: 'user' | 'assistant'; content: string }>): { lastBotText: string | null; earlierBotTexts: string[] } {
  const h = history.slice();
  if (h.length > 0 && h[h.length - 1].role === 'user') h.pop();
  const ours = h.reverse().filter((x) => x.role === 'assistant').map((x) => x.content);
  return { lastBotText: ours[0] ?? null, earlierBotTexts: ours.slice(1, 4) };
}

// ---------------------------------------------------------------- tokens

interface Tok {
  i: number;
  /** lower-case word as written (for a question that quotes it) */
  raw: string;
  /** folded */
  f: string;
  /** folded + English → Turkish expansions ("water" → "su") */
  alts: string[];
  clause: number;
  /** the word is itself a menu word: no typo matching to another one ("calzopeppe" is not "calzone") */
  known?: boolean;
  /** "şu / şuna" (that): never the product "Su" */
  demonstrative?: boolean;
}

interface Text {
  toks: Tok[];
  /** clauses that end with "?" */
  q: Set<number>;
}

const CLAUSE_WORDS = new Set(['ama', 'fakat', 'ancak', 'but']);
const NUMBER_PACK: Record<string, string> = { ikili: '2li', uclu: '3li', dortlu: '4li', besli: '5li' };
const PERSON_PACK: Record<string, string> = { iki: '2', uc: '3', dort: '4', bes: '5' };
const DIGIT_WORD: Record<string, string> = { '1': 'bir', '2': 'iki', '3': 'uc', '4': 'dort', '5': 'bes', '6': 'alti', '7': 'yedi', '8': 'sekiz', '9': 'dokuz' };
// "pasta" is a cake in Turkish: only as a category word (English customers)
const CATEGORY_EN: Record<string, string> = { pasta: 'makarna', pastas: 'makarna', drinks: 'icecek', beverages: 'icecek' };
// English / everyday words for menu words, on top of turkishNlpService's slang map ("four cheese", "big ayran", "soğuk çay")
const LOCAL_ALIASES: Record<string, string[]> = {
  four: ['dort'], cheeses: ['peynirli'], big: ['buyuk'], large: ['buyuk'], cola: ['kola'], coke: ['kola'], cay: ['icetea'],
  icetea: ['icetea'], iced: ['icetea'], meatball: ['kofte'], meatballs: ['kofte'], halves: ['yarim'], creamy: ['kremali'], cream: ['krema'],
};

function tokenize(text: string): Text {
  const lower = (text || '')
    .toLocaleLowerCase('tr')
    .replace(/(\d)\s*['’`´]?\s*(li|lı|lu|lü)(?![\p{L}\p{N}])/gu, '$1li');
  const toks: Tok[] = [];
  const q = new Set<number>();
  let clause = 0;
  for (const m of lower.matchAll(/[\p{L}\p{N}]+|[?.,;:!\n]/gu)) {
    const s = m[0];
    if (/^[?.,;:!\n]$/.test(s)) {
      if (s === '?') q.add(clause);
      if (toks.length > 0 && toks[toks.length - 1].clause === clause) clause++;
      continue;
    }
    const f = foldTr(s);
    if (CLAUSE_WORDS.has(f)) {
      if (toks.length > 0 && toks[toks.length - 1].clause === clause) clause++;
      continue;
    }
    const alts = new Set<string>([f]);
    for (const e of turkishNlpService.expandSlang(f)) for (const w of e.split(' ')) if (w) alts.add(w);
    if (NUMBER_PACK[f]) alts.add(NUMBER_PACK[f]);
    // "4 peynirli" for Dört Peynirli (R3d); the digit then belongs to the name, not to the quantity
    if (DIGIT_WORD[f]) alts.add(DIGIT_WORD[f]);
    for (const a of LOCAL_ALIASES[f] ?? []) alts.add(a);
    toks.push({ i: toks.length, raw: s, f, alts: [...alts], clause, demonstrative: /^şu(n\p{L}{0,4})?$/u.test(s) });
  }
  // "iki kişilik Efsane Pizza ve içecekli menünüz" (TR-310, TR-257): with a menu / pack word in
  // the message, "N kişilik" is the N'li pack size ("3 kişiyiz" alone stays a head count)
  if (toks.some((t) => /^(menu\w*|paket\w*)$/.test(t.f))) {
    for (const t of toks) {
      const n = /^[2-5]$/.test(t.f) ? t.f : PERSON_PACK[t.f];
      if (n && /^kisilik\w*$/.test(toks[t.i + 1]?.f ?? '') && !t.alts.includes(`${n}li`)) t.alts.push(`${n}li`);
    }
  }
  return { toks, q };
}

/** Folded name words; "(M. Suyu)" dropped, "3'lü" → "3li". */
function nameWords(name: string): string[] {
  const base = foldTr(name)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/(\d)\s*['’`´]?\s*(li|lu)\b/g, '$1li');
  return base.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 || /^\d/.test(w));
}

/** Spelling-insensitive form: c/k, x/ks, w/v, double letters. */
function phon(w: string): string {
  return w.replace(/x/g, 'ks').replace(/w/g, 'v').replace(/q/g, 'k').replace(/c/g, 'k').replace(/(.)\1+/g, '$1');
}

function lev(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

const SHORT_SUFFIX = new Set(['', 's', 'i', 'u', 'yi', 'yu', 'ya', 'ye', 'yla', 'yle', 'lar', 'ler', 'lari', 'leri', 'dan', 'den', 'da', 'de', 'yun', 'yin', 'yuyu']);
const NEG_SUFFIX = /(siz|suz)$/;

/** One text word against one name word: equal or a Turkish suffix. */
function strictMatch(a: string, w: string): boolean {
  if (a === w) return true;
  if (/^\d+li$/.test(w)) return false;
  if (w.length <= 3) return a.startsWith(w) && SHORT_SUFFIX.has(a.slice(w.length));
  // "ayranlari", "pepsilerden", "icetealarin": a plural with its case ending
  return a.startsWith(w) && (a.length - w.length <= 4 || /^(lar|ler)\w{0,4}$/.test(a.slice(w.length)));
}

/** One text word against one name word: equal, a Turkish suffix, or a typo. */
function wordMatch(a: string, w: string): boolean {
  if (strictMatch(a, w)) return true;
  if (/^\d+li$/.test(w) || w.length <= 3) return false;
  if (a.length < 4 || NEG_SUFFIX.test(a) !== NEG_SUFFIX.test(w)) return false;
  if (phon(a)[0] !== phon(w)[0]) return false;
  const pa = phon(a);
  const pw = phon(w);
  if (pa === pw) return true;
  const lim = pw.length >= 7 ? 2 : 1;
  if (Math.abs(pa.length - pw.length) <= lim && lev(pa, pw) <= lim) return true;
  return pw.length >= 5 && pa.length > pw.length && pa.length - pw.length <= 4 && lev(pa.slice(0, pw.length), pw) <= 1;
}

const PACK_WORDS = /^(menu\w*|paket\w*|deal\w*|combo\w*|set|sets|package\w*|kampanya\w*|li|lu)$/;

const matchCache = new Map<string, boolean>();
function tokMatch(t: Tok, w: string): boolean {
  if (t.demonstrative && w.length <= 3) return false;
  let hit = false;
  for (const a of t.alts) {
    const k = `${t.known ? 's' : 't'}|${a}|${w}`;
    let r = matchCache.get(k);
    if (r === undefined) {
      r = t.known ? strictMatch(a, w) : wordMatch(a, w);
      if (matchCache.size > 50000) matchCache.clear();
      matchCache.set(k, r);
    }
    if (r) hit = true;
  }
  return hit;
}

/** Position sets where every word of `ws` is found (any order, one clause, short window). */
function findSpans(ws: string[], txt: Text): number[][] {
  const { toks } = txt;
  const options: Array<Array<{ pos: number[]; weak: boolean }>> = ws.map((w) => {
    const o: Array<{ pos: number[]; weak: boolean }> = [];
    for (const t of toks) {
      if (/^\d+li$/.test(w)) {
        if (t.alts.includes(w)) o.push({ pos: [t.i], weak: false });
        else if (t.f === w.replace(/li$/, '') || t.f === `${w.replace(/li$/, '')}x`) o.push({ pos: [t.i], weak: true });
        else if ({ iki: '2li', uc: '3li', dort: '4li', bes: '5li' }[t.f] === w) o.push({ pos: [t.i], weak: true });
        continue;
      }
      if (tokMatch(t, w)) o.push({ pos: [t.i], weak: false });
      const n = toks[t.i + 1];
      // "ice tea" for "icetea", "high five" for "highfive": letters only, no typo
      const j = n && n.clause === t.clause && /^\p{L}+$/u.test(t.f) && /^\p{L}+$/u.test(n.f) ? t.f + n.f : '';
      if (j && w.length >= 5 && (j === w || (j.startsWith(w) && j.length - w.length <= 3)) && !tokMatch(t, w)) o.push({ pos: [t.i, n.i], weak: false });
    }
    return o;
  });
  if (options.some((o) => o.length === 0)) return [];
  const out = new Map<string, number[]>();
  const pick: Array<{ pos: number[]; weak: boolean }> = [];
  const used = new Set<number>();
  const maxSpan = ws.length * 2 + 3;
  const walk = (k: number, clause: number, lo: number, hi: number) => {
    if (out.size >= 30) return;
    if (k === ws.length) {
      const pos = pick.flatMap((p) => p.pos).sort((a, b) => a - b);
      if (pos[pos.length - 1] - pos[0] + 1 > pos.length + 3) return;
      // a bare digit stands for "N'li" only right before another name word or a pack word ("2 farklı set" is not "2'li")
      for (const p of pick) {
        if (!p.weak) continue;
        const nx = p.pos[0] + 1;
        if (!pos.includes(nx) && !(toks[nx] && PACK_WORDS.test(toks[nx].f))) return;
        if (!toks.some((t) => t.clause === toks[p.pos[0]].clause && PACK_WORDS.test(t.f))) return;
      }
      out.set(pos.join(','), pos);
      return;
    }
    for (const o of options[k]) {
      if (o.pos.some((p) => used.has(p))) continue;
      const c = toks[o.pos[0]].clause;
      // one clause, or the next one ("1 half, both salamanca")
      if (k > 0 && Math.abs(c - clause) > 1) continue;
      const nlo = Math.min(lo, o.pos[0]);
      const nhi = Math.max(hi, o.pos[o.pos.length - 1]);
      if (nhi - nlo + 1 > maxSpan) continue;
      o.pos.forEach((p) => used.add(p));
      pick.push(o);
      walk(k + 1, c, nlo, nhi);
      pick.pop();
      o.pos.forEach((p) => used.delete(p));
    }
  };
  walk(0, -1, Infinity, -Infinity);
  return [...out.values()];
}

// ---------------------------------------------------------------- mentions

type Kind = 'full' | 'syn' | 'head' | 'desc' | 'variant';

interface Mention {
  id: string;
  kind: Kind;
  pos: number[];
  start: number;
  end: number;
  clause: number;
  /** variant: the cart line it changes */
  target?: string;
}

// The size / version word of a name: "İtaliano Yarım" has the head name "İtaliano".
const VARIANT_WORDS = new Set(['yarim', 'tam', 'zero', 'buyuk', 'kucuk', 'mini', 'maxi', 'light', 'diet', 'orta', 'large', 'small']);
const CORE_DROP = new Set(['pizza', 'pizzasi', 'sandvic', 'makarna', 'menu']);
// the parts of a pack ("+ İçecek + Tatlı"): no pack is named by its size and its parts alone ("2li tatlılı")
const PACK_PARTS = new Set(['icecek', 'tatli']);
const GENERIC_WORDS = new Set(['pizza', 'pizzasi', 'tam', 'yarim', 'buyuk', 'kucuk', 'menu', 'the', 'high', 'five', 'zero', 'su', 'calzone', 'sandvic', 'makarna']);

function mk(id: string, kind: Kind, pos: number[], txt: Text, target?: string): Mention {
  return { id, kind, pos, start: pos[0], end: pos[pos.length - 1], clause: txt.toks[pos[0]].clause, target };
}

const subset = (a: number[], b: number[]) => a.every((p) => b.includes(p));
const contiguous = (a: number[]) => a[a.length - 1] - a[0] + 1 === a.length;

interface Catalog {
  items: Map<string, { name: string; category: string; synonyms: string[]; description: string | null; isPack: boolean }>;
}

// abbreviations in a name's brackets: "Tropicana (M. Suyu)" is a "meyve suyu"
const BRACKET_ABBR: Record<string, string> = { m: 'meyve' };

/** The bracketed part of a name as a synonym, abbreviations written out ("(M. Suyu)" → "meyve suyu"). */
function bracketSynonyms(name: string): string[] {
  const out: string[] = [];
  for (const m of name.matchAll(/\(([^)]*)\)/g)) {
    const ws = foldTr(m[1]).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => BRACKET_ABBR[w] ?? w);
    if (ws.length >= 2 && ws.every((w) => w.length >= 2)) out.push(ws.join(' '));
  }
  return out;
}

function catalogOf(input: GroundingInput): Catalog {
  const items: Catalog['items'] = new Map();
  for (const m of input.menu) {
    items.set(m.menuItemId, {
      name: m.name,
      category: m.category || '',
      synonyms: [...(m.synonyms ?? []), ...bracketSynonyms(m.name)],
      description: m.description ?? null,
      isPack: isMultiPackName(m.name),
    });
  }
  for (const c of input.cart) {
    const have = items.get(c.menuItemId);
    if (!have) items.set(c.menuItemId, { name: c.name, category: c.category || '', synonyms: bracketSynonyms(c.name), description: null, isPack: isMultiPackName(c.name) });
    else if (!have.category && c.category) have.category = c.category;
  }
  return { items };
}

/** Every product mention in a text, shadowed ones removed ("pepsi zero" does not also name Pepsi). */
function mentionsIn(txt: Text, cat: Catalog, withHeads: boolean): Map<string, Mention[]> {
  const raw: Mention[] = [];
  for (const [id, it] of cat.items) {
    const ws = nameWords(it.name);
    if (ws.length === 0) continue;
    for (const pos of findSpans(ws, txt)) raw.push(mk(id, 'full', pos, txt));
    for (const s of it.synonyms) {
      const sw = nameWords(s);
      if (sw.join('').length < 3) continue;
      for (const pos of findSpans(sw, txt)) raw.push(mk(id, 'syn', pos, txt));
    }
    // "2 cazip" for Cazip Pizza: a trailing category word may be left out; a pack keeps its
    // size and one word of its own ("2li efsane içecekli menü", "4lü gurme içecekli" — TR-260, TR-268)
    const core = ws.filter((w) => !CORE_DROP.has(w));
    const packCore = it.isPack && core.some((w) => /^\d+li$/.test(w)) && core.some((w) => !/^\d+li$/.test(w) && !PACK_PARTS.has(w));
    if ((!it.isPack || packCore) && core.length > 0 && core.length < ws.length && core.join('').length >= 4) {
      for (const pos of findSpans(core, txt)) raw.push(mk(id, 'syn', pos, txt));
    }
    if (withHeads && ws.length >= 2 && !it.isPack && VARIANT_WORDS.has(ws[ws.length - 1])) {
      const head = ws.slice(0, -1);
      if (head.join('').length >= 4 && !head.every((w) => GENERIC_WORDS.has(w))) {
        for (const pos of findSpans(head, txt)) raw.push(mk(id, 'head', pos, txt));
      }
    }
  }
  // a digit read as a name word ("4 peynirli") only as the first word of the name, written right
  // before the rest; it yields to any other mention of its other words: in "4 peynirli calzone" and
  // "2 dört peynirli 4 ayran" the 4 is a quantity
  const digitIn = (m: Mention) => !cat.items.get(m.id)?.isPack && m.pos.some((p) => /^\d+$/.test(txt.toks[p].f));
  for (let k = raw.length - 1; k >= 0; k--) {
    const m = raw[k];
    if (!digitIn(m)) continue;
    const words = m.pos.filter((p) => !/^\d+$/.test(txt.toks[p].f));
    const first = /^\d+$/.test(txt.toks[m.start].f) && m.pos.filter((p) => /^\d+$/.test(txt.toks[p].f)).length === 1;
    if (!first || !contiguous(m.pos) || raw.some((o) => o !== m && !digitIn(o) && o.pos.some((p) => words.includes(p)))) raw.splice(k, 1);
  }
  const strong = raw.filter((m) => m.kind === 'full' || m.kind === 'syn');
  const kept = raw.filter((m) => {
    if (m.kind === 'head') return !strong.some((o) => o.id !== m.id && subset(m.pos, o.pos));
    return !strong.some((o) => o.id !== m.id && o.pos.length > m.pos.length && contiguous(o.pos) && subset(m.pos, o.pos));
  });
  // a head mention only when the product is not named in full anyway
  const byId = new Map<string, Mention[]>();
  for (const m of kept) {
    const list = byId.get(m.id) ?? [];
    list.push(m);
    byId.set(m.id, list);
  }
  if (withHeads) {
    // description: two of its words ("the one with sausage and salami"), or one word no other product has ("ananaslı")
    const descWords = new Map<string, string[]>();
    for (const [id, it] of cat.items) if (it.description && !it.isPack) descWords.set(id, [...new Set(nameWords(it.description).filter((w) => w.length >= 4))]);
    for (const [id, dw] of descWords) {
      if (byId.has(id)) continue;
      const hits = txt.toks.filter((t) => dw.some((w) => tokMatch(t, w)) && !kept.some((m) => m.pos.includes(t.i)));
      const distinct = new Set(hits.map((h) => h.f));
      const unique = hits.filter((h) => h.f.length >= 5 && ![...descWords].some(([o, ow]) => o !== id && ow.some((w) => tokMatch(h, w))));
      if (distinct.size >= 2 || unique.length > 0) byId.set(id, [mk(id, 'desc', (distinct.size >= 2 ? hits : unique).map((h) => h.i), txt)]);
    }
  }
  return byId;
}

function categoryWords(category: string): string[] {
  return foldTr(category)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4)
    .map((w) => (w.length > 6 ? w.replace(/(lar|ler)$/, '') : w));
}

function catTokMatch(t: Tok, cw: string): boolean {
  const alts = [...t.alts, ...(CATEGORY_EN[t.f] ? [CATEGORY_EN[t.f]] : [])];
  return alts.some((a) => (a.startsWith(cw) && a.length - cw.length <= 4) || (cw.startsWith(a) && a.length >= 5 && cw.length - a.length <= 3));
}

// ---------------------------------------------------------------- word lists

const NUM_WORDS: Record<string, number> = {
  bir: 1, bi: 1, tek: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7, sekiz: 8, dokuz: 9,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1, an: 1, single: 1,
};
// a number followed by these is no quantity: "3 kişiyiz", "for 3 people", "2 farklı set", "bi dk", "2 litre"
const UNIT_AFTER = /^(kisi\w*|arkadas\w*|people|person\w*|dk|dakika\w*|saat\w*|tl|lira\w*|litre\w*|lt|cl|ml|farkli|cesit\w*|dilim\w*|slices?|mins?|minutes?|hours?|km|kat\w*|daire\w*|numara\w*|yas\w*|years?|yo|girls?|guys|friends?|colleagues?|kids?|children|adults?|gr|gram\w*|kilo\w*|sn|saniye\w*|of)$/;
const BEFORE_EXCL = new Set(['saat', 'numara', 'kat', 'daire', 'sokak', 'sok', 'cad', 'cadde', 'mah', 'apt', 'blok', 'for', 'x']);
const PRE_GLUE = new Set(['tane', 'adet', 'x', 'pieces', 'piece', 'of', 'porsiyon', 'more', 'daha', 'the', 'tanesi', 'kutu', 'sise', 'bardak', 'glass', 'glasses', 'bottle', 'bottles', 'can', 'cans', 'cup', 'cups', 'de', 'da']);
const POST_GLUE = new Set(['da', 'de', 'den', 'dan', 'ten', 'tan', 'i', 'yi', 'u', 'yu', 'x', 'adet', 'adedi', 'sayisi', 'tane']);
const REL_WORDS = new Set(['daha', 'more', 'another', 'again', 'tekrar', 'ilave', 'aynisindan', 'aynisi', 'aynisini', 'same']);
const ABS_WORDS = /^(yap\w*|olsun\w*|kalsin\w*|olarak|toplam\w*|total|make|change|set|be|olacak|olmali|dusur\w*|indir\w*|reduce|only|sadece|just|yalnizca|yalniz)$/;
// a total said outright ("X'i 3 yap", "make it 3", "only 1", "1'e düşürelim"); "olsun / kalsın" are weaker
const ABS_STRONG = /^(yap\w*|toplam\w*|total|make|set|change|dusur\w*|indir\w*|reduce|only|sadece|just|yalnizca|yalniz|olarak|instead|yerine|as|qty|quantity)$/;
const DECREASE = /^(azalt\w*|eksilt\w*|cikar\w*|iptal|remove|less|fewer|kaldir\w*|sil\w*|switch|swap|degistir\w*|change|cancel|drop|off|out|minus)$/;
const ADD_CUE = /\b(bir de|bi de|birde|bide|ayrica|also|plus|ekle\w*|add|yanina|ilave)\b|\btoo\b(?! (small|big|much|many|expensive|pricey|spicy|hot|cold|late|little|large|salty|sweet|long))/;
const BOTH_WORDS = /\b(ikisi|ikisini|ikiside|both)\b/;
const COLLECTIVE = /\b(birer|ikiser|ucer|dorder|herkes\w*|each|everyone|everybody|apiece|hepsi\w*|her biri\w*|kisi basi)\b/;
const NEG_PRE = new Set(['no', 'without', 'not', 'dont', 'don', 'scratch', 'remove', 'cancel', 'drop', 'minus', 'iptal', 'nix']);
const NEG_POST = /^(alma\w*|almiyor\w*|almam|almayiz|istemiyor\w*|istemem|istemeyiz|istemedim|olmasin\w*|olmaz|olmayacak|degil\w*|eklemey\w*|ekleme|koymay\w*|koyma|haric|iptal|cikar\w*|kaldir\w*|sil|silin|vazgec\w*|remove|cancel)$/;
// D2 ("hepsinden birer tane daha", "same again for everything")
const ALL_RE = /\b(hepsi\w*|her biri\w*|herbiri\w*|tum\w*|butun\w*|everything|all|each|everyone|everybody)\b/;
const AGAIN_RE = /\b(daha|more|again|tekrar|aynisi\w*|same|another)\b/;
const AGAIN_QTY_RE = /\b(tane|adet|bir|bi|one|\d+|aynisi\w*|same|round)\b/;
const SAY_RE = /\b(soyle\w*|oku\w*|tekrarla\w*|goster\w*|say|tell|read|repeat|show|list)\b/;
const PLAIN = /^(sade|normal|duz|klasik|plain|regular|basic|simple)$/;
const LEADING_NO = new Set(['no', 'nope', 'hayir', 'yok', 'nah']);
const INTERJECTIONS = new Set(['hmm', 'hmmm', 'hm', 'himm', 'ee', 'eee', 'ya', 'ok', 'okay', 'tamam', 'wait', 'dur', 'bekle', 'pardon', 'sorry', 'aa', 'aaa', 'oh', 'yok', 'no', 'hayir']);
const QUESTION_RE =
  /\b(var mi|var mu|varmi|kac para|kac tl|kac lira|kaca|ne kadar|fiyat\w*|nasil|nedir|icinde ne|ne var|how much|how many|what is|whats|what s|is it|is there|is the|are the|are they|do you have|does it|does the|which|price|cost|mi|mu)\b/;
// a change asked as a question is a change ("X yerine Y olur mu", "Y tercih etsem"); the English
// "Y instead?" stays a question (EN-459)
const CHANGE_ASK = /\b(yerine|tercih (etsem|ederim|ediyorum|ediyoruz|ederiz|edeyim|edelim|etsek))\b/;
const ORDER_RE =
  /\b(olsun|istiyorum|isterim|istiyoruz|ekle\w*|alayim|alalim|alirim|aliriz|alacagim|yap\w*|getir\w*|gonder\w*|please|pls|plz|lutfen|want|take|get|give|add|order|i ll|ill|i d like|id like|need|can i|could i|can we|could we|may i|make)\b/;
const ACCEPT = new Set([
  'evet', 'evt', 'olur', 'tamam', 'tamamdir', 'tmm', 'ok', 'okay', 'okey', 'oke', 'yes', 'yep', 'yeah', 'yea', 'sure', 'ekle', 'ekleyin',
  'ekleyelim', 'eklensin', 'ekleyebilirsin', 'isterim', 'istiyorum', 'alayim', 'alirim', 'alalim', 'olsun', 'add', 'kabul', 'tabi', 'tabii',
  'tabiki', 'onay', 'onayla', 'onayliyorum', 'onayladim', 'confirm', 'confirmed', 'please', 'pls', 'plz', 'lutfen', 'super', 'harika', 'aynen',
  'peki', 'why', 'not', 'course', 'go', 'ahead', 'do', 'it', 'that', 'one', 'them', 'both', 'hepsi', 'perfect', 'great', 'fine', 'toplam', 'total',
  'daha', 'more', 'ekleyeyim', 'ekleyin',
]);
const FILLER = new Set([
  'abi', 'abla', 'hocam', 'kanka', 'o', 'zaman', 'tane', 'adet', 'de', 'da', 've', 'and', 'the', 'then', 'just', 'sounds', 'good', 'tesekkurler',
  'tesekkur', 'ederim', 'thanks', 'thank', 'you', 'of', 'ya', 'ee', 'hmm', 'mi', 'sen', 'siz', 'onu', 'bunu', 'i', 'we', 'll', 'take', 'yap', 'yapin',
]);

// ---------------------------------------------------------------- helpers

function opView(op: LlmExtractedItem, cat: Catalog) {
  return { menuItemId: op.menuItemId, name: cat.items.get(op.menuItemId)?.name ?? op.menuItemId, action: op.action, qty: op.qty };
}

/** drink / dessert / main: a change stays inside one (calzone ↔ pizza ↔ sandviç, never pizza ↔ Pepsi) */
function classOf(category: string, name: string): 'drink' | 'dessert' | 'main' {
  const c = foldTr(`${category} ${category ? '' : name}`);
  if (/icecek|drink|beverage|mesrubat/.test(c)) return 'drink';
  if (/tatli|dessert/.test(c)) return 'dessert';
  return 'main';
}

function listVe(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} ve ${names[names.length - 1]}`;
}

function listTr(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} veya ${names[names.length - 1]}`;
}

function segment(txt: Text, m: Mention, anchors: Array<{ start: number; end: number }>): Tok[] {
  const same = txt.toks.filter((t) => t.clause === m.clause);
  const prevEnd = Math.max(-1, ...anchors.filter((a) => a.end < m.start && txt.toks[a.end].clause === m.clause).map((a) => a.end));
  const nextStart = Math.min(Infinity, ...anchors.filter((a) => a.start > m.end && txt.toks[a.start].clause === m.clause).map((a) => a.start));
  return same.filter((t) => t.i > prevEnd && t.i < nextStart);
}

const joinF = (ts: Tok[]) => ` ${ts.map((t) => t.f).join(' ')} `;

function isAcceptance(txt: Text): boolean {
  const ws = txt.toks.map((t) => t.f);
  if (ws.length === 0 || ws.length > 8) return false;
  if (ws.some((w) => NEG_POST.test(w) || w === 'hayir' || w === 'no' || w === 'nope' || w === 'yok')) return false;
  const num = (w: string) => /^\d{1,2}$/.test(w) || NUM_WORDS[w] !== undefined;
  return ws.some((w) => ACCEPT.has(w) || num(w)) && ws.every((w) => ACCEPT.has(w) || FILLER.has(w) || num(w));
}

// our own R3 question ("Sepetinizde 2 Ayran var. Toplam 3 tane mi olsun, yoksa 3 tane daha mı ekleyeyim?") and its English form
const OWN_QTY_Q = [
  /Sepetinizde (\d+) (.+?) var\. Toplam (\d+) tane mi olsun, yoksa (\d+) tane daha m[ıi] ekleyeyim\?/,
  /You have (\d+) (.+?) in your cart\. Should it be (\d+) in total, or should I add (\d+) more\?/,
];
const OWN_ONE_MORE_Q = [/Sepetinizde (\d+) (.+?) var\. Bir tane daha ekleyeyim mi\?/, /You have (\d+) (.+?) in your cart\. Should I add one more\?/];

// ---------------------------------------------------------------- main


type Anchor = { key: string; start: number; end: number; clause: number };
type Num = { pos: number; n: number; weak: boolean; partitive: boolean; old?: boolean; ctx?: boolean; dative?: boolean };
type Grounded = 'name' | 'variant' | 'catref' | 'bot' | 'repeat' | 'partitive' | 'pick' | null;

const toNumber = (f: string): number | undefined =>
  /^\d{1,2}$/.test(f) ? Number(f) : /^(\d{1,2})x$|^x(\d{1,2})$/.test(f) ? Number(f.replace(/x/g, '')) : NUM_WORDS[f];

/**
 * Check the extractor's cart change against the message. Returns what to
 * apply, at most one question (R12), and a reason per changed part.
 */
export function verifyCartChange(input: GroundingInput): GroundingResult {
  const reasons: GroundingReason[] = [];
  const cat = catalogOf(input);
  const txt = tokenize(input.message);
  const bot = tokenize(input.lastBotText ?? '');
  const vocab = new Set([...cat.items.values()].flatMap((i) => [i.name, ...i.synonyms].flatMap(nameWords)));
  // a distributive ("birer") is no typo of a menu word ("Biber")
  for (const t of [...txt.toks, ...bot.toks]) t.known = vocab.has(t.f) || /^(birer|ikiser|ucer|dorder)$/.test(t.f);
  const mentions = mentionsIn(txt, cat, true);
  const botMentions = mentionsIn(bot, cat, false);
  const tf = joinF(txt.toks);
  const cartQty = (id: string) => input.cart.filter((c) => c.menuItemId === id).reduce((s, c) => s + c.qty, 0);
  const cartIds = new Set(input.cart.map((c) => c.menuItemId));
  const nameOf = (id: string) => cat.items.get(id)?.name ?? id;
  const catOf = (id: string) => cat.items.get(id)?.category ?? '';
  const isPack = (id: string) => cat.items.get(id)?.isPack ?? false;
  const accepted = isAcceptance(txt);
  // a refusal with nothing asked for after it ("hayır sadece kola istiyordum"; not "makarna değil sandviç olsun")
  const lastNeg = Math.max(-1, ...txt.toks.filter((t) => LEADING_NO.has(t.f) || NEG_POST.test(t.f)).map((t) => t.i));
  const negMessage = lastNeg >= 0 && !ORDER_RE.test(joinF(txt.toks.slice(lastNeg + 1)));
  const questionMessage = txt.q.size > 0 || QUESTION_RE.test(tf);
  const botAsked = (input.lastBotText ?? '').includes('?');
  const asks: string[] = [];
  const deferred: Array<() => void> = [];
  const reason = (rule: GroundingRule, op: LlmExtractedItem, why: string) => reasons.push({ rule, op: opView(op, cat), why });

  // "italiano" names both İtaliano Yarım and İtaliano Tam: the one in the cart
  for (const [id, list] of [...mentions]) {
    if (cartIds.has(id)) continue;
    const kept = list.filter((m) => m.kind !== 'head' || ![...mentions].some(([o, ol]) => o !== id && cartIds.has(o) && ol.some((x) => x.kind === 'head' && x.pos.join() === m.pos.join())));
    if (kept.length === 0) mentions.delete(id);
    else mentions.set(id, kept);
  }
  // ---- cart-relative mentions: "tam yapın" with İtaliano Yarım in the cart names İtaliano Tam
  for (const [id, it] of cat.items) {
    if (mentions.has(id) || it.isPack) continue;
    const ws = nameWords(it.name);
    for (const line of input.cart) {
      if (line.menuItemId === id || isMultiPackName(line.name)) continue;
      const lw = nameWords(line.name);
      const shared = ws.filter((w) => lw.includes(w) && !GENERIC_WORDS.has(w));
      const diff = ws.filter((w) => !lw.includes(w));
      if (shared.length === 0 || diff.length === 0) continue;
      const spans = findSpans(diff, txt).filter((pos) => !(mentions.get(line.menuItemId) ?? []).some((m) => subset(pos, m.pos)));
      if (spans.length > 0) {
        mentions.set(id, [mk(id, 'variant', spans[0], txt, line.menuItemId)]);
        break;
      }
    }
  }
  // ---- our offer + its size word: "Yarım mı, Tam mı?" → "tam alayım" names Choco Five Tam
  for (const [id, it] of cat.items) {
    if (mentions.has(id) || it.isPack) continue;
    const ws = nameWords(it.name);
    if (ws.length < 2 || !VARIANT_WORDS.has(ws[ws.length - 1])) continue;
    if (findSpans(ws.slice(0, -1), bot).length === 0) continue;
    const spans = findSpans([ws[ws.length - 1]], txt);
    const siblings = [...cat.items.entries()].filter(
      ([o, x]) => o !== id && nameWords(x.name).slice(0, -1).join(' ') === ws.slice(0, -1).join(' ') && (mentions.get(o) ?? []).length > 0,
    );
    if (spans.length > 0 && siblings.length === 0) mentions.set(id, [mk(id, 'variant', spans[0], txt)]);
  }

  // ---- category words ("makarna 3 olsun", "makarna değil sandviç olsun")
  const named = [...mentions.values()].flat();
  const categories = [...new Set([...cat.items.values()].map((i) => i.category).filter(Boolean))];
  const catMentions: Array<{ category: string; pos: number }> = [];
  for (const c of categories) {
    for (const cw of categoryWords(c)) {
      for (const t of txt.toks) {
        if (named.some((m) => m.pos.includes(t.i))) continue;
        if (catTokMatch(t, cw)) catMentions.push({ category: c, pos: t.i });
      }
    }
  }
  const catMentioned = (category: string) => catMentions.filter((m) => m.category === category || sameCategoryFamily(m.category, category));

  // ---- anchors and the numbers bound to them (R3)
  const anchors: Anchor[] = [...new Map(
    [
      ...named.map((m) => ({ key: m.id, start: m.start, end: m.end, clause: m.clause })),
      ...catMentions.map((c) => ({ key: `cat:${c.category}`, start: c.pos, end: c.pos, clause: txt.toks[c.pos].clause })),
    ].map((a) => [`${a.key}@${a.start}-${a.end}`, a] as const),
  ).values()];
  const inAnchor = new Set([...named.flatMap((m) => m.pos), ...catMentions.map((c) => c.pos)]);
  const numbers: Num[] = [];
  txt.toks.forEach((t, k) => {
    if (inAnchor.has(k)) return;
    const next = txt.toks[k + 1];
    // "birini", "bi tanesini", "1ini", "one of them": a part of a cart line
    const part = /^(bir|bi|1)(i|ini|isi|isini|ni)$/.exec(t.f) ? 1 : /^(iki|2)(sini|ini)$/.exec(t.f) ? 2 : null;
    if (part !== null) {
      numbers.push({ pos: k, n: part, weak: false, partitive: true });
      return;
    }
    // "ikiye çıkaralım", "3e düşür": a total
    const dat = /^(iki|uc|dort|bes|alti|\d{1,2})(ye|ya|e|a)$/.exec(t.f);
    if (dat) {
      numbers.push({ pos: k, n: toNumber(dat[1]) ?? 0, weak: false, partitive: false, dative: true });
      return;
    }
    const n = toNumber(t.f);
    if (n === undefined || n <= 0) return;
    // "bir kaç tane": a few, not one
    if ((t.f === 'bir' || t.f === 'bi') && next?.f === 'kac') return;
    // "bir de ayran", "bi de choco five": "also", not one
    if ((t.f === 'bir' || t.f === 'bi') && next && /^(de|da)$/.test(next.f)) return;
    if (next && next.clause === t.clause && UNIT_AFTER.test(next.f) && next.f !== 'of') return;
    // "3 of us" is a head count; "3 of them", "2 pieces of sandwich" are quantities
    if (next?.f === 'of' && /^(us|you)$/.test(txt.toks[k + 2]?.f ?? '')) return;
    const prev = txt.toks[k - 1];
    // "No 5" / "saat 8" / "for 3": no quantity — unless a product follows ("no 2 pepperoni", "for 2 pepperoni")
    if (prev && prev.clause === t.clause && BEFORE_EXCL.has(prev.f) && !((prev.f === 'for' || prev.f === 'no') && anchors.some((a) => a.start === k + 1 || (a.start === k + 2 && PRE_GLUE.has(txt.toks[k + 1]?.f ?? ''))))) return;
    if (prev?.f === 'no' && !/^(tane|adet)$/.test(next?.f ?? '') && !anchors.some((a) => a.start > k && a.start <= k + 3) && /\b(sok|sokak|cad|mah|apt|daire|kat)\b/.test(joinF(txt.toks))) return;
    const partitive = /^(tanesi\w*|birini|biri)$/.test(next?.f ?? '') || (next?.f === 'of' && /^(them|the|those|these)$/.test(txt.toks[k + 2]?.f ?? '') && /^(one|1)$/.test(t.f));
    numbers.push({ pos: k, n, weak: t.f === 'a' || t.f === 'an' || t.f === 'one' && !partitive, partitive });
  });
  const preTarget = (p: number, weak: boolean): Anchor | null => {
    const after = anchors.filter((a) => a.start > p && a.clause === txt.toks[p].clause).sort((a, b) => a.start - b.start)[0];
    if (!after) return null;
    const gap = txt.toks.slice(p + 1, after.start);
    if (weak && gap.some((g) => g.f !== 'more' && g.f !== 'daha')) return null;
    return gap.every((g) => PRE_GLUE.has(g.f)) && gap.length <= 3 ? after : null;
  };
  const postTarget = (p: number, weak: boolean): Anchor | null => {
    if (weak) return null;
    const before = anchors.filter((a) => a.end < p && a.clause === txt.toks[p].clause).sort((a, b) => b.end - a.end)[0];
    if (!before) return null;
    const gap = txt.toks.slice(before.end + 1, p);
    return gap.every((g) => POST_GLUE.has(g.f)) && gap.length <= 2 ? before : null;
  };
  const bound = new Map<string, Num[]>();
  const boundPos = new Set<number>();
  const bind = (a: Anchor, x: Num, replace = false) => {
    const list = replace ? [] : bound.get(a.key) ?? [];
    // "2 hifaii değil 3 hifaii", "iki ayran yerine üç ayran": the first is the old quantity
    const after = txt.toks.slice(a.end + 1).find((t) => !POST_GLUE.has(t.f));
    const before2 = ` ${txt.toks.slice(Math.max(0, x.pos - 2), x.pos).map((t) => t.f).join(' ')} `;
    const nextF = txt.toks[x.pos + 1]?.f ?? '';
    const old = (x.pos < a.start && !!after && /^(yerine|degil)$/.test(after.f)) ||
      / (instead of|rather than)$/.test(before2.trimEnd()) || / not $/.test(` ${txt.toks[x.pos - 1]?.f ?? ''} `) ||
      (/^(degil|cok|fazla)$/.test(nextF) && x.pos > a.end) ||
      // "italiano tam 3 ü 2 olsun": its 3 becomes 2
      (/^(u|i|yu|yi)$/.test(nextF) && toNumber(txt.toks[x.pos + 2]?.f ?? '') !== undefined);
    list.push({ ...x, old });
    bound.set(a.key, list);
    boundPos.add(x.pos);
  };
  // "Order: qty 2, item: Pesto; qty 1, item: Calzomix" / "Update: Yedigun qty 3 -> qty 2"
  for (const x of numbers) {
    if (!/^(qty|quantity|adet)$/.test(txt.toks[x.pos - 1]?.f ?? '') || boundPos.has(x.pos)) continue;
    const itemAt = txt.toks.findIndex((t, k) => k > x.pos && k <= x.pos + 3 && t.f === 'item');
    const a = itemAt >= 0
      ? anchors.filter((y) => y.start > itemAt && y.start <= itemAt + 3).sort((p, q) => p.start - q.start)[0]
      : anchors.filter((y) => y.end < x.pos).sort((p, q) => q.end - p.end)[0];
    if (!a) continue;
    const prevSame = (bound.get(a.key) ?? []).filter((b) => !b.old);
    if (itemAt < 0 && prevSame.length > 0) prevSame.forEach((b) => (b.old = true));
    bind(a, x);
  }
  const postStyle = new Set<number>();
  for (const clause of new Set(numbers.filter((x) => !x.partitive && !boundPos.has(x.pos)).map((x) => txt.toks[x.pos].clause))) {
    const ns = numbers.filter((x) => !x.partitive && !boundPos.has(x.pos) && txt.toks[x.pos].clause === clause);
    const pre = ns.filter((x) => preTarget(x.pos, x.weak)).length;
    const post = ns.filter((x) => postTarget(x.pos, x.weak)).length;
    const style = post > pre ? 'post' : 'pre';
    if (style === 'post') postStyle.add(clause);
    const taken = new Set<string>();
    for (const x of ns) {
      const a = (style === 'pre' ? preTarget(x.pos, x.weak) : postTarget(x.pos, x.weak)) ??
        (style === 'pre' ? postTarget(x.pos, x.weak) : preTarget(x.pos, x.weak));
      if (!a || taken.has(`${a.key}@${a.start}`)) continue;
      taken.add(`${a.key}@${a.start}`);
      bind(a, x);
    }
  }
  // looser pass: "pepsi olsun iki tane", "köri de ekleyin 2 tane", "iki tane şey ee efsane … hifaii"
  for (const x of numbers) {
    if (boundPos.has(x.pos) || x.weak || x.partitive) continue;
    const t = txt.toks[x.pos];
    const counted = /^\d/.test(t.f) || /^(tane|adet|pieces?)$/.test(txt.toks[x.pos + 1]?.f ?? '');
    if (!counted) continue;
    const free = anchors.filter((a) => a.clause === t.clause && !(bound.get(a.key) ?? []).some((b) => !b.old));
    const after = free.filter((a) => a.start > x.pos && a.start - x.pos <= 7).sort((a, b) => a.start - b.start)[0];
    const before = free.filter((a) => a.end < x.pos && x.pos - a.end <= 6).sort((a, b) => b.end - a.end)[0];
    const laterNumber = numbers.some((y) => y.pos > x.pos && !!after && y.pos < after.start);
    const useAfter = !!after && !laterNumber && (!before || after.start - x.pos <= x.pos - before.end) &&
      (!before || !numbers.some((y) => y.pos > x.pos && txt.toks[y.pos].clause === t.clause));
    const a = useAfter ? after : before ?? null;
    if (a) bind(a, x);
  }
  // a number alone in its clause ("…pepperoni sounds good. 3 of them", "ayran for the kids, two") belongs to the
  // product right before it; after "no wait" it corrects that product's number ("six waters? no wait five")
  for (const x of numbers) {
    if (boundPos.has(x.pos) || x.weak || x.partitive) continue;
    const c = txt.toks[x.pos].clause;
    if (anchors.some((a) => a.clause === c)) continue;
    const before = anchors.filter((a) => a.end < x.pos && a.clause === c - 1 && !a.key.startsWith('cat:')).sort((a, b) => b.end - a.end)[0];
    if (!before) continue;
    const fix = txt.toks.some((t) => t.clause === c && /^(no|wait|dur|yok|actually|aslinda|pardon)$/.test(t.f));
    if ((bound.get(before.key) ?? []).length && !fix) continue;
    bind(before, x, fix);
  }
  // "2 pizza … acılı", "2 tam sandviç italiano": the number of a category word belongs to the one product of it
  for (const [key, list] of [...bound]) {
    if (!key.startsWith('cat:')) continue;
    const c = key.slice(4);
    const clause = txt.toks[list[0].pos].clause;
    const ids = [...new Set(named.filter((m) => m.clause === clause && sameCategoryFamily(catOf(m.id), c)).map((m) => m.id))];
    if (ids.length === 1 && !(bound.get(ids[0]) ?? []).length) {
      bound.set(ids[0], list);
      bound.delete(key);
    }
  }
  // the number of a message without a product word ("2 olsun", "yok dur 3 çok 2 yeter", "make it 2 again")
  const free = numbers.filter((x) => !boundPos.has(x.pos) && !x.weak && !x.partitive && !/^(cok|fazla|too|not|degil)$/.test(txt.toks[x.pos + 1]?.f ?? '') && txt.toks[x.pos - 1]?.f !== 'not');
  const enough = free.find((x) => {
    const n1 = txt.toks[x.pos + 1]?.f ?? '';
    const n2 = /^(tane|adet)$/.test(n1) ? txt.toks[x.pos + 2]?.f ?? '' : n1;
    return /^(yeter\w*|enough|olsun|kalsin|is)$/.test(n2);
  });
  const contextual = free.length === 1 ? free[0] : enough ?? null;
  const partitive = numbers.find((x) => x.partitive && !boundPos.has(x.pos)) ?? null;

  /** a number our last message put before a product ("1 Choco Five Yarım + 2 Ayran", "2x Ayran") */
  const botNumber = (id: string): number | null => {
    for (const m of botMentions.get(id) ?? []) {
      // "2 Ayran", "2x Ayran"; "iki adet Margherita", "2 tane Tropicana" (R3c, TR-465, TR-331)
      let p = bot.toks[m.start - 1];
      const glued = !!p && p.clause === m.clause && /^(adet|tane)$/.test(p.f);
      if (glued) p = bot.toks[m.start - 2];
      if (!p || p.clause !== m.clause) continue;
      const n = /^\d{1,2}$/.test(p.f) ? Number(p.f) : /^(\d{1,2})x$/.test(p.f) ? Number(p.f.slice(0, -1)) : glued ? NUM_WORDS[p.f] ?? null : null;
      if (n) return n;
    }
    return null;
  };
  const ownQ = (res: RegExp[]) => {
    for (const re of res) {
      const m = re.exec(input.lastBotText ?? '');
      if (m) return { name: m[2], n: Number(m[3] ?? 1) };
    }
    return null;
  };
  const ownQtyQ = ownQ(OWN_QTY_Q);
  const ownOneMoreQ = ownQ(OWN_ONE_MORE_Q);

  // ---- R2: a mention that is refused or only asked about
  const leadingNoAt = txt.toks.findIndex((t) => LEADING_NO.has(t.f));
  const hasLeadingNo = leadingNoAt >= 0 && txt.toks.slice(0, leadingNoAt).every((t) => INTERJECTIONS.has(t.f));
  const NEG_GLUE = /^(da|de|ki|ise|hic|artik|simdi|onu|bunu|ben|biz|bunlari|it|that|any|either)$/;
  const negated = (m: Mention): boolean => {
    const toks = txt.toks;
    for (let k = m.start - 1; k >= Math.max(0, m.start - 2); k--) {
      if (toks[k].clause !== m.clause) break;
      if (!NEG_PRE.has(toks[k].f)) continue;
      if (/^(wait|dur|bekle)$/.test(toks[k + 1]?.f ?? '')) continue;
      // a leading "no X" is a change ("no wait dort peynirli"); "no X, Y" refuses X
      if (hasLeadingNo && k <= leadingNoAt + 1) return named.some((o) => o.id !== m.id && o.start > m.end);
      return true;
    }
    if (hasLeadingNo && m.start <= leadingNoAt + 2 && named.some((o) => o.id !== m.id && o.start > m.end && o.clause !== m.clause)) return true;
    // right after the product, only small words in between: "X istemiyorum", "X da olmaz", "X değil"
    for (let k = m.end + 1; k < toks.length && toks[k].clause === m.clause; k++) {
      const f = toks[k].f;
      if (NEG_POST.test(f)) return true;
      if (f === 'yok' && !/^(mu|mi|ise|ya)$/.test(toks[k + 1]?.f ?? '')) return true;
      if (f === 'gerek' && toks[k + 1]?.f === 'yok') return true;
      if (!NEG_GLUE.test(f)) {
        // "peynir mantarlı da vardı onu almayayım"
        const pr = toks.slice(k, k + 4).findIndex((t) => /^(onu|bunu|it|that)$/.test(t.f));
        if (pr >= 0 && toks[k + pr + 1] && NEG_POST.test(toks[k + pr + 1].f)) return true;
        break;
      }
    }
    return m.pos.some((p) => NEG_SUFFIX.test(toks[p].f));
  };
  const questioned = (m: Mention): boolean => {
    const seg = segment(txt, m, anchors);
    const s = joinF(seg);
    if (!(txt.q.has(m.clause) || QUESTION_RE.test(s))) return false;
    // "Anadolu yerine HİFAİİ tercih etsem olur mu acaba?": a change asked politely (TR-257)
    if (CHANGE_ASK.test(tf)) return false;
    // "bütçe dostu bi şey var mı 3lü yarım sandviç içecekli tatlılı": the pack named after the
    // question is the answer the customer gives himself (TR-127); "2li … menü var mı" stays a question
    if (m.pos.some((p) => /^\d+li$/.test(txt.toks[p].f)) && !txt.q.has(m.clause) &&
      /\b(var mi|var mu|varmi)\b/.test(tf) && !QUESTION_RE.test(joinF(txt.toks.slice(m.end + 1)))) return false;
    // the answer to our own question ("Margherita mı, Margherita Mantarlı mı?" → "margarita dedim di mi")
    if (botAsked && (botMentions.get(m.id) ?? []).length > 0) return false;
    return !((bound.get(m.id) ?? []).length > 0 || ORDER_RE.test(s) || seg.some((t) => (t.f === 'a' || t.f === 'an') && t.i === m.start - 1));
  };
  const positiveMentions = (id: string) => (mentions.get(id) ?? []).filter((m) => !negated(m) && !questioned(m));

  // ---- R4 cues
  const strongCue = STRONG_REPLACE_RE.test(tf) || /\b(degistir\w*|change|cevir\w*)\b/.test(tf);
  const numericInstead = /\b(instead of|yerine) (\d+|one|two|three|bir|iki|uc)\b|\b(\d+|bir|iki|uc) (tane )?yerine\b/.test(tf);
  const botIsSummary = /(Siparisiniz|Siparişiniz|Your order|Ara Toplam|Subtotal)/i.test(input.lastBotText ?? '');
  const leadingNoCue = hasLeadingNo && (!botAsked || botIsSummary || /\b(wait|dur|bekle)\b/.test(tf));
  const softCue = SOFT_REPLACE_RE.test(tf) || /\b(yap\w*|hmm+|himm+|wait|dur|change to|switch to)\b/.test(tf);
  const crossCue = strongCue || leadingNoCue || /\b(hmm+|himm+|wait|dur|aslinda|actually|vazgectim|donelim|back to|go back|final|kesin)\b/.test(tf);
  // "daha ucuz / daha iyi" compares; "bir tane daha", "1 ayran daha", "daha ekle" add
  const noCompare = tf.replace(/\bdaha (iyi|guzel|ucuz|pahali|buyuk|kucuk|az|cok|hafif|hizli|lezzetli|sicak|soguk|acili|mantikli|uygun)\w*/g, ' ');
  const addCue = ADD_CUE.test(noCompare) || /\b(one more|another|daha|de olsun|da olsun|tane de|ikisi de|hem)\b/.test(noCompare);
  const partitiveCue = !!partitive || /\b(one of them|one of the|birini|birisini|bir tanesi\w*|bi tanesi\w*)\b/.test(tf);
  const decreaseCue = txt.toks.some((t) => DECREASE.test(t.f)) || /\b(take .* out|too much|too many|cok fazla|fazla oldu|cok olur|yeter\w*|enough)\b/.test(tf);

  // ---- judge each op
  type Judged = { op: LlmExtractedItem; keep: boolean; grounded: Grounded; replaced?: boolean; mention?: Mention; trusted?: boolean; via?: string; again?: number };
  const judged: Judged[] = [];

  // D2: "hepsinden birer tane daha", "aynısından … hepsinden", "same again for everything": every
  // cart line once more (n with "ikişer"); a pack line is asked about. Not "tüm siparişi tekrar söyler misin".
  const distributive = /\b(birer|ikiser|ucer|dorder)\b/.exec(tf);
  const namedOnly = named.filter((m) => m.kind !== 'desc');
  const againAll = namedOnly.length === 0 && input.cart.length > 0 && !questionMessage && !negMessage && !SAY_RE.test(tf) &&
    ((ALL_RE.test(tf) && AGAIN_RE.test(tf) && AGAIN_QTY_RE.test(tf)) || (!!distributive && /\b(daha|more|again|tekrar)\b/.test(tf)));
  const againN = !againAll ? 0 : distributive ? { birer: 1, ikiser: 2, ucer: 3, dorder: 4 }[distributive[1]]! : contextual?.n ?? 1;
  const againPacks: string[] = [];
  // "aynısından bir tane daha" with more than one cart line and nothing named: which one is asked (not dropped silently)
  const againOne = !againAll && namedOnly.length === 0 && !questionMessage && !SAY_RE.test(tf) && txt.toks.some((t) => REL_WORDS.has(t.f)) &&
    new Set(input.cart.filter((c) => !isMultiPackName(c.name)).map((c) => c.menuItemId)).size >= 2;
  let againAsked = false;

  // R1b: the answer to a pick of a pack we offered or that is in the cart is the pick's name alone
  // ("napolitan", "birincide hifaii ve anadolu", "köri olsun bir tane"): the model's pack op with
  // those picks is grounded by them (TR-052, TR-256, TR-276, TR-392)
  const earlierBot = (input.earlierBotTexts ?? []).slice(0, 3).map((x) => tokenize(x));
  for (const b of earlierBot) for (const t of b.toks) t.known = vocab.has(t.f);
  const packOffered = (id: string) => cartIds.has(id) || (botMentions.get(id) ?? []).length > 0 ||
    earlierBot.some((b) => (mentionsIn(b, { items: new Map([[id, cat.items.get(id)!]]) }, false).get(id) ?? []).length > 0);
  const pickSaid = (op: LlmExtractedItem) =>
    op.optionSelections.length > 0 &&
    op.optionSelections.every((sel) => {
      const ws = nameWords(String(sel.optionName ?? '').replace(/\s*\+\s*\d+.*$/, ''));
      return ws.length > 0 && findSpans(ws, txt).some((pos) => !negated(mk(op.menuItemId, 'full', pos, txt)));
    });
  // "Margherita mı, yoksa Margherita Mantarlı mı?" → "mantarlısından değil … sade olanından" (TR-465):
  // the product of our choice question is grounded by the other option refused, by "sade / normal
  // olanı" for the plain one, or by its own distinguishing word
  const botChoice = botAsked && !questionMessage && (bot.toks.some((t) => t.f === 'yoksa') || bot.toks.filter((t) => t.f === 'mi' || t.f === 'mu').length >= 2);
  const stemHit = (t: Tok, w: string) => w.length >= 4 && (t.f.startsWith(w) || (w.length >= 6 && t.f.startsWith(w.slice(0, -1))));
  const choiceAnswer = (id: string): boolean => {
    if (!botChoice || (botMentions.get(id) ?? []).length === 0) return false;
    const mine = nameWords(nameOf(id));
    const others = [...botMentions.keys()].filter((o) => o !== id && !isPack(o));
    for (const o of others) {
      const theirs = nameWords(nameOf(o));
      const extraOther = theirs.filter((w) => !mine.includes(w));
      const extraMine = mine.filter((w) => !theirs.includes(w));
      // they share a name word: two versions of one product
      if (!mine.some((w) => theirs.includes(w))) continue;
      const refusedOther = txt.toks.some((t, k) => extraOther.some((w) => stemHit(t, w)) &&
        txt.toks.slice(k + 1, k + 3).some((n) => NEG_POST.test(n.f) || n.f === 'yok'));
      const plain = extraMine.length === 0 && extraOther.length > 0 && txt.toks.some((t, k) => PLAIN.test(t.f) && /^olan\w*$/.test(txt.toks[k + 1]?.f ?? ''));
      const ownWord = extraMine.length > 0 && txt.toks.some((t, k) => extraMine.some((w) => stemHit(t, w)) &&
        !txt.toks.slice(k + 1, k + 3).some((n) => NEG_POST.test(n.f) || n.f === 'yok'));
      if (refusedOther || plain || ownWord) return true;
    }
    return false;
  };
  const pickPacks = new Set(input.ops.filter((op) => (op.action === 'add' || op.action === 'set') && isPack(op.menuItemId) && pickSaid(op)).map((op) => op.menuItemId));

  input.ops.forEach((op, idx) => {
    if (input.trusted?.has(idx) || (op.action !== 'add' && op.action !== 'set') || !cat.items.has(op.menuItemId)) {
      judged.push({ op, keep: true, grounded: 'name', trusted: true });
      return;
    }
    const id = op.menuItemId;
    const all = mentions.get(id) ?? [];
    const pos = positiveMentions(id);
    const lowers = op.action === 'set' && op.qty < cartQty(id);
    if (all.length > 0 && pos.length === 0 && !lowers) {
      reason('R2', op, all.some(negated) ? 'product refused in this message' : 'product only asked about');
      judged.push({ op, keep: false, grounded: null });
      return;
    }
    if (all.length > 0) {
      // R1: a dish the menu does not have, written right after the product ("ayran aşı çorbası")
      const m = pos[0] ?? all[0];
      const menuWords = [...cat.items.values()].flatMap((i) => [i.name, i.category, i.description ?? '', ...i.synonyms]).flatMap((x) => nameWords(x));
      for (let k = m.end + 1; k <= m.end + 2 && k < txt.toks.length && txt.toks[k].clause === m.clause; k++) {
        const w = txt.toks[k].f;
        const dish = DISH_TYPE_WORDS.find((d) => w === d || (w.startsWith(d) && w.length - d.length <= 3));
        if (!dish || menuWords.some((x) => x.startsWith(dish))) continue;
        const phrase = txt.toks.slice(m.start, k + 1).map((t) => t.raw).join(' ');
        reason('R1', op, `dish not on the menu: ${phrase}`);
        asks.push(`Menümüzde ${phrase} bulunmuyor. ${nameOf(id)} ister misiniz?`);
        judged.push({ op, keep: false, grounded: null });
        return;
      }
      judged.push({ op, keep: true, grounded: m.kind === 'variant' ? 'variant' : 'name', mention: m });
      return;
    }
    // no mention of the product itself
    if (againAll && cartIds.has(id)) {
      if (isPack(id)) {
        if (!againPacks.includes(nameOf(id))) againPacks.push(nameOf(id));
        judged.push({ op: { ...op, action: 'keep', qty: cartQty(id) }, keep: true, grounded: null });
      } else judged.push({ op, keep: true, grounded: 'repeat', again: againN });
      return;
    }
    if (pickPacks.has(id) && packOffered(id)) {
      judged.push({ op, keep: true, grounded: 'pick' });
      return;
    }
    if (choiceAnswer(id)) {
      judged.push({ op, keep: true, grounded: 'bot' });
      return;
    }
    const inCart = cartIds.has(id);
    const category = catOf(id);
    const lineWords = nameWords(nameOf(id));
    if (inCart) {
      // "makarna 3 olsun": the category word names the only cart line of that category
      const linesOfCat = [...new Set(input.cart.filter((c) => !isMultiPackName(c.name) && sameCategoryFamily(c.category || catOf(c.menuItemId), category)).map((c) => c.menuItemId))];
      if (category && linesOfCat.length === 1 && catMentioned(category).length > 0) {
        judged.push({ op, keep: true, grounded: 'catref' });
        return;
      }
      // "ayranı 2 yapın" with Büyük Ayran in the cart (and no plain Ayran)
      const shorter = [...mentions.keys()].filter((o) => !cartIds.has(o) && nameWords(nameOf(o)).every((w) => lineWords.includes(w)));
      if (shorter.length > 0) {
        judged.push({ op, keep: true, grounded: 'name', via: shorter[0] });
        return;
      }
      // "bi tanesini high five özel yapalım", "yok dur 3 çok 2 yeter", "make it 2 again": a change of a cart line
      const multi = input.cart.filter((c) => c.qty > 1);
      const pointed = (botMentions.get(id) ?? []).length > 0 || new Set(input.cart.map((c) => c.menuItemId)).size === 1;
      if (op.action === 'set' && (partitiveCue || contextual !== null || decreaseCue) && (pointed || (partitiveCue && multi.length === 1 && multi[0].menuItemId === id))) {
        judged.push({ op, keep: true, grounded: partitiveCue ? 'partitive' : 'bot' });
        return;
      }
    }
    const offered = (botMentions.get(id) ?? []).length > 0 || (!!ownQtyQ && foldTr(ownQtyQ.name) === foldTr(nameOf(id))) || (!!ownOneMoreQ && foldTr(ownOneMoreQ.name) === foldTr(nameOf(id)));
    const ownAnswer = ((!!ownQtyQ && foldTr(ownQtyQ.name) === foldTr(nameOf(id))) || (!!ownOneMoreQ && foldTr(ownOneMoreQ.name) === foldTr(nameOf(id)))) &&
      /\b(toplam|total|olsun|daha|more|add|ekle\w*|evet|yes|tamam|ok)\b/.test(tf);
    if (offered && (accepted || contextual !== null || ownAnswer) && named.length === 0) {
      judged.push({ op, keep: true, grounded: 'bot' });
      return;
    }
    if (inCart && op.action === 'add' && txt.toks.some((t) => REL_WORDS.has(t.f)) && named.length === 0 &&
      (new Set(input.cart.map((c) => c.menuItemId)).size === 1 || (botMentions.get(id) ?? []).length > 0)) {
      judged.push({ op, keep: true, grounded: 'repeat' });
      return;
    }
    // ungrounded
    if (inCart) {
      reason('R1', op, 'cart product not named in this message — kept as it is');
      judged.push({ op: { ...op, action: 'keep', qty: cartQty(id) }, keep: true, grounded: null });
      if (againOne && !againAsked) {
        againAsked = true;
        const names = [...new Map(input.cart.filter((c) => !isMultiPackName(c.name)).map((c) => [c.menuItemId, c.name] as const)).values()];
        asks.push(`Hangisinden bir tane daha ekleyeyim: ${listTr(names)}?`);
      }
      return;
    }
    reason('R1', op, 'product not named in this message');
    judged.push({ op, keep: false, grounded: null });
    // a refusal or a question gets its answer from the flow, not a product offer
    if (negMessage || questionMessage) return;
    const slot = asks.length;
    asks.push('');
    deferred.push(() => {
      const q = askFor();
      if (q) asks[slot] = q;
    });
    const askFor = (): string | null => {
    const cm = catMentioned(category);
    if (cm.length > 0) {
      // the word belongs to a product named next to it ("pesto makarna"), or to a cart line it changed
      if (named.some((n) => cm.some((c) => Math.abs(n.start - c.pos) <= 1 || Math.abs(n.end - c.pos) <= 1))) return null;
      if (judged.some((j) => j.grounded === 'catref' && sameCategoryFamily(catOf(j.op.menuItemId), category))) return null;
      // a pack the customer gave a size to ("2li efsane içecekli") is not answered with a list of single pizzas
      const sizedPack = isPack(id) && txt.toks.some((t) => t.alts.some((x) => /^\d+li$/.test(x)));
      const opts = [...cat.items.values()].filter((it) => !it.isPack && sameCategoryFamily(it.category, category)).map((it) => it.name).slice(0, 6);
      if (opts.length >= 2 && !sizedPack) return `Hangisini istersiniz: ${listTr(opts)}?`;
    }
    const others = [...mentions.keys()].filter((o) => o !== id && !input.ops.some((x) => x.menuItemId === o) && !cartIds.has(o) && positiveMentions(o).length > 0);
    return `${others.length === 1 ? nameOf(others[0]) : nameOf(id)} eklememi ister misiniz?`;
    };
  });
  // (after every op is judged: a category word used by a cart change asks nothing)
  deferred.forEach((f) => f());
  if (againAll) {
    // the cart lines the model left out get their "one more" too; packs are asked about
    for (const c of input.cart) {
      if (isMultiPackName(c.name)) {
        if (!againPacks.includes(c.name)) againPacks.push(c.name);
        continue;
      }
      if (judged.some((j) => j.op.menuItemId === c.menuItemId && j.grounded === 'repeat')) continue;
      const op: LlmExtractedItem = { menuItemId: c.menuItemId, qty: againN, action: 'add', optionSelections: [], extras: [], notes: null, itemConfidence: 0.9 };
      for (const j of judged) if (j.op.menuItemId === c.menuItemId && j.op.action === 'keep') j.keep = false;
      judged.push({ op, keep: true, grounded: 'repeat', again: againN });
      reason('R3', op, `every cart line ${againN} more: ${c.name}`);
    }
    if (againPacks.length > 0) asks.push(`${listVe(againPacks)} için de ${againN === 1 ? 'bir' : againN} tane daha ekleyeyim mi?`);
  }

  // ---- R4: a change returned as an addition
  const extra: LlmExtractedItem[] = [];
  const isTrusted = (j: Judged) => !!j.trusted && (j.op.action === 'add' || j.op.action === 'set') && input.ops.includes(j.op) && !!input.trusted?.has(input.ops.indexOf(j.op));
  const changing = judged.filter((j) => j.keep && (j.op.action === 'add' || j.op.action === 'set') && !isTrusted(j));
  const removes = input.ops.filter((o) => o.action === 'remove');
  const changeIds = [...new Set(changing.map((j) => j.op.menuItemId))];
  const isVariant = changing.some((j) => j.grounded === 'variant');
  // "peynir mantarlı da vardı onu almayayım yerine acılı": the change is about a product not in the cart
  const otherRefused = named.some((m) => !cartIds.has(m.id) && !changeIds.includes(m.id) && (negated(m) || /^(yerine|degil)$/.test(txt.toks[m.end + 1]?.f ?? '')));
  const replaceOk = !addCue && !otherRefused && (strongCue || softCue || leadingNoCue || isVariant);
  if (changeIds.length === 1 && removes.length === 0 && replaceOk) {
    const j = changing.find((x) => x.op.menuItemId === changeIds[0])!;
    const id = j.op.menuItemId;
    const inCart = cartIds.has(id);
    // soft words only for a product not in the cart yet; "instead of 1" is a quantity change
    if (!isPack(id) && (!inCart || (strongCue && !numericInstead))) {
      const cls = classOf(catOf(id), nameOf(id));
      const lines = [...new Map(input.cart.filter((c) => c.menuItemId !== id && !isMultiPackName(c.name)).map((c) => [c.menuItemId, c] as const)).values()]
        .filter((c) => classOf(c.category || catOf(c.menuItemId), c.name) === cls);
      const lineCat = (c: GroundingCartLine) => c.category || catOf(c.menuItemId);
      const namedLines = lines.filter((c) => (mentions.get(c.menuItemId) ?? []).length > 0);
      const family = lines.filter((c) => sameCategoryFamily(lineCat(c), catOf(id)));
      const byCatWord = lines.filter((c) => catMentions.some((m) => sameCategoryFamily(m.category, lineCat(c))));
      let target: GroundingCartLine | null = null;
      let ambiguous: GroundingCartLine[] = [];
      if (namedLines.length === 1) target = namedLines[0];
      else if (j.mention?.target) target = lines.find((c) => c.menuItemId === j.mention!.target) ?? null;
      else if (byCatWord.length === 1 && !catMentions.some((m) => sameCategoryFamily(m.category, catOf(id)))) target = byCatWord[0];
      else if (family.length === 1) target = family[0];
      else if (family.length === 0 && lines.length === 1 && cls === 'main' && crossCue) target = lines[0];
      else if (strongCue || leadingNoCue || isVariant) ambiguous = family.length > 1 ? family : lines.length > 1 && cls === 'main' && crossCue ? lines : [];
      if (target) {
        const qty = cartQty(target.menuItemId);
        extra.push({ menuItemId: target.menuItemId, qty, action: 'remove', optionSelections: [], extras: [], notes: null, itemConfidence: 0.9 });
        for (const k of judged) if (k.op.menuItemId === target.menuItemId && k.op.action === 'keep') k.keep = false;
        if (!inCart) {
          j.replaced = true;
          const said = (bound.get(id) ?? []).filter((b) => !b.old);
          const newQty = said.length > 0 ? said.reduce((s, b) => s + b.n, 0) : qty;
          if (j.op.qty !== newQty || j.op.action !== 'add') j.op = { ...j.op, action: 'add', qty: newQty };
          reason('R4', j.op, `change: ${nameOf(target.menuItemId)} → ${nameOf(id)} (${newQty})`);
        } else {
          // "make that 2 acili instead": the other line goes
          reason('R4', j.op, `change: ${nameOf(target.menuItemId)} → ${nameOf(id)}`);
        }
      } else if (ambiguous.length > 1 && !inCart) {
        j.keep = false;
        reason('R4', j.op, `change target unclear: ${ambiguous.map((c) => c.name).join(', ')}`);
        asks.push(`Hangi ürünün yerine ${nameOf(id)} koyayım: ${listTr(ambiguous.map((c) => c.name))}?`);
      }
    }
  } else if (changeIds.length === 1 && removes.length === 1 && !addCue) {
    // the model's own swap ("pepsi değil seven up olsun"): the new line keeps the replaced quantity
    const j = changing.find((x) => x.op.menuItemId === changeIds[0])!;
    const id = j.op.menuItemId;
    const old = removes[0];
    if (!cartIds.has(id) && !isPack(id) && j.op.action === 'add' && !(bound.get(id) ?? []).some((b) => !b.old) && old.menuItemId !== id && !contextual &&
      sameCategoryFamily(catOf(old.menuItemId), catOf(id))) {
      const qty = cartQty(old.menuItemId);
      if (qty > 0) {
        j.replaced = true;
        if (j.op.qty !== qty) {
          j.op = { ...j.op, qty: Math.min(qty, 50) };
          reason('R4', j.op, 'changed line keeps the replaced quantity');
        }
      }
    }
  } else if (changeIds.length === 0 && removes.length === 1 && (strongCue || /\b(yap\w*|make|olsun|change to|switch to|turn)\b/.test(tf)) && !addCue) {
    // "makarnayı kremalı mantarlı yapın": the model removed the old line and forgot the new one (TR-095)
    const old = removes[0];
    const cls = classOf(catOf(old.menuItemId), nameOf(old.menuItemId));
    // a product our own plural swap already adds ("pepsileri seven up yapın": remove 2 Pepsi + add 2 Seven Up, trusted) is not added twice (TR-285)
    const fresh = [...mentions.keys()].filter(
      (id) => id !== old.menuItemId && !cartIds.has(id) && !isPack(id) && classOf(catOf(id), nameOf(id)) === cls &&
        !input.ops.some((o) => o.menuItemId === id && (o.action === 'add' || o.action === 'set')) &&
        (mentions.get(id) ?? []).some((m) => m.kind === 'full' || m.kind === 'syn') && positiveMentions(id).length > 0,
    );
    if (fresh.length === 1 && cartIds.has(old.menuItemId)) {
      const said = (bound.get(fresh[0]) ?? []).filter((b) => !b.old).reduce((s, b) => s + b.n, 0);
      const line = input.cart.find((c) => c.menuItemId === old.menuItemId);
      const op: LlmExtractedItem = {
        menuItemId: fresh[0], qty: said > 0 ? said : cartQty(old.menuItemId), action: 'add', optionSelections: [], extras: [],
        notes: line?.notes ?? null, itemConfidence: 0.9,
      };
      judged.push({ op, keep: true, grounded: 'name', replaced: true });
      reason('R4', op, `change: ${nameOf(old.menuItemId)} → ${nameOf(fresh[0])} (the new product was missing)`);
    }
  }

  // ---- R3: quantities
  const collective = COLLECTIVE.test(tf);
  const both = BOTH_WORDS.test(tf);
  const correction = hasLeadingNo || /\b(wait|dur|pardon|sorry|aslinda|actually|hmm+)\b/.test(tf);
  const near = (from: number, to: number, test: (t: Tok) => boolean) => txt.toks.slice(Math.max(0, from), Math.max(0, to + 1)).some(test);
  for (const j of judged) {
    if (!j.keep || (j.op.action !== 'add' && j.op.action !== 'set') || isTrusted(j) || !cat.items.has(j.op.menuItemId)) continue;
    // the picks of a pack: the model's pack op as it is
    if (j.grounded === 'pick') continue;
    const id = j.op.menuItemId;
    let said = [...(bound.get(id) ?? []), ...(j.via ? bound.get(j.via) ?? [] : [])];
    if (j.grounded === 'catref') said.push(...catMentioned(catOf(id)).flatMap((c) => bound.get(`cat:${c.category}`) ?? []));
    const hadOld = said.some((b) => b.old);
    said = [...new Map(said.map((b) => [b.pos, b] as const)).values()].filter((b) => !b.old);
    // "aslında 2 seven up yerine 3 olsun": the number left over is the new one
    if (said.length === 0 && contextual && cartIds.has(id) && (hadOld || (['bot', 'repeat', 'partitive', 'catref', 'name'].includes(j.grounded ?? '') &&
      !(mentions.get(id) ?? []).length))) said = [{ ...contextual, ctx: true }];
    if (said.length === 0 && partitive && j.op.action === 'set' && cartIds.has(id)) said = [partitive];
    const existing = cartIds.has(id) && j.op.optionSelections.length === 0 ? cartQty(id) : 0;
    const setTotal = (total: number, why: string) => {
      const now = j.op.action === 'add' ? existing + j.op.qty : j.op.qty;
      if (now === total) return;
      j.op = total > existing && j.op.action === 'add' ? { ...j.op, qty: total - existing } : { ...j.op, action: 'set', qty: total };
      reason('R3', j.op, why);
    };
    if (j.replaced) {
      if (said.length > 0 && j.op.qty !== said.reduce((s, b) => s + b.n, 0)) {
        j.op = { ...j.op, qty: said.reduce((s, b) => s + b.n, 0) };
        reason('R3', j.op, 'replacement: the said quantity');
      }
      continue;
    }
    if (j.again) {
      setTotal(existing + j.again, `every cart line ${j.again} more`);
      continue;
    }
    if (collective && said.length === 0) continue;
    const fromBot = said.length === 0 && j.grounded === 'bot' ? botNumber(id) : null;
    if (existing === 0) {
      // "ikisi de füme cheddar tam", "both": as many as the model counted
      if (said.length === 0 && both) continue;
      // "switch 2 of the pepsi to seven up", "bi tanesini high five özel yapalım": the moved part
      const moved = said.length === 0 && (strongCue || softCue || partitiveCue)
        ? judged.filter((k) => k !== j && k.keep && k.op.action === 'set' && cartIds.has(k.op.menuItemId) && k.op.qty < cartQty(k.op.menuItemId))
        : [];
      // per mention its last strong number ("1 meat five ekstra cheddarlı, 1 meat five normal" = 2; "a water … ok a su" = 1)
      const perAnchor = new Map<number, number>();
      for (const b of said.filter((x) => !x.weak)) {
        const a = anchors.filter((x) => x.key === id || x.key === j.via).sort((p, q) => Math.abs(p.start - b.pos) - Math.abs(q.start - b.pos))[0];
        perAnchor.set(a?.start ?? -1, b.n);
      }
      const strongSum = [...perAnchor.values()].reduce((x, y) => x + y, 0);
      // "actually make it 2, one with extra cheddar": the one number of the message
      const ctxNew = said.length === 0 && contextual && changing.length === 1 &&
        (/^(tane|adet|olsun|of|pieces?|x)$/.test(txt.toks[contextual.pos + 1]?.f ?? '') || /^(it|that)$/.test(txt.toks[contextual.pos - 1]?.f ?? ''))
        ? contextual.n : null;
      // our offer with no number in the message ("sade olanından" after "iki adet Margherita … mı?"): the model's count (R3b)
      const target = moved.length === 1 ? cartQty(moved[0].op.menuItemId) - moved[0].op.qty
        : said.length > 0 ? (strongSum > 0 ? strongSum : 1) : ctxNew ?? fromBot ?? (j.grounded === 'bot' && numbers.length === 0 ? j.op.qty : 1);
      // the model split the said total over rows of one product ("1 meat five ekstra cheddarlı olsun
      // 1 meat five normal", "3lü makarna içecekli menüden iki tane … ikisi farklı"): the rows stand (R3a, TR-326, TR-150)
      const rows = judged.filter((k) => k.keep && k.op.menuItemId === id && k.op.action === 'add' && !k.replaced && !isTrusted(k) && k.grounded !== 'pick');
      if (moved.length !== 1 && rows.length > 1 && rows.reduce((x, k) => x + k.op.qty, 0) === target) continue;
      if (j.op.qty !== target) {
        j.op = { ...j.op, qty: target };
        reason('R3', j.op, said.length > 0 ? `quantity said: ${target}` : fromBot !== null ? `quantity from our offer: ${fromBot}` : 'no quantity said: 1');
      }
      continue;
    }
    // the words of this product: its own segment (in "pesto 1 napolitan 1 olsun" the words after it), or the whole message
    const anchorsOf = anchors.filter((a) => a.key === id || (j.grounded === 'catref' && a.key.startsWith('cat:')));
    const around = said.some((b) => b.ctx) || anchorsOf.length === 0
      ? txt.toks
      : anchorsOf.flatMap((a) => segment(txt, { id, kind: 'full', pos: [a.start, a.end], start: a.start, end: a.end, clause: a.clause }, anchors)
        .filter((t) => !(postStyle.has(a.clause) && t.i < a.start)));
    const aroundF = joinF(around);
    const relAnchor = anchorsOf.some((a) => near(a.start - 3, a.end + 2, (t) => REL_WORDS.has(t.f)));
    const absStrong =
      around.some((t) => ABS_STRONG.test(t.f)) ||
      // "make the pepperoni 3", "pepperoniyi 3 yap"
      anchorsOf.some((a) => near(a.start - 3, a.start - 1, (t) => ABS_STRONG.test(t.f))) ||
      // "make it 2 of them", "two of those"
      said.some((b) => txt.toks[b.pos + 1]?.f === 'of' && /^(them|those|these|it)$/.test(txt.toks[b.pos + 2]?.f ?? '')) ||
      // "ayrandan 2 tane", "yarımdan üç tane": the ablative counts a total
      anchorsOf.some((a) => /(dan|den|tan|ten)$/.test(txt.toks[a.end].f) && said.some((b) => b.pos > a.end)) ||
      (!!ownQtyQ && /\b(toplam|total|olsun|in total)\b/.test(tf) && !/\b(daha|more)\b/.test(tf)) ||
      (/\b(kac (adet|tane)|how many)\b/.test(foldTr(input.lastBotText ?? '')) && j.grounded === 'bot') ||
      correction;
    const absWeak = around.some((t) => ABS_WORDS.test(t.f)) || anchorsOf.some((a) => txt.toks.filter((t) => t.clause === a.clause).slice(-2).some((t) => ABS_WORDS.test(t.f)));
    const addHere = ADD_CUE.test(aroundF) || /\b(de olsun|da olsun|tane de)\b/.test(aroundF);
    if (said.length === 0) {
      if (relAnchor || j.grounded === 'repeat' || (!!ownOneMoreQ && accepted) || (!!ownQtyQ && /\b(daha|more|ekle\w*|add)\b/.test(tf))) {
        const n = ownQtyQ && foldTr(ownQtyQ.name) === foldTr(nameOf(id)) ? ownQtyQ.n : 1;
        setTotal(existing + n, n === 1 ? 'one more' : `${n} more`);
      } else if (ownQtyQ && foldTr(ownQtyQ.name) === foldTr(nameOf(id)) && absStrong) setTotal(ownQtyQ.n, `total ${ownQtyQ.n}`);
      else if (both) setTotal(existing, 'both stay: quantity unchanged');
      else if (j.op.action === 'add' && addCue && j.grounded !== 'bot') {
        j.keep = false;
        reason('R3', j.op, 'already in the cart, no quantity said');
        asks.push(`Sepetinizde ${existing} ${nameOf(id)} var. Bir tane daha ekleyeyim mi?`);
      } else if (j.op.action === 'set' && (decreaseCue || partitiveCue)) continue;
      else if (j.grounded === 'bot' && fromBot !== null) setTotal(fromBot, `quantity from our offer: ${fromBot}`);
      else if (j.grounded === 'bot' && accepted) continue;
      else setTotal(existing, 'no quantity said: unchanged');
      continue;
    }
    const totals = new Set<number>();
    for (const b of said) {
      const relB = near(b.pos - 2, b.pos + 2, (t) => REL_WORDS.has(t.f));
      if (relB || addHere) totals.add(existing + b.n);
      if (absStrong || absWeak || b.ctx || b.dative) totals.add(b.n);
      if (b.partitive || decreaseCue) totals.add(existing - b.n);
    }
    const modelTotal = j.op.action === 'add' ? existing + j.op.qty : j.op.qty;
    if (totals.has(modelTotal)) continue;
    const valid = [...totals].filter((x) => x >= 1);
    if (valid.length === 1) {
      setTotal(valid[0], valid[0] > existing && !absStrong && !absWeak ? `${valid[0] - existing} more` : `total ${valid[0]}`);
      continue;
    }
    const n = said[said.length - 1].n;
    j.keep = false;
    reason('R3', j.op, `bare quantity ${n} for a cart line of ${existing}`);
    asks.push(`Sepetinizde ${existing} ${nameOf(id)} var. Toplam ${n} tane mi olsun, yoksa ${n} tane daha mı ekleyeyim?`);
  }

  // ---- result (R12: one question; several products not applied are offered together:
  // "Pesto, Napolitan ve Kremalı Mantarlı eklememi ister misiniz?")
  const apply = [...judged.filter((j) => j.keep).map((j) => j.op), ...extra];
  let ask = asks.find((a) => !!a) ?? null;
  const offerOf = (a: string) => /^(.+) eklememi ister misiniz\?$/.exec(a)?.[1] ?? null;
  if (ask && offerOf(ask)) {
    const names = [...new Set(asks.map(offerOf).filter((n): n is string => !!n))];
    if (names.length > 1) ask = `${listVe(names)} eklememi ister misiniz?`;
  }
  return { apply, ask, reasons };
}
