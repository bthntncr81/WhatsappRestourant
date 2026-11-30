import { EN_NAME_WORDS } from './menu-lexicon';
/**
 * Changing a choice inside an already configured pack line after the summary
 * ("swap the cazip for a margherita", "meat five yerine hifaii olsun", "the
 * third drink make it ayran", "ikinci menüde su yerine ayran olsun").
 *
 * 28.11.2026 copy-env runs: 55 scenarios failed because the change went to the
 * LLM extraction, the model returned the pack as `keep`, and `keep` never
 * applies option selections — the summary stayed the same while the reply said
 * "noted". This is a deterministic reader; the flow applies what it returns.
 *
 * Returns null unless the message clearly asks for a change: a change word and
 * either the old and the new option of the same group, or a position
 * ("third", "ikinci", "last") and the new option.
 */

export interface SwapLine {
  options: Array<{ groupName: string; optionName: string; priceDelta?: number }>;
  groups: Array<{ name: string; options: Array<{ name: string; priceDelta: number }> }>;
}

export interface OptionSwap {
  lineIdx: number;
  /** Index into lines[lineIdx].options */
  optionIdx: number;
  groupName: string;
  from: string;
  to: { name: string; priceDelta: number };
}

function fold(s: string): string {
  return s
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/->|→|=>/g, ' -> ')
    .replace(/[^a-z0-9>\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** English / short names a customer uses for an option. */
const ALIASES: Array<[RegExp, string]> = [
  [/\bfour cheese\b/g, 'dort peynirli'],
  [/\b4 peynirli\b/g, 'dort peynirli'],
  [/\bspicy\b/g, 'acili'],
  [/\bmixed\b/g, 'karisik'],
  [/\bbig ayran\b/g, 'buyuk ayran'],
  [/\blarge ayran\b/g, 'buyuk ayran'],
  [/\bwater\b/g, 'su'],
  [/\b7 ?up\b/g, 'seven up'],
  [/\bice ?tea\b/g, 'icetea'],
  [/\bpeach( ice ?tea| one)?\b/g, 'icetea seftali'],
  [/\blemon( ice ?tea| one)?\b/g, 'icetea limon'],
];

/** Group / kind words the swap reader needs in English («the drinks», «the sandwiches»). */
const SWAP_KEEP_WORDS = new Set(['drink', 'drinks', 'sandwich', 'sandwiches', 'dessert', 'desserts', 'half', 'whole', 'full', 'big', 'large']);

const CHANGE_RE =
  /\b(instead|swap|switch|change|replace|make|makes|be|into|rather|turn|yerine|degil|olmasin|yap|yapin|yapalim|yapar|yapsaniz|yaz|yazin|olsun|olur|degistir|degistirin|degistirelim|cevir|cevirin|degissin)\b|->/;

const ORDINALS: Array<[RegExp, number]> = [
  [/^(first|1st|birinci|birincide|birinciyi|birincisi|ilk|ilki|ilkini|ilkinde)$/, 1],
  [/^(second|2nd|ikinci|ikincide|ikinciyi|ikincisi|ikincisini|ikincisinde)$/, 2],
  [/^(third|3rd|ucuncu|ucuncude|ucuncuyu|ucuncusu|ucuncusunu)$/, 3],
  [/^(fourth|4th|dorduncu|dorduncude|dorduncuyu|dorduncusu)$/, 4],
  [/^(fifth|5th|besinci|besincide|besinciyi)$/, 5],
  [/^(last|son|sonuncu|sonuncuyu|sonuncusu|sondaki)$/, -1],
];
const LINE_WORDS = /^(set|deal|menu|menude|menudeki|menuyu|paket|pakette|package|unit|box|kutu|takim|takimda)$/;
const ALL_RE = /\b(both|all|each|every|ikisini|ikisi|hepsini|hepsi|tumunu|ikisinide)\b/;
/** "all of them" across several packs; "both / ikisi" is the slots of one pack */
const EVERY_RE = /\b(all|each|every|hepsini|hepsi|tumunu)\b/;
const ONE_RE = /\b(one of|birini|birisini|biri|tanesini|tanesi)\b/;
/** An addition, not a change ("daha iyi" = better, not "one more") */
const ADD_WORD_RE = /\b(ekle|ekleyin|add|plus|extra|ekstra|daha|also)\b/;
const BETTER_RE = /\bdaha (iyi|guzel|mantikli|uygun|hafif)\b/g;

/**
 * "içecekleri", "pizzaları", "the drinks": the plural of a group word of the
 * configured lines — every slot of that group, like "hepsi".
 */
function pluralGroupWord(words: string[], groupNames: string[]): boolean {
  const stems = new Set(groupNames.flatMap((g) => fold(g).split(' ')).filter((w) => w.length >= 4));
  if (words.some((w) => /^(drinks|pizzas|pastas|sandwiches|selections|choices)$/.test(w))) return true;
  return words.some((w) => {
    const m = /^([a-z]{4,}?)(ler|lar)(i|in|e|a|de|da|ini)?$/.exec(w);
    return !!m && stems.has(m[1]);
  });
}

function ordinalOf(w: string): number | null {
  for (const [re, n] of ORDINALS) if (re.test(w)) return n;
  return null;
}

interface Mention {
  name: string;
  start: number;
  end: number;
}

/** Word spans of `name` in the text words (a Turkish suffix on the last letters is fine). */
function findMentions(words: string[], name: string): Mention[] {
  const nw = fold(name).split(' ').filter(Boolean);
  const out: Mention[] = [];
  if (nw.length === 0) return out;
  const same = (t: string, w: string) => t === w || (w.length >= 4 && t.startsWith(w) && t.length - w.length <= 4);
  for (let i = 0; i + nw.length <= words.length; i++) {
    if (nw.every((w, k) => same(words[i + k], w))) out.push({ name, start: i, end: i + nw.length });
  }
  return out;
}

/** Options mentioned in the text; a mention inside a longer one ("su" in "damla su") is dropped. */
function mentioned(words: string[], names: string[]): Mention[] {
  const all = names.flatMap((n) => findMentions(words, n));
  return all
    .filter((m) => !all.some((o) => o !== m && o.start <= m.start && o.end >= m.end && o.end - o.start > m.end - m.start))
    .sort((a, b) => a.start - b.start);
}

/**
 * A prefix of an option name ("salamanca" for "Salamanca Yarım", "fume
 * cheddar" for "Füme Cheddar Tam") when it points to one option — or, with a
 * tie, the one sharing the old option's last word (Tam / Yarım).
 */
function partialMentions(words: string[], names: string[], hint: string | null, selected: Set<string>): Mention[] {
  const out: Mention[] = [];
  const byPrefix = new Map<string, string[]>();
  for (const n of names) {
    const nw = fold(n).split(' ');
    if (nw.length < 2) continue;
    for (let k = nw.length - 1; k >= 1; k--) {
      const p = nw.slice(0, k).join(' ');
      if (p.length < 4) continue;
      byPrefix.set(p, [...(byPrefix.get(p) ?? []), n]);
    }
  }
  for (const [p, ns] of byPrefix) {
    const uniq = [...new Set(ns)];
    let pick: string | null = uniq.length === 1 ? uniq[0] : null;
    // A tie with exactly one of them in the pack: that one ("the salamanca" = Salamanca Tam)
    if (!pick && uniq.filter((n) => selected.has(n)).length === 1) pick = uniq.find((n) => selected.has(n))!;
    if (!pick && hint) {
      const tail = fold(hint).split(' ').pop();
      const same = uniq.filter((n) => fold(n).split(' ').pop() === tail);
      if (same.length === 1) pick = same[0];
    }
    if (!pick) continue;
    for (const m of findMentions(words, p)) out.push({ ...m, name: pick });
  }
  return out;
}

/**
 * `hint`: the slot the customer chose or changed last (the flow knows it).
 * "su olsun kesin karar" / "hayır köri olsun" name only the new option; with
 * several slots in that group the hint is the one they mean. Optional.
 */
export function parseConfiguredOptionSwap(
  raw: string,
  lines: SwapLine[],
  hint?: { lineIdx: number; optionIdx: number } | null,
): OptionSwap[] | null {
  if (!raw || lines.length === 0) return null;
  let text = fold(raw);
  for (const [re, to] of ALIASES) text = text.replace(re, to);
  // The shared English naming words («swap the curry for pesto» → köri), except
  // a word the menu's own option names use («Meat Five» keeps «meat») and the
  // group words «make the drinks ayran» reads as all slots (review 30.11).
  const nameWords = new Set(lines.flatMap((l) => l.groups.flatMap((g) => g.options.flatMap((o) => fold(o.name).split(' ')))));
  text = text.replace(/[a-z]+/g, (w) =>
    nameWords.has(w) || SWAP_KEEP_WORDS.has(w) ? w : EN_NAME_WORDS[w]?.[0] ?? w,
  );
  // "ikisi de ayran", "both ayran": no change verb, but nothing else it can mean
  // at the summary (not a question).
  const isQuestion = /\?/.test(raw) || /\b(mi|mu|misiniz|musunuz)\b/.test(text);
  if (!CHANGE_RE.test(text) && !(ALL_RE.test(text) && !isQuestion)) return null;
  const words = text.split(' ').filter(Boolean);

  // Only groups of configured lines take part.
  const configured = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.options.length > 0);
  if (configured.length === 0) return null;
  const allOptionNames = [...new Set(configured.flatMap(({ l }) => l.groups.flatMap((g) => g.options.map((o) => o.name))))];

  const selected = new Set(configured.flatMap(({ l }) => l.options.map((o) => o.optionName)));
  let ms = mentioned(words, allOptionNames);
  // Partial names only for the side the full names did not give; a partial
  // that names a selected option is the hint for an ambiguous new one
  // ("Fume Cheddar -> Italiano": İtaliano Tam, like Füme Cheddar Tam).
  if (ms.length < 2) {
    const free = (p: Mention, set: Mention[]) => !set.some((m) => !(p.end <= m.start || p.start >= m.end));
    let hint = ms.find((m) => selected.has(m.name))?.name ?? null;
    if (!hint) hint = partialMentions(words, allOptionNames, null, selected).find((m) => selected.has(m.name) && free(m, ms))?.name ?? null;
    const extra: Mention[] = [];
    for (const p of partialMentions(words, allOptionNames, hint, selected)) {
      if (free(p, ms) && free(p, extra)) extra.push(p);
    }
    ms = [...ms, ...extra].sort((a, b) => a.start - b.start);
  }
  // The same option named twice ("acılı fazla acı olur acılıyı karışık yapın",
  // "swap the acili to karisik, acili is too hot") is one mention: the first.
  const seenNames = new Set<string>();
  ms = ms.filter((m) => (seenNames.has(m.name) ? false : (seenNames.add(m.name), true)));
  if (ms.length === 0 || ms.length > 2) return null;

  const groupOf = (line: SwapLine, name: string) => line.groups.find((g) => g.options.some((o) => o.name === name));
  const option = (line: SwapLine, name: string) => groupOf(line, name)?.options.find((o) => o.name === name) ?? null;

  let oldName: string | null = null;
  let newName: string;
  if (ms.length === 2) {
    const [a, b] = ms;
    // "Y instead of X" / "Y, X değil" name the new one first
    const between = words.slice(a.end, b.start).join(' ');
    const newFirst = /\binstead of\b|\brather than\b/.test(between) || /^degil\b/.test(words.slice(b.end).join(' '));
    [oldName, newName] = newFirst ? [b.name, a.name] : [a.name, b.name];
    if (!selected.has(oldName) && selected.has(newName) && !newFirst) [oldName, newName] = [newName, oldName];
    if (!selected.has(oldName)) return null;
  } else {
    newName = ms[0].name;
  }
  const newStart = ms.find((m) => m.name === newName && m.name !== oldName)?.start ?? -1;

  // Ordinals: one right before a line word selects the line ("second set",
  // "ikinci menüde", "unit 2"); any other is a position in the group. "a
  // second italiano" (an article + ordinal right before the new option) means
  // "another"; "bu sefer ikincisi su olsun" is the second slot (TR-383).
  let lineOrd: number | null = null;
  let posOrd: number | null = null;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const n = ordinalOf(w);
    if (LINE_WORDS.test(w) && /^\d$/.test(words[i + 1] ?? '')) lineOrd = Number(words[i + 1]);
    else if (/^(pizza|drink|selection|secim|icecek)$/.test(w) && /^\d$/.test(words[i + 1] ?? '')) posOrd = Number(words[i + 1]);
    const another = i + 1 === newStart && /^(a|an|another|bir)$/.test(words[i - 1] ?? '');
    if (n == null || another) continue;
    if (LINE_WORDS.test(words[i + 1] ?? '')) lineOrd = n;
    else posOrd = posOrd ?? n;
  }
  const groupNames = configured.flatMap(({ l }) => l.groups.map((g) => g.name));
  // "hepsini", "ikisi de", "içecekleri": every slot of the new option's group
  const allSlots = !oldName && posOrd == null && lineOrd == null && (ALL_RE.test(text) || pluralGroupWord(words, groupNames));
  // Only the new option and the slot the customer touched last ("su olsun kesin karar")
  let hinted = false;
  if (!oldName && posOrd == null && lineOrd == null && !allSlots && hint) {
    const hl = lines[hint.lineIdx];
    const ho = hl?.options[hint.optionIdx];
    if (hl && ho && groupOf(hl, newName)?.name === ho.groupName) hinted = true;
  }
  if (!oldName) {
    if (posOrd == null && lineOrd == null && !allSlots && !hinted) return null; // "make it hifaii" with nothing to point at
    if (ADD_WORD_RE.test(text.replace(BETTER_RE, ' '))) return null; // an addition, not a change
  }
  if (hinted) {
    const hl = lines[hint!.lineIdx];
    const ho = hl.options[hint!.optionIdx];
    const to = option(hl, newName)!;
    if (ho.optionName === to.name) return null;
    return [{ lineIdx: hint!.lineIdx, optionIdx: hint!.optionIdx, groupName: ho.groupName, from: ho.optionName, to: { name: to.name, priceDelta: to.priceDelta } }];
  }

  // Candidate lines: the old option's line(s), else lines whose groups hold the new option.
  let cands = configured.filter(({ l }) =>
    oldName ? l.options.some((o) => o.optionName === oldName) : !!groupOf(l, newName),
  );
  if (cands.length === 0) return null;
  // "both / içecekleri" over several packs: which pack is unclear ("hepsini" = all of them)
  if (allSlots && cands.length > 1 && !EVERY_RE.test(text)) return null;
  if (lineOrd != null) {
    const pool = configured.filter(({ l }) => !!groupOf(l, newName));
    const pick = lineOrd === -1 ? pool[pool.length - 1] : pool[lineOrd - 1];
    let narrowed = pick ? cands.filter((c) => c.i === pick.i) : [];
    // "ikinci menüde kremalı mantarlı yerine pesto": the customer's pack order
    // differs from the cart's; the only pack holding the old option wins (TR-401).
    if (narrowed.length === 0 && oldName && cands.length === 1) narrowed = cands;
    if (narrowed.length === 0) return null;
    cands = narrowed;
  } else if (oldName && posOrd != null && cands.length > 1 && posOrd !== -1 && posOrd <= cands.length) {
    // "ikincide su yerine ayran": the old option sits in several packs → the ordinal picks the pack
    cands = [cands[posOrd - 1]];
    posOrd = null;
  }

  const swaps: OptionSwap[] = [];
  for (const { l, i } of cands) {
    const to = option(l, newName);
    if (!to) continue;
    const group = groupOf(l, newName)!;
    const slots = l.options
      .map((o, k) => ({ o, k }))
      .filter(({ o }) => o.groupName === group.name && (!oldName || o.optionName === oldName));
    if (slots.length === 0) continue;
    if (oldName && !l.options.some((o) => o.optionName === oldName && o.groupName === group.name)) continue;
    let chosen = slots;
    if (posOrd != null) {
      const inGroup = l.options.map((o, k) => ({ o, k })).filter(({ o }) => o.groupName === group.name);
      const at = <T,>(xs: T[]) => (posOrd === -1 ? xs[xs.length - 1] : xs[posOrd! - 1]);
      let s: { o: SwapLine['options'][number]; k: number } | undefined;
      if (oldName) {
        // "pizza 3 … the cazip": the position is in the group; "the last pepsi": among the pepsis
        const g = at(inGroup);
        s = g && g.o.optionName === oldName ? g : at(slots) ?? (slots.length === 1 ? slots[0] : undefined);
      } else {
        s = at(inGroup);
      }
      chosen = s ? [s] : [];
    } else if (ONE_RE.test(text) && !ALL_RE.test(text)) {
      chosen = [slots[slots.length - 1]];
    }
    for (const { o, k } of chosen) {
      if (o.optionName === to.name) continue;
      swaps.push({ lineIdx: i, optionIdx: k, groupName: group.name, from: o.optionName, to: { name: to.name, priceDelta: to.priceDelta } });
    }
  }
  if (swaps.length === 0) return null;
  // Without "both / all", one pack only: the first one that holds the old option
  if (!ALL_RE.test(text) && lineOrd == null) {
    const first = swaps[0].lineIdx;
    return swaps.filter((s) => s.lineIdx === first);
  }
  return swaps;
}

