/**
 * Category requests and numbered multi-packs — LLM-free.
 *
 * WHY (High Five, 13.11.2026): the customer wrote "Gurme  pizza" and the bot
 * started a "2'li Efsane Pizza" bundle; "Tek istiyorum" got "Menüde tekli pizza
 * yok" (wrong — every pizza category has single pizzas) and "Tek pizza
 * istiyorum" started the same 2'li bundle again. Root cause in the candidate
 * search: the 36 pizza bundles carry the word "Pizza" in their names (and as a
 * weight-2 synonym), the single pizzas do not ("Anadolu", "Margherita"), so a
 * message naming only a category filled the top-10 candidate list with bundles
 * and the extractor never saw a single pizza.
 *
 * A message that names only a category ("gurme pizza", "pizza", "tatlı var
 * mı", "tek pizza istiyorum") is now answered with that category's products
 * and prices — no model call, no cart change — and the customer picks.
 *
 * Pure and dependency-free on purpose (category-request.spec.ts).
 */
import { foldTr, words } from './flow-text-signals';

export interface CategoryMenuItem {
  id: string;
  name: string;
  price: number;
  isActive: boolean;
}

export interface CategoryMenu {
  name: string;
  items: CategoryMenuItem[];
}

export interface CategoryRequest {
  /** Category names in menu order; empty only for a bare "tek istiyorum". */
  categories: string[];
  /** "tek" / "tekli": the customer wants single products, not a multi-pack. */
  single: boolean;
  /** "bir de", "da", "daha": something IN ADDITION — never replaces a cart line. */
  addition: boolean;
}

const ADDITION_WORDS = new Set(['de', 'da', 'daha', 'ayrica', 'ekle', 'ilave']);

// Words that fold onto a category word but usually mean something else:
// "durum" (status) = folded "dürüm", "ürünler", "ana", "yan". A message built on
// them goes to the NLU as before.
const AMBIGUOUS_STEMS = new Set(['durum', 'urun', 'ana', 'yan', 'cesit', 'ekstra']);

