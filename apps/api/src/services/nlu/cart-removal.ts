import { foldTr } from './flow-text-signals';
import { translateFoodWords } from './menu-lexicon';

/**
 * Removing a cart line by name, the same way in Turkish and English (30.11,
 * holdout2 HEN-136: «cancel the yedigun, only tropicana please» became a
 * kitchen note «only tropicana (cancel yedigun)» and Yedigün was delivered).
 *
 * Pure, LLM-free and STRICT (review 30.11: a loose reading deleted lines for
 * «margheritada soğan olmasın», «kola soğuk olmasın», «don't remove the coke»,
 * «pizza to take away please»). A clause with a removal word is read only
 * when EVERY word in it is one of: the removal verb, a cart line's name (bare,
 * accusative or plural), a count right before the name («bir», «two», «2») or
 * «N tane / birini» after it, «ve / and», or a filler («the», «lütfen»).
 * Any other word (an ingredient, «soğuk», «to», «at», «except», a negated
 * verb …) → null, and the NLU reads the message as before.
 * A line with more than one unit and no count said → ask (never guess).
 * Clauses without a removal word («only tropicana please») are ignored.
 */

export interface CartLine {
  id: string;
  name: string;
  qty: number;
}

export type CartRemoval =
  | { kind: 'remove'; items: Array<{ id: string; name: string; qty: number; all: boolean }> }
  | { kind: 'ask'; names: string[]; reason: 'which' | 'howMany' };

/** Removal verbs, positive forms only; multi-word ones as token sequences. */
const VERBS: string[][] = [
  ['iptal', 'eder', 'misiniz'], ['iptal', 'edin'], ['iptal', 'et'], ['iptal', 'edelim'], ['iptal', 'ediyorum'], ['iptal'],
  ['cikarir', 'misiniz'], ['cikarabilir', 'misiniz'], ['cikarin'], ['cikaralim'], ['cikar'],
  ['kaldirir', 'misiniz'], ['kaldirin'], ['kaldiralim'], ['kaldir'],
  ['silin'], ['silelim'], ['sil'],
  ['istemiyorum'], ['istemiyoruz'], ['olmasin'],
  ['can', 'you', 'take', 'out'], ['could', 'you', 'take', 'out'],
  ['can', 'you', 'remove'], ['could', 'you', 'remove'], ['can', 'you', 'cancel'], ['could', 'you', 'cancel'],
  ['i', 'do', 'not', 'want'], ['i', 'don', 't', 'want'], ['i', 'dont', 'want'],
  ['do', 'not', 'want'], ['don', 't', 'want'], ['dont', 'want'],
  ['take', 'out'], ['remove'], ['cancel'], ['delete'],
];
const FILLERS = new Set(['the', 'my', 'please', 'pls', 'plz', 'lutfen', 'tamam', 'ya', 'abi', 'ok', 'okay', 'just', 'thanks', 'tesekkurler', 'tesekkur', 'ederim', 'sagol', 'sagolun']);
const AND = new Set(['ve', 'and', 'ile']);
const COUNT_WORDS: Record<string, number> = { bir: 1, one: 1, a: 1, an: 1, iki: 2, two: 2, uc: 3, three: 3, dort: 4, four: 4 };
/** Never a removal: a negation, an exception. */
const BLOCK = /\b(haric|except|disinda|not|no|never|etme\w*|silme\w*|cikarma\w*|kaldirma\w*|istemem)\b/;
const SWAP_OR_ADD = /\b(yerine|instead|olsun|ekle\w*|add|also|plus|daha|swap|switch|change|replace|degistir\w*|cevir\w*|bir de|bi de|birde)\b/;
/** A clause with no removal verb may only keep or thank («only tropicana please»); anything else → the NLU. */
const KEEP_ONLY = new Set(['only', 'sadece', 'yalniz', 'yalnizca', 'kalsin', 'keep', 'thanks', 'thank', 'you', 'tesekkurler', 'sagol', 'that', 's', 'all', 'it', 'bu', 'kadar']);
const REMOVAL_WORD = /^(iptal|cikar\w*|kaldir\w*|sil|silin|silelim|cancel|remove|delete|istemiyor\w*|olmasin)$/;

function tokens(s: string): string[] {
  return translateFoodWords(s, 'names').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
}

function nameTokens(name: string): string[] {
  return tokens(name.replace(/\([^)]*\)/g, ' '));
}

/** A typed word is the name's last word, bare / accusative / plural (+accusative). */
function lastWordForm(typed: string, want: string): 'bare' | 'plural' | null {
  if (typed === want) return 'bare';
  if (!typed.startsWith(want)) return null;
  const rest = typed.slice(want.length);
  if (/^(y?[iu]|n[iu])$/.test(rest)) return 'bare';
  if (/^(ler|lar)([iu])?$/.test(rest) || rest === 's' || rest === 'es') return 'plural';
  return null;
}

