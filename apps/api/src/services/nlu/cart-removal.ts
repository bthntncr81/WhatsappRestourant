import { foldTr } from './flow-text-signals';
import { parseOptionPicks } from './option-answer';

/**
 * Removing a cart line by name, the same way in Turkish and English (30.11,
 * holdout2 HEN-136: «cancel the yedigun, only tropicana please» became a
 * kitchen note «only tropicana (cancel yedigun)» and Yedigün was delivered).
 *
 * Pure, LLM-free. Only a clear case is read here; anything else returns null
 * and goes to the NLU as before:
 *  - a removal word in the same clause as the cart line's name («yedigünü
 *    çıkarın», «cancel the yedigun», «take out the water», «pepsi istemiyorum»);
 *  - no add / swap / question in the message («X yerine Y», «and add a pepsi»,
 *    «X'i çıkarabilir miyim?»);
 *  - not an ingredient («pizzadan soğanı çıkarın», «remove the onions from the
 *    pizza»): a line named in the ablative / after «from» is not the target.
 * «only tropicana» and «just the pepsi» clauses keep, they never remove.
 * Two lines with the same name → ask which one (never guess).
 */

export interface CartLine {
  id: string;
  name: string;
  qty: number;
}

export type CartRemoval =
  | { kind: 'remove'; items: Array<{ id: string; name: string; qty: number; all: boolean }> }
  | { kind: 'ask'; names: string[] };

const REMOVE_RE =
  /\b(iptal|cikar|cikarin|cikarir misiniz|cikarabilir misiniz|cikaralim|cikarsaniz|kaldir|kaldirin|kaldiralim|sil|silin|silelim|istemiyorum|istemiyoruz|olmasin|vazgec\w*|cancel|remove|delete|drop|scrap|take (it |that |them )?(out|off|away)|get rid of|no more|forget( about)?|dont want|don t want|do not want)\b/;

const ADD_RE = /\b(ekle\w*|bir de|bi de|birde|ilave|add|plus|also|and a|one more|bir tane daha|another)\b/;
const SWAP_RE = /\b(yerine|instead|swap|switch|change|replace|degistir\w*|cevir\w*|yap|yapin|yapar misiniz|olsun)\b|->/;
const QUESTION_RE = /\b(mi|mu|miyim|miyiz|misiniz|musunuz|can i|could i|is it|do you|does it)\b/;
/** A polite request is not a question: «yedigünü çıkarır mısınız», «can you take out the calzomix?». */
const POLITE_RE = /\b(can you|could you|would you|will you)\b|\b(cikar|kaldir|sil|iptal ed)\w* (misiniz|musunuz|mi)\b/;
/** A line named as the place something is removed FROM: an ingredient wish. */
const ABLATIVE = /(dan|den|tan|ten|ndan|nden)$/;
const KEEP_RE = /\b(only|just|sadece|yalniz|yalnizca|keep|kalsin|kalacak)\b/;
const ONE_RE = /\b(one of( the)?|bir tane(sini)?|birini|birisini|tanesini|1 tane|one)\b/;

function clauses(f: string): string[] {
  return f
    .split(/[,.;!\n]|\b(?:but|ama|fakat|only|sadece|just)\b/)
    .map((c) => c.trim())
    .filter(Boolean);
}

export function parseCartRemoval(raw: string, lines: CartLine[]): CartRemoval | null {
  if (!raw || lines.length === 0) return null;
  const f = ` ${foldTr(raw).replace(/[’'`]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  if (!REMOVE_RE.test(f) || ADD_RE.test(f) || SWAP_RE.test(f)) return null;
  if ((raw.includes('?') || QUESTION_RE.test(f)) && !POLITE_RE.test(f)) return null;
  if (/\b(from|icinden|uzerinden)\b/.test(f)) return null;

  const names = [...new Set(lines.map((l) => l.name))];
  const byName = new Map<string, CartLine[]>();
  for (const l of lines) byName.set(l.name, [...(byName.get(l.name) ?? []), l]);

  const out: Array<{ id: string; name: string; qty: number; all: boolean }> = [];
  for (const c of clauses(f.trim())) {
    if (!REMOVE_RE.test(` ${c} `)) continue;
    // «only tropicana» / «sadece pepsi kalsın» keeps — a keep clause never removes
    if (KEEP_RE.test(` ${c} `)) return null;
    // plural + case on a name: «pepsilerden», «ayranları»
    const cw = c.split(' ').map((w) => (w.length > 6 ? w.replace(/(ler|lar)(dan|den|i|in|e|a)?$/, '') : w)).join(' ');
    const mentioned = parseOptionPicks(cw, names.map((name) => ({ name })));
    if (mentioned.length === 0) return null;
    // ingredient wish: «pizzadan soğanı çıkarın» names the line in the ablative
    const words = c.split(' ');
    // («pepsilerden birini çıkar» is a count, not an ingredient)
    if (!ONE_RE.test(` ${c} `) &&
        words.some((w) => ABLATIVE.test(w) && names.some((n) => parseOptionPicks(w.replace(/(ler|lar)?(dan|den|tan|ten|ndan|nden)$/, ''), [{ name: n }]).length > 0))) {
      return null;
    }
    for (const name of new Set(mentioned)) {
      const ls = byName.get(name) ?? [];
      if (ls.length !== 1) return { kind: 'ask', names: [name] };
      const line = ls[0];
      const nMention = mentioned.filter((m) => m === name).length;
      const one = ONE_RE.test(` ${c} `) && line.qty > 1;
      const digit = /\b([1-9])\b/.exec(c);
      const qty = one ? 1 : digit && Number(digit[1]) < line.qty ? Number(digit[1]) : nMention > 1 && nMention < line.qty ? nMention : line.qty;
      out.push({ id: line.id, name, qty, all: qty >= line.qty });
    }
  }
  if (out.length === 0) return null;
  return { kind: 'remove', items: out };
}
