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

/** Words English customers use and Turkish customers practically never do. */
const EN_WORDS = new Set([
  'i', "i'd", "i'm", 'im', "i'll", 'want', 'would', 'like', 'please', 'pls', 'plz', 'the', 'and', 'with', 'without',
  'yes', 'yeah', 'yep', 'nope', 'can', 'could', 'get', 'my', 'me', 'for', 'to', 'of', 'order', 'delivery',
  'deliver', 'pickup', 'pick', 'up', 'cash', 'thanks', 'thank', 'you', 'is', 'it', "it's", 'that', 'this',
  'what', 'how', 'much', 'do', 'does', "don't", 'dont', 'have', 'add', 'remove', 'change', 'instead', 'make',
  'one', 'two', 'three', 'four', 'five', 'hi', 'hello', 'hey', 'sure', 'cancel', 'confirm', 'street', 'pay',
  'door', 'an', 'just', 'also', 'actually', 'wait', 'sorry', 'but', 'not', 'we', 'our', 'us', 'some', 'any',
  'more', 'less', 'large', 'small', 'drink', 'drinks', 'water', 'dessert', 'are', 'there', 'which', 'when',
  'where', 'need', "let's", 'lets', 'take', 'go', 'send', 'address', 'correct', 'right', 'wrong', 'no',
  'card', 'please,', 'everything', 'nothing', 'forget', 'done', 'good', 'great', 'fine', 'will', 'be',
  'room', 'hotel', 'cheese', 'spicy', 'half', 'extra', 'sauce', 'side', 'will', 'should', 'from', 'your',
  'here', 'now', 'again', 'other', 'another', 'same', 'all', 'only', 'too', 'very', 'then', 'what\'s', 'whats',
]);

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
export function languageScores(text: string | null | undefined): { en: number; tr: number } {
  let en = 0;
  let tr = 0;
  for (const w of words(text || '')) {
    if (TR_WORDS.has(w)) tr += 1;
    else if (EN_WORDS.has(w)) en += 1;
    else if (w.length > 4 && TR_SUFFIX.test(w)) tr += 1;
  }
  return { en, tr };
}

export function detectLanguage(text: string | null | undefined): CustomerLang | null {
  const { en, tr } = languageScores(text);
  if (tr === 0 && en >= 2) return 'en';
  if (en === 0 && tr >= 1) return 'tr';
  // Mixed: a clear majority still decides ("pls 2 margherita ve 1 ayran" → tr).
  if (en >= 3 && en >= tr * 3) return 'en';
  if (tr >= 2 && tr >= en * 2) return 'tr';
  return null;
}

class CustomerLanguageService {
  private mem = new Map<string, CustomerLang>();

  /** Records the customer's language from an incoming text; returns the conversation's language. */
  async observe(conversationId: string, text: string | null | undefined): Promise<CustomerLang> {
    const current = await this.get(conversationId);
    let seen = detectLanguage(text);
    // Back to Turkish needs the same clear evidence as the switch to English:
    // an English customer's lone "tamam" or "evet" keeps the conversation English.
    if (seen === 'tr' && current === 'en' && languageScores(text).tr < 2) seen = null;
    if (seen && seen !== current) {
      this.mem.set(conversationId, seen);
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
    if (cached) return cached;
    try {
      const v = await redis.get(key(conversationId));
      if (v === 'en' || v === 'tr') {
        this.mem.set(conversationId, v);
        return v;
      }
    } catch {
      /* default */
    }
    return 'tr';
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
