import { foldTr } from './flow-text-signals';

/**
 * One shared English → Turkish food vocabulary (30.11, holdout2 EN: «curry»
 * alone failed 6 conversations; «the pineapple one», «anatolian», «7up»,
 * «neapolitan», «mushroom margherita» likewise). Before this, three files
 * each kept their own small list (turkish-nlp SLANG_MAP, option-swap ALIASES,
 * cart-grounding LOCAL_ALIASES) and each path knew different words.
 *
 * Generic culinary words only — never a restaurant's or a scenario's own
 * names. A tenant's menu gets its English forms by these words: «Köri» is
 * found by «curry», «Dört Peynirli» by «four cheese», «Kremalı Mantarlı» by
 * «creamy mushroom», «Akdeniz» by «mediterranean», and a description word
 * («ananas» in HİFAİİ's description) by «pineapple».
 *
 * Values are folded Turkish words (foldTr: no Turkish letters, lower case).
 */
/**
 * Names: dish / sauce / drink / kind words that NAME a menu entry. Read in
 * every step.
 */
export const EN_NAME_WORDS: Readonly<Record<string, readonly string[]>> = {
  curry: ['kori'],
  curried: ['kori'],
  neapolitan: ['napolitan'],
  napoletana: ['napolitan'],
  napolitana: ['napolitan'],
  arrabbiata: ['arabiatta'],
  arrabiata: ['arabiatta'],
  arrabiatta: ['arabiatta'],
  arabiata: ['arabiatta'],
  italian: ['italiano'],
  mediterranean: ['akdeniz'],
  anatolian: ['anadolu'],
  anatolia: ['anadolu'],
  hawaiian: ['hifaii'],
  special: ['ozel'],
  gourmet: ['gurme'],
  legendary: ['efsane'],
  legend: ['efsane'],
  eco: ['eko'],
  economy: ['eko'],
  water: ['su'],
  buttermilk: ['ayran'],
  lemon: ['limon'],
  peach: ['seftali'],
  half: ['yarim'],
  whole: ['tam'],
  full: ['tam'],
  big: ['buyuk'],
  large: ['buyuk'],
  sandwich: ['sandvic'],
  sandwiches: ['sandvic'],
  dessert: ['tatli'],
  desserts: ['tatli'],
  drink: ['icecek'],
  drinks: ['icecek'],
};

/**
 * Descriptions: taste and ingredient words. They name an option only when
 * nothing else in the message does and nothing negates them («the spicy one»
 * = Acılı, but «margherita, not too spicy» is Margherita alone; review 30.11).
 */
export const EN_DESC_WORDS: Readonly<Record<string, readonly string[]>> = {
  spicy: ['acili'],
  hot: ['acili'],
  mixed: ['karisik'],
  mix: ['karisik'],
  creamy: ['kremali'],
  cheesy: ['peynirli'],
  cheese: ['peynirli'],
  cheeses: ['peynirli'],
  smoked: ['fume'],
  mushroom: ['mantarli'],
  mushrooms: ['mantarli'],
  pineapple: ['ananas'],
  pineapples: ['ananas'],
  sausage: ['sosis', 'sucuk'],
  sausages: ['sosis', 'sucuk'],
  salami: ['salam'],
  ham: ['jambon'],
  corn: ['misir'],
  sweetcorn: ['misir'],
  pepper: ['biber'],
  peppers: ['biber'],
  jalapeno: ['jalapeno'],
  jalapenos: ['jalapeno'],
  tomato: ['domates'],
  tomatoes: ['domates'],
  cherry: ['ceri'],
  basil: ['feslegen'],
  olive: ['zeytin'],
  olives: ['zeytin'],
  onion: ['sogan'],
  onions: ['sogan'],
  garlic: ['sarimsak'],
  meatball: ['kofte'],
  meatballs: ['kofte'],
  chicken: ['tavuk'],
  beef: ['dana'],
  meat: ['et'],
  tuna: ['ton'],
  potato: ['patates'],
  potatoes: ['patates'],
  fries: ['patates'],
  yoghurt: ['yogurt'],
  honey: ['bal'],
  walnut: ['ceviz'],
  walnuts: ['ceviz'],
  pistachio: ['fistik'],
  hazelnut: ['findik'],
  chocolate: ['choco'],
};

/** Both maps, for the product search (turkish-nlp slang expansion keeps the original text too). */
export const EN_FOOD_WORDS: Readonly<Record<string, readonly string[]>> = { ...EN_NAME_WORDS, ...EN_DESC_WORDS };

/** A negation or a softener anywhere: taste / ingredient words then stay English (never a pick). */
export const NEGATION_CUE =
  /\b(not|no|non|nothing|without|less|mild|too|very|never|dont|don t|hold the|minus|degil|olmayan|olmasin|istemiyorum|yok|haric)\b|\w(siz|suz)\b/;

