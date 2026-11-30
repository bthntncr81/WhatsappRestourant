/**
 * Changing the pack while its choices are being asked ("3lü olsun biz 3
 * kişiyiz", "make it the 3 pizza deal", "with drinks", "hem içecek hem tatlı
 * olsun", "tam sandviçe çevirin", "no wait, 3'lü Efsane Pizza + Tatlı").
 *
 * 28.11.2026 copy-env runs: 17 scenarios — the option step had no handler for
 * it, the message fell to the free-text answer, which said "sure, you can
 * switch" while the old pack's step went on.
 *
 * Pack names follow "<N>'li <Base>[ + İçecek][ + Tatlı]". The request is read
 * as changes to the current pack (size, base, drink, dessert); the result is
 * the menu pack with exactly that name, or null.
 */

export interface PackShape {
  n: number;
  base: string; // folded, e.g. "efsane pizza", "yarim sandvic"
  drink: boolean;
  dessert: boolean;
}

export function fold(s: string): string {
  return s
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’`']/g, '')
    .replace(/[^a-z0-9+ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "3'lü Efsane Pizza + İçecek + Tatlı" → { n: 3, base: 'efsane pizza', drink: true, dessert: true } */
export function parsePackName(name: string): PackShape | null {
  const f = fold(name);
  const m = /^(\d+)\s*(?:li|lu)\s+(.+)$/.exec(f);
  if (!m) return null;
  const parts = m[2].split('+').map((p) => p.trim()).filter(Boolean);
  const base = parts[0];
  if (!base) return null;
  const rest = parts.slice(1);
  if (rest.some((p) => p !== 'icecek' && p !== 'tatli')) return null;
  return { n: Number(m[1]), base, drink: rest.includes('icecek'), dessert: rest.includes('tatli') };
}

const NUM_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, iki: 2, uc: 3, dort: 4, bes: 5, ikili: 2, uclu: 3, dortlu: 4, besli: 5 };

const BASES: Array<[RegExp, string]> = [
  [/\b(efsane|legendary|legend)\b/, 'efsane pizza'],
  [/\b(gurme|gourmet)\b/, 'gurme pizza'],
  [/\b(eko|eco|economy)\b/, 'eko pizza'],
  // (no bare 'pasta': in Turkish it is a cake — "yanına bir dilim pasta olsun")
  [/\b(makarna\w*|pastas)\b/, 'makarna'],
];

const CHANGE_RE =
  /\b(olsun|yap|yapin|yapalim|yapar|cevir|cevirin|degistir|degistirin|degistirelim|gecelim|gecin|change|switch|make|instead|upgrade|actually|aslinda|go with|lets do|let s do|rather|want|istiyorum|isterim|wait|yok|hayir|no)\b/;

/**
 * The shape the customer asks for, as changes to `current`; null when the
 * text asks for no change of the pack.
 */
export function requestedShape(raw: string, current: PackShape): PackShape | null {
  const t = ` ${fold(raw)} `;
  const next: PackShape = { ...current };
  let changed = false;

  // Size: "3lü", "3 lü", "4'lü", "üçlü", "3 pizza(s) / package / deal / kişi(yiz)", "three pizzas"
  const sizes: number[] = [];
  for (const m of t.matchAll(/ (\d)\s*(?:li|lu|lik|luk)\b/g)) sizes.push(Number(m[1]));
  for (const m of t.matchAll(/ (ikili|uclu|dortlu|besli)\b/g)) sizes.push(NUM_WORDS[m[1]]);
  if (sizes.length === 0) {
    for (const m of t.matchAll(/ (\d|two|three|four|five|iki|uc|dort|bes) (?:pizza\w*|package|deal|pack|set|menu|makarna\w*|pasta\w*|sandwich\w*|sandvic\w*|kisi\w*|people|of us)\b/g)) {
      sizes.push(/^\d$/.test(m[1]) ? Number(m[1]) : NUM_WORDS[m[1]]);
    }
  }
  // "oh wait thats too much, 2 is enough", "2 si yeter", "just 2", "make it 3"
  // (holdout2 30.11 HEN-121: the 4'lü steps went on). A bare count, only with
  // an enough / just / make-it word, so "2 ayran" never resizes the pack.
  let bareCount = false;
  if (sizes.length === 0) {
    // whole message only, fillers around it («kola 2 si yeter» is a drink count — second review 30.11)
    for (const m of t.matchAll(/^ (?:(?:oh|wait|ok|okay|tamam|no|hayir|actually|aslinda|thats|that s|its|too|much|cok|fazla|oldu|ya|bence|hmm) )*(\d|two|three|four|five|iki|uc|dort|bes)(?: si| tane| tanesi)? (?:is enough|are enough|will do|is fine|yeter|yeterli|yeterli olur|kafi)(?: then| please| pls| lutfen)? $/g)) {
      bareCount = true;
      sizes.push(/^\d$/.test(m[1]) ? Number(m[1]) : NUM_WORDS[m[1]]);
    }
    for (const m of t.matchAll(/^ (?:ok |okay |tamam )?(?:just|only|make it|sadece) (\d|two|three|four|five)(?: then| please| pls)? $/g)) {
      bareCount = true;
      sizes.push(/^\d$/.test(m[1]) ? Number(m[1]) : NUM_WORDS[m[1]]);
    }
  }
  // "4 çok olacak 3lü olsun": the last size named is the wish
  const size = sizes.length ? sizes[sizes.length - 1] : null;
  if (size && size >= 2 && size <= 6 && size !== current.n) {
    next.n = size;
    changed = true;
  }

  // Base
  for (const [re, base] of BASES) {
    if (re.test(t) && !current.base.startsWith(base) && !(base === 'makarna' && current.base === 'makarna')) {
      // only between pizza kinds / pasta; sandwiches below
      if (current.base.endsWith('pizza') || current.base === 'makarna') {
        next.base = base;
        changed = true;
      }
    }
  }
  if (/sandvic|sandwich/.test(current.base) || /\b(sandvic\w*|sandwich\w*)\b/.test(t)) {
    if (/\b(tam|full|whole|buyuk)\b/.test(t) && current.base === 'yarim sandvic') {
      next.base = 'tam sandvic';
      changed = true;
    } else if (/\b(yarim|half)\b/.test(t) && current.base === 'tam sandvic') {
      next.base = 'yarim sandvic';
      changed = true;
    }
  }

  // Drink / dessert
  // Pack words only: "içecek olarak ayran olsun" / "içecek pepsi olsun" is a
  // drink pick, not a "+ İçecek" pack (review 28.11).
  const noDrink = /\b(iceceksiz|no drinks?|without drinks?|icecek istemiyorum|icecek olmasin|icecegi cikar)\b/.test(t);
  const drink =
    !noDrink &&
    (/\b(icecekli|with drinks?|plus drinks?|and drinks?|drinks too|icecek de|hem icecek|icecek ekle\w*|icecekli menu)\b/.test(t) || / \+ ?icecek/.test(t));
  const noDessert = /\b(tatlisiz|no desserts?|without desserts?|tatli istemiyorum|tatli olmasin)\b/.test(t);
  const dessert =
    !noDessert &&
    (/\b(tatlili|with desserts?|and desserts?|and (the )?sweet( one)?|with (a )?sweet|tatli de|hem tatli|tatli ekle\w*)\b/.test(t) || / \+ ?tatli/.test(t));
  // "pizzalardan biri eko pizza olsun" is one pick, not the whole pack
  if (/\b(biri|birini|birisi|one of|tanesi)\b/.test(t)) return null;
  if (noDrink && current.drink) { next.drink = false; changed = true; }
  if (drink && !current.drink) { next.drink = true; changed = true; }
  if (noDessert && current.dessert) { next.dessert = false; changed = true; }
  if (dessert && !current.dessert) { next.dessert = true; changed = true; }

  if (!changed) return null;
  // A change needs a change word or a full pack name ("2'li Eko Pizza + Tatlı")
  const named = / \d\s*(?:li|lu) /.test(t) && BASES.some(([re]) => re.test(t));
  // the enough / just words count only for that bare size (review 30.11: «sadece
  // eko», «just gurme» must not switch the pack)
  const sizeOnly = bareCount && next.n !== current.n && next.base === current.base && next.drink === current.drink && next.dessert === current.dessert;
  if (!CHANGE_RE.test(t) && !named && !sizeOnly) return null;
  return next;
}

export function shapeName(s: PackShape): string {
  return `${s.n} ${s.base}${s.drink ? ' + icecek' : ''}${s.dessert ? ' + tatli' : ''}`;
}

/** The menu pack the customer asks for instead of `currentName`, or null. */
export function findPackSwitch<T extends { name: string }>(raw: string, currentName: string, packs: T[]): T | null {
  const cur = parsePackName(currentName);
  if (!cur) return null;
  const want = requestedShape(raw, cur);
  if (!want) return null;
  const key = shapeName(want);
  return packs.find((p) => {
    const s = parsePackName(p.name);
    return !!s && shapeName(s) === key && p.name !== currentName;
  }) ?? null;
}