/** "2'li Efsane Pizza", "3'lü Gurme Pizza + İçecek", "4 lü Menü": a numbered multi-pack. */
export function isMultiPackName(name: string): boolean {
  return /^\s*\d+\s*['’`´]?\s*l[iu]\b/.test(foldTr(name));
}

const MULTI_WORDS = /^(iki|uc|dort|bes|alti)l[iu]/;

/**
 * Does the text ask for a multi-pack at all? A digit ("2 pizza", "2'li"),
 * "ikili / üçlü", a menu word or a campaign. Without one, a bundle must never
 * be chosen for the customer.
 */
export function hasMultiPackCue(raw: string): boolean {
  const ws = words(raw);
  return ws.some(
    (w) =>
      /\d/.test(w) ||
      MULTI_WORDS.test(w) ||
      (w.startsWith('menu') && !/^menu(m|lu|suz)/.test(w)) ||
      w.startsWith('kampanya') ||
      w === 'combo' ||
      w === 'kombo'
  );
}

const SINGLE_WORDS = new Set(['tek', 'tekli', 'teklisi', 'teklileri', 'teklerden']);

// Words that may stand next to a category name. Anything else (a product, an
// ingredient, an address) makes the message something for the NLU.
const FILLERS = new Set([
  // want / order
  'istiyorum', 'isterim', 'istiyoruz', 'isteriz', 'istesem', 'olsun', 'olur', 'alayim', 'alalim', 'alabilir',
  'alabilirmiyim', 'alabilirmiyiz', 'alacagim', 'alicam', 'alirim', 'siparis', 'vermek', 'icin',
  'lutfen', 'bir', 'bi', 'tane', 'adet', 'sadece', 'yalniz', 'yalnizca', 'de', 'da',
  // what is there
  'ne', 'neler', 'nelerdir', 'nedir', 'var', 'varmi', 'mi', 'mu', 'misiniz', 'musunuz', 'hangi', 'hangileri',
  'hangisi', 'sizde', 'sizin', 'cesit', 'cesitler', 'cesitleri', 'cesitleriniz', 'cesitlerin', 'cesidi',
  'secenek', 'secenekler', 'secenekleri', 'liste', 'listesi', 'bakalim', 'bakayim', 'goster', 'gosterir',
  'gosterirmisin', 'gosterirmisiniz', 'yazar', 'yazarmisin', 'yazarmisiniz', 'neymis', 'nelermis',
  // courtesy
  'merhaba', 'merhabalar', 'selam', 'selamlar', 'slm', 'mrb', 'iyi', 'gunler', 'aksamlar', 'kolay', 'gelsin',
  'hocam', 'abi', 'abla', 'efendim', 'tesekkurler', 'sagol', 'peki', 'tamam',
  ...SINGLE_WORDS,
]);

// Longest first. Case / possessive / plural endings: "pizzalarınızdan" → pizza.
const SUFFIXES = [
  'larinizdan', 'lerinizden', 'larimizdan', 'lerimizden', 'larimiz', 'lerimiz', 'lariniz', 'leriniz', 'lardan',
  'lerden', 'lari', 'leri', 'lar', 'ler', 'dan', 'den', 'tan', 'ten', 'yi', 'yu', 'ya', 'ye', 'si', 'su',
];

/** A category word without its Turkish case / plural / possessive ending. */
export function categoryStem(word: string): string {
  let s = word;
  for (let pass = 0; pass < 2; pass++) {
    const suf = SUFFIXES.find((x) => s.endsWith(x) && s.length - x.length >= 3);
    if (!suf) break;
    s = s.slice(0, -suf.length);
  }
  return s;
}

function categoryWords(name: string): string[] {
  return [...new Set(words(name).filter((w) => w.length >= 3 && !/\d/.test(w)).map(categoryStem))];
}

/**
 * A message that names only a category: every word is a category word or a
 * filler, the category words all belong to the same category (or, for a word
 * several categories share like "pizza", to all of them), and no product name
 * is in the text. "tek istiyorum" (single cue, no category) returns an empty
 * category list — the caller decides from the cart.
 */
export function detectCategoryRequest(raw: string, menu: CategoryMenu[]): CategoryRequest | null {
  const ws = words(raw);
  if (ws.length === 0 || ws.length > 8) return null;
  if (ws.some((w) => /\d/.test(w))) return null;

  const single = ws.some((w) => SINGLE_WORDS.has(w));
  const addition = ws.some((w) => ADDITION_WORDS.has(w));
  const content = ws.filter((w) => !FILLERS.has(w));
  if (content.length === 0) return single ? { categories: [], single, addition } : null;
  if (content.some((w) => AMBIGUOUS_STEMS.has(categoryStem(w)))) return null;

  // A product named in the text is an order, not a category question.
  const text = ` ${ws.join(' ')} `;
  for (const cat of menu) {
    for (const item of cat.items) {
      if (!item.isActive) continue;
      const name = words(item.name).join(' ');
      if (name.length >= 3 && text.includes(` ${name} `)) return null;
    }
  }

  const catWords = menu.map((c) => categoryWords(c.name));
  let picked = new Set<number>(catWords.map((_, i) => i));
  for (const w of content) {
    const stem = categoryStem(w);
    const prev = picked;
    picked = new Set(catWords.flatMap((cw, i) => (cw.includes(stem) && prev.has(i) ? [i] : [])));
    // Not a category word ("mantarlı", "Şile"), or two different categories ("gurme makarna")
    if (picked.size === 0) return null;
  }
  const categories = menu.filter((c, i) => picked.has(i) && c.items.some((it) => it.isActive)).map((c) => c.name);
  return categories.length ? { categories, single, addition } : null;
}

/**
 * Categories of the same family as `categoryName`: the ones sharing a word that
 * more than one category has ("Efsane Pizzalar" → every "… Pizzalar"). A
 * category with no shared word is its own family.
 */
export function categoryFamily(categoryName: string, menu: CategoryMenu[]): string[] {
  const own = categoryWords(categoryName);
  const all = menu.map((c) => ({ name: c.name, words: categoryWords(c.name) }));
  const shared = own.filter((w) => all.filter((c) => c.words.includes(w)).length >= 2);
  if (shared.length === 0) return [categoryName];
  return all.filter((c) => c.words.some((w) => shared.includes(w))).map((c) => c.name);
}

// ---------------------------------------------------------------- pack guard
//
// WHY (panel Chatbot Test, High Five, 28.11.2026): "bir de 2li eko pizza" once
// started a "2'li Efsane Pizza" although "2'li Eko Pizza" was a candidate (the
// same text gave the right pack the next time — the model is not consistent).
// The text contradicts that choice, so it is corrected without the model —
// narrowly: a wrong swap would put a product nobody asked for in the cart.

function packNumber(name: string): string | null {
  return /^\s*(\d+)/.exec(foldTr(name))?.[1] ?? null;
}

function contentStems(text: string): string[] {
  return words(text)
    .filter((w) => w.length >= 3 && !/\d/.test(w))
    .map(categoryStem);
}

const NEGATIONS = new Set(['istemiyorum', 'istemiyoruz', 'istemem', 'olmasin', 'olmadan', 'yok', 'haric', 'degil']);

/**
 * Words the customer asked FOR: "içeceksiz", "içecek istemiyorum", "patates
 * olmasın" are left out — those name what they do not want.
 */
function wantedStems(text: string): string[] {
  const ws = words(text);
  return ws
    .filter((w, i) => w.length >= 3 && !/\d/.test(w) && !/(siz|suz)$/.test(w) && !NEGATIONS.has(ws[i + 1] ?? ''))
    .map(categoryStem);
}

/**
 * The model picked numbered pack `chosen`, but its name says something the text
 * does not ("efsane" in "bir de 2li eko pizza") while another candidate pack
 * with the same number is named in full by the text ("2'li Eko Pizza": eko +
 * pizza). Returns that pack — the most specific one when several are, none on a
 * tie — or null to keep the model's choice. A text word may carry a suffix
 * ("içecekli" names "İçecek"); a name word never matches a shorter text word
 * ("sos" does not name "Sosisli"). The caller uses it only when the extraction
 * holds a single pack line.
 */
export function betterMultiPack<T extends { menuItemId: string; name: string }>(
  chosen: T,
  candidates: T[],
  userText: string
): T | null {
  if (!isMultiPackName(chosen.name)) return null;
  const said = wantedStems(userText);
  const named = (name: string) => {
    const ws = contentStems(name);
    return ws.length > 0 && ws.every((w) => said.some((s) => s === w || s.startsWith(w)));
  };
  if (named(chosen.name)) return null;
  const num = packNumber(chosen.name);
  const own = contentStems(chosen.name);
  // Only a different KIND (a word the chosen pack does not have: "eko" for
  // "efsane"). A plainer version of the same pack ("2'li Eko Pizza" for
  // "2'li Eko Pizza + İçecek") is not a correction — "kolalı" may well be the
  // model reading "+ İçecek" right.
  const pool = candidates.filter(
    (c) =>
      c.menuItemId !== chosen.menuItemId &&
      isMultiPackName(c.name) &&
      packNumber(c.name) === num &&
      named(c.name) &&
      contentStems(c.name).some((w) => !own.includes(w))
  );
  if (pool.length === 0) return null;
  const size = (c: T) => contentStems(c.name).length;
  const max = Math.max(...pool.map(size));
  const best = pool.filter((c) => size(c) === max);
  return best.length === 1 ? best[0] : null;
}

function price(p: number): string {
  return `${Number.isInteger(p) ? p : p.toFixed(2)} TL`;
}

const MAX_LISTED = 30;

/**
 * The products of the requested categories with prices. Single products first;
 * multi-packs follow briefly (at most 3, plain ones before "+ İçecek" ones)
 * unless the customer asked for single products.
 */
export function renderCategoryListing(
  menu: CategoryMenu[],
  categories: string[],
  single: boolean
): { text: string; itemIds: string[] } | null {
  const cats = categories
    .map((name) => menu.find((c) => c.name === name))
    .filter((c): c is CategoryMenu => !!c);
  const ids: string[] = [];
  const blocks: string[] = [];
  let listed = 0;

  for (const cat of cats) {
    const active = cat.items.filter((i) => i.isActive);
    const singles = active.filter((i) => !isMultiPackName(i.name));
    const packs = active
      .filter((i) => isMultiPackName(i.name))
      .sort((a, b) => Number(a.name.includes('+')) - Number(b.name.includes('+')) || a.name.length - b.name.length);
    const shown = singles.slice(0, Math.max(0, MAX_LISTED - listed));
    listed += shown.length;
    ids.push(...shown.map((i) => i.id));

    const packLine =
      !single && packs.length > 0
        ? `Menüler: ${packs
            .slice(0, 3)
            .map((p) => `${p.name} ${price(p.price)}`)
            .join(', ')}${packs.length > 3 ? ` ve ${packs.length - 3} menü daha` : ''}`
        : '';
    if (!single) ids.push(...packs.slice(0, 3).map((p) => p.id));

    if (shown.length === 0 && !packLine) continue;
    if (cats.length === 1) {
      const lines = shown.map((i) => `• ${i.name} — ${price(i.price)}`);
      if (packLine) lines.push(packLine);
      blocks.push(`*${cat.name}*\n${lines.join('\n')}`);
    } else {
      const list = shown.map((i) => `${i.name} ${price(i.price)}`).join(', ');
      blocks.push(`*${cat.name}:* ${list || packLine}${list && packLine ? `\n${packLine}` : ''}`);
    }
  }

  if (blocks.length === 0) return null;
  return { text: `${blocks.join('\n\n')}\n\nHangisini istersiniz?`, itemIds: ids };
}