/** Multi-word English forms, applied before the word map (order matters). */
const EN_FOOD_PHRASES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:4|four) ?cheeses?\b/g, 'dort peynirli'],
  [/\b7 ?-? ?up\b/g, 'seven up'],
  [/\bseven-up\b/g, 'seven up'],
  [/\bice[ds]? ?-? ?teas?\b/g, 'icetea'],
  [/\bcherry tomato(?:es)?\b/g, 'ceri domates'],
];

/**
 * The text folded, with English food words replaced by their (first) Turkish
 * form. `level` 'names' reads only naming words and phrases; 'all' also the
 * taste / ingredient words. Other words are kept, so a Turkish text comes back
 * only folded.
 */
export function translateFoodWords(text: string, level: 'names' | 'all' = 'all'): string {
  let f = foldTr(text || '');
  for (const [re, to] of EN_FOOD_PHRASES) f = f.replace(re, to);
  const map = level === 'all' ? EN_FOOD_WORDS : EN_NAME_WORDS;
  return f.replace(/[a-z]+/g, (w) => map[w]?.[0] ?? w);
}

// ---------------------------------------------------------------- described pick

export interface DescribedOption {
  name: string;
  description?: string | null;
}

/** Words that carry no description ("the one with", "olan", "pizza"). */
const DESCRIPTOR_STOP = new Set([
  'the', 'one', 'ones', 'with', 'and', 'a', 'an', 'that', 'has', 'have', 'got', 'which', 'is', 'it', 'please', 'pls',
  'i', 'want', 'll', 'take', 'give', 'me', 'like', 'id', 'would', 'some', 'on', 'top', 'of', 'in', 'kind', 'thing',
  'olan', 'olani', 'olanindan', 'olandan', 'olanı', 'icinde', 'uzerinde', 'li', 'lu', 'bir', 'tane', 've', 'ile',
  'pizza', 'pizzasi', 'makarna', 'sandvic', 'menu', 'lutfen', 'istiyorum', 'olsun', 'alayim', 'the', 'ok', 'okay',
  'yes', 'evet', 'tamam', 'then', 'also', 'too', 'second', 'first', 'third', 'fourth', 'other', 'another',
]);

/**
 * "the X one", "the one with X", "X olan", "Xlı olanı": the text describes
 * rather than names. A bare "X one" only as the whole message ("pineapple
 * one"); "i want one water" is not a description (review 30.11).
 */
export function hasDescriptorCue(text: string): boolean {
  const f = ` ${foldTr(text || '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
  return (
    / (the|that) [a-z ]+ ones? /.test(f) ||
    /^ [a-z]{3,} ones? $/.test(f) ||
    / one with /.test(f) ||
    / with (the )?[a-z]+/.test(f) ||
    / olan\w* /.test(f)
  );
}

function stem(w: string): string {
  // "ananasli", "ananasin", "kofteli", "yogurtlu" → the dictionary word
  return w.replace(/(li|lu|lar|ler|nin|nun|in|un|yla|yle|si|su|i|u)$/u, '');
}

/**
 * A describing word is in the haystack: the same word, or the same stem of at
 * least 4 letters with at most 3 more letters on the haystack word. Never a
 * short prefix ("bal" is not "balık", "zeytin" is not "zeytinyağı").
 */
function wordIn(word: string, hay: string[]): boolean {
  const s = stem(word);
  return hay.some((h) => {
    if (h === word) return true;
    if (s.length < 4) return false;
    const hs = stem(h);
    return hs === s || h === s || (h.startsWith(s) && h.length - s.length <= 3);
  });
}

/**
 * The ONE option whose name or description holds every describing word of
 * the text ("the pineapple one" → HİFAİİ, whose description says "ananas";
 * "köfteli yoğurtlu olan" → Anadolu). Null when no word describes, when no
 * option holds them all, when two or more do, or when the text negates
 * ("mantarsız olan", "the one without mushrooms") — the caller then asks,
 * never guesses. Words under 3 letters ("su", "et") do not describe.
 */
export function pickDescribedOption(text: string, options: DescribedOption[]): string | null {
  if (!hasDescriptorCue(text)) return null;
  if (NEGATION_CUE.test(foldTr(text || ''))) return null;
  const words = translateFoodWords(text)
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !DESCRIPTOR_STOP.has(w) && !/^\d+$/.test(w));
  if (words.length === 0) return null;
  const hits = options.filter((o) => {
    // the option's own words in both languages (an English-named option, review 30.11)
    const hay = translateFoodWords(`${o.name} ${o.description || ''}`)
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    const raw = foldTr(`${o.name} ${o.description || ''}`).replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
    return words.every((w) => wordIn(w, hay) || wordIn(w, raw));
  });
  return hits.length === 1 ? hits[0].name : null;
}