// ---------------------------------------------------------------- optional extras ("extra cheddar on the acili")

export interface ToggleLine {
  name: string;
  qty: number;
  options: Array<{ groupName: string; optionName: string; priceDelta?: number }>;
  /** Optional (not required) groups of the line's product */
  optionalGroups: Array<{ name: string; options: Array<{ name: string; priceDelta: number }> }>;
}

export interface OptionToggle {
  lineIdx: number;
  mode: 'add' | 'remove';
  groupName: string;
  option: { name: string; priceDelta: number };
  /**
   * Only with `{ allowSplit: true }`: the extra goes on ONE unit of a qty>1
   * line ("meat fivelardan birine ekstra cheddar"). The flow lowers that line
   * by 1 and adds a qty-1 line of the same product and options plus this one.
   */
  split?: boolean;
}

const EXTRA_ALIASES: Array<[RegExp, string]> = [[/\b(extra|ekstra|more|bol)\b/g, 'ekstra']];
// "-sız/-siz" words are a removal ("cheddarsız", "mısırsız"); the polite
// question forms ("koyar mısınız", "misin") are not.
const REMOVE_RE =
  /\b(olmasin|yok|istemiyorum|vazgectim|vazgec|no|without|remove|cikar|cikarin|kaldir|kaldirin|sil|silin|iptal|dont|don t|olmadan|haric|except|skip)\b|\b(?!(?:misiniz|musunuz|misin|musun|siz)\b)\w+(siz|suz)\b/;
