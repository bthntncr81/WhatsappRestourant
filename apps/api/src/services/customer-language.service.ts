/**
 * Customer language per conversation (owner decision 28.11.2026: a customer
 * who writes English gets the bot's fixed messages and buttons in English; a
 * customer who writes Turkish sees no change at all).
 *
 * The default is Turkish. A conversation switches to English only on clear
 * evidence (two or more English words and no Turkish ones) and back to
 * Turkish the same way, so a Turkish customer's "ok" or "thanks" never flips
 * the language, and an English customer typing a Turkish dish name ("1 Acılı")
 * stays English.
 *
 * Stored in Redis (conv:lang:<id>, 7 days) with an in-process copy, so every
 * API process and the worker see the same value.
 */
import redis from '../db/redis';
import { EN_FOOD_WORDS } from './nlu/menu-lexicon';

export type CustomerLang = 'tr' | 'en';

const TTL_SECONDS = 7 * 24 * 3600;
const key = (conversationId: string) => `conv:lang:${conversationId}`;

/** Lowercase, Turkish letters folded to ASCII, apostrophes kept inside words. */
function words(text: string): string[] {
  return text
    .toLocaleLowerCase('tr')
    .replace(/[’`]/g, "'")
    .split(/[^a-zçğıöşüâîû0-9']+/)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
}

/**
 * Words English customers use and Turkish customers practically never do.
 * Left out on purpose (review 28.11.2026): address words ("No: 5", "Can Apt",
 * "Hotel", "Room"), dish and menu words ("extra cheese", "water", "Meat
 * Five", "half"), card / cash — a Turkish customer writes them too.
 */
const EN_WORDS = new Set([
  'i', "i'd", "i'm", 'im', "i'll", 'want', 'would', 'like', 'please', 'pls', 'plz', 'the', 'and', 'with', 'without',
  'yes', 'yeah', 'yep', 'nope', 'could', 'get', 'my', 'me', 'for', 'to', 'of', 'order', 'deliver', 'pick',
  'thanks', 'thank', 'you', 'it', "it's", 'that', 'this', 'what', 'how', 'much', 'do', 'does', "don't", 'dont',
  'have', 'add', 'remove', 'change', 'instead', 'make', 'hi', 'hello', 'hey', 'sure', 'cancel', 'confirm',
  'pay', 'just', 'also', 'actually', 'wait', 'sorry', 'but', 'not', 'we', 'our', 'us', 'some', 'any', 'more',
  'less', 'are', 'there', 'which', 'when', 'where', 'need', "let's", 'lets', 'take', 'go', 'send',
  'everything', 'nothing', 'forget', 'done', 'good', 'great', 'fine', 'will', 'be', 'should', 'from', 'your',
  'here', 'now', 'again', 'other', 'another', 'same', 'all', 'only', 'too', 'very', 'then', "what's", 'whats',
]);

/** Common enough in a Turkish customer's message ("thank you", "yes please", "ok"): never decide alone. */
const EN_WEAK = new Set(['thank', 'thanks', 'you', 'please', 'pls', 'plz', 'yes', 'yeah', 'yep', 'the', 'and', 'sure', 'good', 'great', 'fine', 'done', 'i', 'me', 'my', 'it', 'not', 'with', 'for', 'to', 'of', 'all', 'too', 'very']);

/** Words a Turkish customer writes (ASCII-typed spellings included). */
const TR_WORDS = new Set([
  'bir', 'iki', 'üç', 'uc', 'dört', 'dort', 've', 'ile', 'istiyorum', 'isterim', 'lütfen', 'lutfen', 'evet',
  'hayır', 'hayir', 'tamam', 'olsun', 'olmasın', 'olmasin', 'mi', 'mı', 'mu', 'mü', 'var', 'yok', 'için',
  'icin', 'ama', 'de', 'da', 'şey', 'sey', 'sipariş', 'siparis', 'siparişim', 'siparisim', 'ekle', 'ekler',
  'çıkar', 'cikar', 'iptal', 'değil', 'degil', 'gel', 'al', 'merhaba', 'selam', 'teşekkür', 'tesekkur',
  'teşekkürler', 'tesekkurler', 'sağol', 'sagol', 'abi', 'bana', 'benim', 'bunu', 'şunu', 'sunu', 'onu',
  'yerine', 'daha', 'ne', 'nasıl', 'nasil', 'kaç', 'kac', 'kadar', 'adet', 'tane', 'adresim', 'gelsin',
  'yapın', 'yapin', 'yap', 'olur', 'misiniz', 'musunuz', 'alabilir', 'alayım', 'alayim', 'verir', 'eder',
  'edin', 'et', 'sil', 'vazgeçtim', 'vazgectim', 'hepsi', 'hepsini', 'şimdi', 'simdi', 'sonra', 'önce',
  'once', 'çok', 'cok', 'az',
  // Dish and button words ("büyük ayran", "paket servis", "nakit") are left out:
  // an English customer types them too.
]);

/** Turkish verb / question endings ("istiyorum", "alalım", "var mı" typed together). */
const TR_SUFFIX = /(iyorum|ıyorum|uyorum|üyorum|yorum|alım|elim|alim|abilir|ebilir|misiniz|mısınız|musunuz|müsünüz|sınız|siniz|lerim|larım|lari|leri)$/;

/**
 * 'en' / 'tr' when the text clearly says so, else null (numbers, emoji, a lone
 * "ok", a bare dish name).
 */
export function languageScores(text: string | null | undefined): { en: number; tr: number; strong: number } {
  let en = 0;
  let tr = 0;
  let strong = 0;
  const seen = new Set<string>();
  for (const w of words(text || '')) {
    if (TR_WORDS.has(w)) tr += 1;
    else if (EN_WORDS.has(w)) {
      // each English word counts once ("No No 5" / "and and")
      if (seen.has(w)) continue;
      seen.add(w);
      en += 1;
      if (!EN_WEAK.has(w)) strong += 1;
    } else if (w.length > 4 && TR_SUFFIX.test(w)) tr += 1;
  }
  // English food words («spicy», «curry», «meat», «water») say English only
  // next to another English word: «1 spicy pizza and 1 meat five» is English
  // (holdout2 30.11: its first reply went out Turkish); a bare «Spicy Chicken
  // Burger» (a menu name a Turkish customer types too) decides nothing.
  if (en >= 1) {
    let food = 0;
    for (const w of new Set(words(text || ''))) if (EN_FOOD_WORDS[w] && !TR_WORDS.has(w) && !EN_WORDS.has(w)) food += 1;
    // with only a weak word around («Mac and Cheese», «no onion please») two food words are needed
    if (food > 0 && (strong >= 1 || food >= 2)) {
      en += food;
      strong += 1;
    }
  }
  return { en, tr, strong };
}

export function detectLanguage(text: string | null | undefined): CustomerLang | null {
  const { en, tr, strong } = languageScores(text);
  if (tr === 0 && en >= 2 && strong >= 1) return 'en';
  if (en === 0 && tr >= 1) return 'tr';
  // Mixed: a clear majority still decides ("pls 2 margherita ve 1 ayran" → tr).
  if (en >= 3 && strong >= 1 && en >= tr * 3) return 'en';
  if (tr >= 2 && tr >= en * 2) return 'tr';
  return null;
}

class CustomerLanguageService {
  /** In-process copy for 60 s (other processes may change the value; 'tr' is cached too). */
  private mem = new Map<string, { lang: CustomerLang; at: number }>();
  private static readonly MEM_MS = 60_000;

  /** Records the customer's language from an incoming text; returns the conversation's language. */
  async observe(conversationId: string, text: string | null | undefined): Promise<CustomerLang> {
    const current = await this.get(conversationId);
    let seen = detectLanguage(text);
    // Back to Turkish needs the same clear evidence as the switch to English:
    // an English customer's lone "tamam" or "evet" keeps the conversation English.
    if (seen === 'tr' && current === 'en' && languageScores(text).tr < 2) seen = null;
    if (seen && seen !== current) {
      this.mem.set(conversationId, { lang: seen, at: Date.now() });
      try {
        await redis.set(key(conversationId), seen, 'EX', TTL_SECONDS);
      } catch {
        /* in-process copy still holds */
      }
      return seen;
    }
    return current;
  }

  async get(conversationId: string | null | undefined): Promise<CustomerLang> {
    if (!conversationId) return 'tr';
    const cached = this.mem.get(conversationId);
    if (cached && Date.now() - cached.at < CustomerLanguageService.MEM_MS) return cached.lang;
    let lang: CustomerLang = cached?.lang ?? 'tr';
    try {
      const v = await redis.get(key(conversationId));
      lang = v === 'en' || v === 'tr' ? v : 'tr';
    } catch {
      /* keep the last known value */
    }
    this.mem.set(conversationId, { lang, at: Date.now() });
    return lang;
  }

  /** Test / reset helper. */
  async reset(conversationId: string): Promise<void> {
    this.mem.delete(conversationId);
    try {
      await redis.del(key(conversationId));
    } catch {
      /* ignore */
    }
  }
}

export const customerLanguageService = new CustomerLanguageService();