export function parseCartRemoval(raw: string, lines: CartLine[]): CartRemoval | null {
  if (!raw || lines.length === 0) return null;
  const folded = ` ${foldTr(raw).replace(/[’'`]/g, ' ').replace(/\s+/g, ' ')} `;
  // «don't want» is a removal; any other negation / exception is not
  if (BLOCK.test(folded.replace(/\b(dont|don t|do not) want\b/g, 'want'))) return null;
  // a swap or an add anywhere («pepsi iptal, onun yerine fanta», «ayran olmasın,
  // kola olsun», «remove the coke, add a sprite»): the NLU reads it whole (review 30.11)
  if (SWAP_OR_ADD.test(folded)) return null;
  const named = lines.map((l) => ({ line: l, ws: nameTokens(l.name) })).filter((x) => x.ws.length > 0);

  const out: Array<{ id: string; name: string; qty: number; all: boolean }> = [];
  const ask: string[] = [];
  let reason: 'which' | 'howMany' = 'which';
  const clauses = foldTr(raw)
    .replace(/[’'`]/g, ' ')
    .replace(/\bthank you\b/g, ' ')
    .split(/[,.;!?\n]|\b(?:but|ama|fakat|only|sadece|yalnizca|yalniz)\b/)
    .map((c) => tokens(c))
    .filter((c) => c.length > 0);
  for (const c0 of clauses) {
    let c = c0.filter((w) => !FILLERS.has(w));
    // the verb: at the start or at the end of the clause
    let verb = false;
    for (const v of VERBS) {
      if (c.length > v.length && v.every((w, k) => c[k] === w)) {
        c = c.slice(v.length);
        verb = true;
        break;
      }
      if (c.length > v.length && v.every((w, k) => c[c.length - v.length + k] === w)) {
        c = c.slice(0, c.length - v.length);
        verb = true;
        break;
      }
    }
    if (!verb) {
      // no removal verb at an edge: a removal word inside means we could not read it
      if (c0.some((w) => REMOVAL_WORD.test(w))) return null;
      // a keep / thanks clause, or only names of cart lines («only tropicana please»); anything else → NLU
      const allNames = new Set(named.flatMap((n) => n.ws));
      if (!c.every((w) => KEEP_ONLY.has(w) || allNames.has(w) || FILLERS.has(w))) return null;
      continue;
    }
    // the rest: ([count] name [N tane | birini | bir tanesini]) joined by ve / and
    let i = 0;
    while (i < c.length) {
      if (AND.has(c[i])) {
        i++;
        continue;
      }
      // longest name that fits at a position
      const nameAt = (at: number) => {
        let hit: { line: CartLine; len: number; plural: boolean; ablative: boolean } | null = null;
        for (const n of named) {
        const L = n.ws.length;
        if (at + L > c.length) continue;
        if (!n.ws.slice(0, L - 1).every((w, k) => c[at + k] === w)) continue;
        const last = c[at + L - 1];
        const form = lastWordForm(last, n.ws[L - 1]);
        // ablative or plural genitive: only as the place of a count («pepsilerden birini», «kolaların 2 tanesini»)
        const abl = last.startsWith(n.ws[L - 1]) && /^((ler|lar)?(den|dan|ten|tan|nden|ndan)|(ler|lar)(in|un))$/.test(last.slice(n.ws[L - 1].length));
        if (!form && !abl) continue;
          if (!hit || L > hit.len) hit = { line: n.line, len: L, plural: form === 'plural', ablative: abl };
        }
        return hit;
      };
      // a name may itself start with a digit («2'li Gurme Pizza»): the name first, then «count name»
      let count: number | null = null;
      let at = i;
      let hit = nameAt(i);
      if (!hit && (/^[1-9]$/.test(c[i]) || COUNT_WORDS[c[i]] !== undefined)) {
        count = /^[1-9]$/.test(c[i]) ? Number(c[i]) : COUNT_WORDS[c[i]];
        at = i + 1;
        hit = nameAt(at);
      }
      if (!hit) return null;
      let j = at + hit.len;
      // after the name: «2 tane», «2 tanesini», «birini», «bir tanesini»
      if (/^[1-9]$/.test(c[j] ?? '') && /^(tane|tanesini|adet)$/.test(c[j + 1] ?? '')) {
        count = Number(c[j]);
        j += 2;
      } else if (c[j] === 'birini') {
        count = 1;
        j += 1;
      } else if (c[j] === 'bir' && c[j + 1] === 'tanesini') {
        count = 1;
        j += 2;
      } else if (c[j] === 'tane' || c[j] === 'adet') {
        j += 1;
      }
      // the ablative only as the place of a count («pepsilerden birini»), never of an ingredient
      if (hit.ablative && count === null) return null;
      const line = hit.line;
      if (lines.filter((l) => l.name === line.name).length !== 1) {
        ask.push(line.name);
      } else if (count === null && !hit.plural && line.qty > 1) {
        // «kolayı çıkarın» with 3 colas: one or all? asked, never guessed
        ask.push(line.name);
        reason = 'howMany';
      } else {
        const qty = count === null ? line.qty : Math.min(count, line.qty);
        out.push({ id: line.id, name: line.name, qty, all: qty >= line.qty });
      }
      i = j;
    }
  }
  if (ask.length > 0) return { kind: 'ask', names: [...new Set(ask)], reason };
  if (out.length === 0) return null;
  return { kind: 'remove', items: out };
}