/** An add needs an add word ("ekstra cheddar ne kadar?" / "var mı" is a question, not an order). */
const ADD_RE = /\b(ekle\w*|koy\w*|add|put|with|plus|olsun|istiyorum|isterim|want|yes|evet|please|pls|lutfen|da|de|misiniz|musunuz|can you|could you)\b/;
/**
 * An information question blocks the toggle ("ekstra cheddar ne kadar?",
 * "var mı", "is there extra cheese?"). A "?" alone does not: "ekstra cheddar
 * koyar mısınız?", "can you add extra cheddar on my acili?" are requests (EN-424).
 */
const INFO_QUESTION_RE = /\b(var mi|mi var|mu var|ne kadar|kac|kaca|how much|is there|are there|do you have|price|cost|ucret\w*|paid)\b|\bfiyat(?! ?art)\w*/;
const REQUEST_RE = /\b(ekle\w*|koy\w*|add|put|yapar\w*|yapin|olsun|please|pls|lutfen|misiniz|musunuz|can you|could you|yes|evet)\b/;
const ONE_OF_RE = /\b(one of|birine|birisine|bir tanesine|tanesine|birinde)\b/;

/** The first two words of a product name with a suffix on the second ("meat fiveı", "high fiveye"). */
function mentionsFirstTwo(words: string[], name: string): boolean {
  const nw = fold(name).split(' ').filter(Boolean);
  if (nw.length < 2) return false;
  return words.some((w, i) => w === nw[0] && !!words[i + 1] && words[i + 1].startsWith(nw[1]) && words[i + 1].length - nw[1].length <= 4);
}

