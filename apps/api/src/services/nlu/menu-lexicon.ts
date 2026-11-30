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
export const EN_FOOD_WORDS: Readonly<Record<string, readonly string[]>> = {
  // dish / sauce names that are the same dish in both languages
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
  // taste / style
  spicy: ['acili'],
  hot: ['acili'],
  mixed: ['karisik'],
  mix: ['karisik'],
  creamy: ['kremali'],
  cheesy: ['peynirli'],
  cheese: ['peynirli'],
  cheeses: ['peynirli'],
  smoked: ['fume'],
  special: ['ozel'],
  gourmet: ['gurme'],
  legendary: ['efsane'],
  legend: ['efsane'],
  eco: ['eko'],
  economy: ['eko'],
  // ingredients (description words)
  mushroom: ['mantarli'],
  mushrooms: ['mantarli'],
  pineapple: ['ananas'],
  pineapples: ['ananas'],
  sausage: ['sosis', 'sucuk'],
  sausages: ['sosis', 'sucuk'],
  salami: ['salam'],
  pepperoni: ['pepperoni'],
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
  yogurt: ['yogurt'],
  yoghurt: ['yogurt'],
  honey: ['bal'],
  walnut: ['ceviz'],
  walnuts: ['ceviz'],
  pistachio: ['fistik'],
  hazelnut: ['findik'],
  chocolate: ['choco'],
  // drinks
  water: ['su'],
  buttermilk: ['ayran'],
  lemon: ['limon'],
  peach: ['seftali'],
  // sizes / kinds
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
  four: ['dort'],
};

/** Multi-word English forms, applied before the word map (order matters). */
const EN_FOOD_PHRASES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:4|four) ?cheeses?\b/g, 'dort peynirli'],
  [/\b7 ?-? ?up\b/g, 'seven up'],
  [/\bseven-up\b/g, 'seven up'],
  [/\bice[ds]? ?-? ?teas?\b/g, 'icetea'],
  [/\bcherry tomato(?:es)?\b/g, 'ceri domates'],
];

/**
 * The text with English food words replaced by their (first) Turkish form,
 * folded. Words that are not English food words are kept as they are, so a
 * Turkish text comes back only folded.
 */
export function translateFoodWords(text: string): string {
  let f = foldTr(text || '');
  for (const [re, to] of EN_FOOD_PHRASES) f = f.replace(re, to);
  return f.replace(/[a-z]+/g, (w) => EN_FOOD_WORDS[w]?.[0] ?? w);
}

/** True when the text holds at least one English food word or phrase. */
export function hasEnglishFoodWord(text: string): boolean {
  const f = foldTr(text || '');
  if (EN_FOOD_PHRASES.some(([re]) => new RegExp(re.source).test(f))) return true;
  return (f.match(/[a-z]+/g) || []).some((w) => EN_FOOD_WORDS[w] !== undefined && EN_FOOD_WORDS[w][0] !== w);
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

/** "the X one", "the one with X", "X olan", "Xlı olanı": the text describes rather than names. */
export function hasDescriptorCue(text: string): boolean {
  const f = ` ${foldTr(text || '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ')} `;
  return / the [a-z ]+ ones? /.test(f) || / [a-z]{3,} ones? /.test(f) || / one with /.test(f) || / with (the )?[a-z]+/.test(f) || / olan\w* /.test(f) || / (li|lu|lı) olan/.test(f);
}

function stem(w: string): string {
  // "ananasli", "ananasin", "kofteli", "yogurtlu" → the dictionary word is a prefix
  return w.replace(/(siz|suz|li|lu|lar|ler|in|un|nin|nun|yla|yle|si|su|i|u)$/u, '');
}

function wordIn(word: string, hay: string[]): boolean {
  const s = stem(word);
  if (s.length < 3) return hay.includes(word);
  return hay.some((h) => h === word || h.startsWith(s) || stem(h) === s);
}

/**
 * The ONE option whose name or description holds every describing word of
 * the text ("the pineapple one" → HİFAİİ, whose description says "ananas";
 * "köfteli yoğurtlu olan" → Anadolu). Null when no word describes, when no
 * option holds them all, or when two or more do — the caller then asks,
 * never guesses.
 */
export function pickDescribedOption(text: string, options: DescribedOption[]): string | null {
  if (!hasDescriptorCue(text)) return null;
  const words = translateFoodWords(text)
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !DESCRIPTOR_STOP.has(w) && !/^\d+$/.test(w));
  if (words.length === 0) return null;
  const hits = options.filter((o) => {
    const hay = foldTr(`${o.name} ${o.description || ''}`)
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    return words.every((w) => wordIn(w, hay));
  });
  return hits.length === 1 ? hits[0].name : null;
}