function isInfoQuestion(raw: string): boolean {
  const t = fold(raw);
  if (INFO_QUESTION_RE.test(t)) return true;
  // a bare question particle ("ekstra cheddarlı mı") without a request verb
  return /\b(mi|mu)\b/.test(t) && !REQUEST_RE.test(t);
}

/**
 * An optional extra named for a cart line: "add extra cheddar on the acili",
 * "margherita mantarlıya ekstra cheddar koyun", "hıfaiiye cheddar yok
 * vazgeçtim". 28.11.2026 copy-env: 14 scenarios wrote it as a note or said
 * the menu has no such option. Null when the line is unclear (several lines
 * could take it and none is named, or "one of" a multi-quantity line).
 */
export function parseOptionalToggle(
  raw: string,
  lines: ToggleLine[],
  opts: { allowSplit?: boolean } = {},
): OptionToggle | null {
  if (!raw || lines.length === 0) return null;
  if (isInfoQuestion(raw)) return null;
  let text = fold(raw);
  for (const [re, to] of EXTRA_ALIASES) text = text.replace(re, to);
  // "1 high five cheddar daha ekle", "bir de füme cheddar sandviç": a product order, not an extra
  if (/\b(\d+|bir|iki|uc|one|two|three|daha|another|more of)\b/.test(text) && !/\bekstra\b/.test(text)) return null;
  // a quantity change in the same message ("meat fiveı 2 yapayım ikisine de
  // ekstra cheddar", "make it 2 with extra cheddar"): the NLU sets the qty (TR-040)
  if (/\b(\d+|iki|uc|dort|two|three|four)\s+(yap\w*|olsun|olacak|tane yap\w*)\b|\bmake (it|that|them) (\d+|two|three|four)\b/.test(text)) return null;
  const words = text.split(' ').filter(Boolean);
  const optionNames = [...new Set(lines.flatMap((l) => l.optionalGroups.flatMap((g) => g.options.map((o) => o.name))))];
  let ms = mentioned(words, optionNames);
  // "hıfaiiye cheddar yok": the option's last word alone, when it names one
  // option — for a REMOVAL only (an add needs the full name: "ekstra cheddar")
  if (ms.length === 0 && REMOVE_RE.test(text)) {
    const tails = new Map<string, string[]>();
    for (const n of optionNames) {
      const last = fold(n).split(' ').pop()!;
      if (last.length >= 5 && fold(n).split(' ').length > 1) tails.set(last, [...(tails.get(last) ?? []), n]);
    }
    for (const [tail, ns] of tails) {
      // "cheddar yok", "cheddarsız", "cheddarı istemiyorum"
      const at = words.findIndex((w) => w === tail || (w.startsWith(tail) && /^(siz|suz|i|u|yi|yu|a|e|ya|ye)$/.test(w.slice(tail.length))));
      if (new Set(ns).size === 1 && at >= 0) ms.push({ name: ns[0], start: at, end: at + 1 });
    }
    // "yok fiyat artıyor ekstra olmasın": the first word, when exactly one
    // option the cart lines HAVE starts with it (TR-412)
    if (ms.length === 0) {
      const held = [...new Set(lines.flatMap((l) => l.options.map((o) => o.optionName)))].filter((n) => optionNames.includes(n));
      for (const w of words) {
        if (w.length < 5) continue;
        const hit = held.filter((n) => fold(n).split(' ')[0] === w && fold(n).split(' ').length > 1);
        if (hit.length === 1) {
          ms.push({ name: hit[0], start: words.indexOf(w), end: words.indexOf(w) + 1 });
          break;
        }
      }
    }
  }
  const names = [...new Set(ms.map((m) => m.name))];
  if (names.length !== 1) return null;
  const optName = names[0];
  const mode: 'add' | 'remove' = REMOVE_RE.test(text) ? 'remove' : 'add';
  if (mode === 'add' && !ADD_RE.test(text)) return null;

  const holders = lines
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => l.optionalGroups.some((g) => g.options.some((o) => o.name === optName)))
    .filter(({ l }) => (mode === 'remove' ? l.options.some((o) => o.optionName === optName) : !l.options.some((o) => o.optionName === optName)));
  if (holders.length === 0) return null;
  let pick = holders.length === 1 ? holders[0] : null;
  if (!pick) {
    // the line named in the text (a product name, or its first word: "acili", "the margherita")
    const named = holders.filter(({ l }) => {
      if (findMentions(words, l.name).length > 0) return true;
      const first = fold(l.name).split(' ')[0];
      return first.length >= 4 && words.some((w) => w.startsWith(first) && w.length - first.length <= 4);
    });
    // "margherita" names both Margherita and Margherita Mantarlı: the full name wins
    const longest = new Set(mentioned(words, holders.map(({ l }) => l.name)).map((m) => m.name));
    const full = named.filter(({ l }) => longest.has(l.name));
    let cands = full.length > 0 ? full : named;
    // "meat fiveı 2 yapayım ikisine de ekstra cheddar": the line named is one
    // that already has it (or any non-holder) → not another line (TR-040)
    const namesOther = lines.some(
      (l, i) => !holders.some((h) => h.i === i) && (findMentions(words, l.name).length > 0 || mentionsFirstTwo(words, l.name)),
    );
    if (cands.length === 0 && !namesOther) {
      // "extra cheddar on the cheddar one": a word of the line's name outside
      // the option's own words, that no other cart line has (EN-475)
      const optSpan = new Set(ms.flatMap((m) => Array.from({ length: m.end - m.start }, (_x, k) => m.start + k)));
      const rest = words.filter((_w, k) => !optSpan.has(k));
      const otherWords = (idx: number) => new Set(lines.filter((_l, k) => k !== idx).flatMap((l) => fold(l.name).split(' ')));
      cands = holders.filter(({ l, i }) => {
        const others = otherWords(i);
        return fold(l.name)
          .split(' ')
          .some((nw) => nw.length >= 4 && !others.has(nw) && rest.some((w) => w === nw || (w.startsWith(nw) && w.length - nw.length <= 3)));
      });
    }
    if (cands.length === 1) pick = cands[0];
  }
  if (!pick) return null;
  const group = pick.l.optionalGroups.find((g) => g.options.some((o) => o.name === optName))!;
  const option = group.options.find((o) => o.name === optName)!;
  const out: OptionToggle = { lineIdx: pick.i, mode, groupName: group.name, option: { name: option.name, priceDelta: option.priceDelta } };
  if (pick.l.qty > 1 && ONE_OF_RE.test(text)) {
    // One unit of a 2x line ("meat fivelardan birine", "one of the misir sosis"):
    // split deterministically — the NLU only lowered the qty (TR-370, EN-282).
    if (!opts.allowSplit) return null;
    out.split = true;
  }
  return out;
}
