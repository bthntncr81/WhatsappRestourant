/**
 * LLM-free text signals for the post-confirm order flow (delivery type,
 * location, address, payment steps).
 *
 * WHY this module exists: in those steps every unmatched text used to be sent
 * to the NLU, which treated an address ("Hayalim kent e gidecek"), a
 * complaint ("Yanlis oldu", "Size cok yakin nasil yani") or a payment question
 * ("IBAN ve odeyecegim miktari yazar misiniz") as an order and silently added
 * a bundle to the cart (High Five, 28.08 / 30.08). These predicates decide,
 * BEFORE any model call, what kind of text the customer sent.
 *
 * Pure and dependency-free on purpose: every rule is unit-tested
 * (apps/api/src/services/__tests__/text-signals.spec.ts).
 */

/** Lowercase + fold Turkish letters to ASCII. For MATCHING only. */
export function foldTr(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/̇/g, '') // İ → i̇ → i
    .replace(/ı/g, 'i')
    .replace(/ç/g, 'c')
    .replace(/ğ/g, 'g')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/â/g, 'a')
    .replace(/î/g, 'i')
    .replace(/û/g, 'u');
}

/** Folded word list (punctuation and apostrophes split words: "Kent'e" → kent, e). */
export function words(text: string): string[] {
  return foldTr(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Folded words joined by single spaces and padded, for bounded phrase checks. */
function padded(text: string): string {
  return ` ${words(text).join(' ')} `;
}

function hasPhrase(text: string, phrases: string[]): boolean {
  const p = padded(text);
  return phrases.some((ph) => p.includes(` ${ph}`));
}

// ==================== ORDER EDIT SIGNALS ====================

// "cocuk cikip alir", "gelip aliriz": the verb 'almak' after these is a pickup/handover, not an order.
const HANDOVER_BEFORE_ALMAK = new Set(['gelip', 'cikip', 'inip', 'kendim', 'kendimiz', 'gelince', 'cocuk', 'biri', 'birisi']);

/** Explicit "add this" wording. Never 'gonder'/'getir': "konum gonderdim" and "adrese getirin" are not additions. */
export function hasAddSignal(raw: string): boolean {
  if (
    hasPhrase(raw, [
      'bir de ',
      'bi de ',
      'de olsun',
      'da olsun',
      'de ekle',
      'da ekle',
      'siparise ekle',
      'bunlara ek',
    ])
  ) {
    return true;
  }
  const ws = words(raw);
  const starts = ['ekle', 'ilave', 'istiyor', 'isterim', 'alayim', 'alalim', 'olsun'];
  const exact = ['ayrica', 'birde', 'bide', 'artir', 'artirin', 'daha'];
  if (ws.some((w) => exact.includes(w) || starts.some((s) => w.startsWith(s)))) return true;
  // "yanina bir ayran alirim", "bir kutu kola alabilir miyim": the everyday
  // way to add something in Turkish. Missing it dropped the product silently.
  const almak = ['alir', 'alabilir', 'alacag', 'alicam', 'aliriz'];
  return ws.some(
    (w, i) => almak.some((s) => w.startsWith(s)) && !(i > 0 && HANDOVER_BEFORE_ALMAK.has(ws[i - 1]))
  );
}

/** Item-removal verbs. Only meaningful together with a menu-name match. */
export function hasItemRemoveSignal(raw: string): boolean {
  return words(raw).some((w) => ['cikar', 'kaldir', 'sil', 'iptal'].some((s) => w.startsWith(s)));
}

/** A quantity ("2 kola", "iki ayran", "3x"). 'bir' is excluded on purpose — too common. */
export function hasQuantityToken(raw: string): boolean {
  const folded = ` ${words(raw).join(' ')} `;
  if (/\s\d{1,2}\s*(x|adet|tane)?\s/.test(folded)) return true;
  const qty = [
    'iki',
    'uc',
    'dort',
    'bes',
    'alti',
    'yedi',
    'sekiz',
    'dokuz',
    'on',
    'tane',
    'adet',
    'yarim',
  ];
  return words(raw).some((w) => qty.includes(w));
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whole-word containment of a menu item name / synonym in the text, allowing
 * a short Turkish suffix on the last word ("kolayi", "ayranlar").
 */
export function mentionsMenuItemName(names: string[], synonyms: string[], raw: string): boolean {
  const text = padded(raw);
  for (const name of [...names, ...synonyms]) {
    const n = words(name).join(' ');
    if (n.length < 3) continue;
    const re = new RegExp(`\\s${escapeRegex(n)}[a-z]{0,4}\\s`);
    if (re.test(text)) return true;
  }
  return false;
}

// ==================== ADDRESS / DIRECTIONS ====================

export type AddressKind = 'full' | 'landmark' | 'directions' | 'vague' | 'none';

const STREET_EXACT = new Set([
  'mah',
  'mh',
  'mahalle',
  'mahallesi',
  'sok',
  'sk',
  'sokak',
  'sokagi',
  'cad',
  'cd',
  'cadde',
  'caddesi',
  'bulvar',
  'bulvari',
  'blv',
]);
// 5+ letter prefixes only, so "mahmut" / "cadi" never count as street words.
const STREET_PREFIX = ['mahalle', 'sokag', 'sokak', 'cadde', 'bulvar'];
const SITE_STARTS = [
  'site',
  'konak',
  'evler',
  'rezidans',
  'residence',
  'apartman',
  'lojman',
  'kooperatif',
  'villa',
  'plaza',
  'mevki',
];
const DETAIL_EXACT = ['no', 'nu', 'numara', 'kat', 'daire', 'blok', 'apt', 'kapi', 'bina'];
const DESTINATION_WORDS = ['gidecek', 'gelecek', 'teslim', 'adresim', 'adresimiz'];
// Delivery INSTRUCTIONS: a note for the courier, never the address itself.
const DIRECTIONS_PHRASES = [
  'kapiya',
  'kapida bekle',
  'zile bas',
  'zili cal',
  'aramadan',
  'geldiginizde',
  'gelince',
  'geldiginde',
  'cikip alacak',
  'cikip alir',
  'inip alacak',
  'asagi in',
  'onunde',
  'konuma gel',
  'sagdaki',
  'soldaki',
];
// "Belediye karsisi 3. ev", "muhtarlik yani": in a small town this IS the
// address. Only with a named place next to it; "evin arkasinda" stays a note.
const RELATION_WORDS = new Set([
  'karsisi',
  'karsisinda',
  'karsisindaki',
  'arkasi',
  'arkasinda',
  'arkasindaki',
  'yani',
  'yaninda',
  'yanindaki',
  'bitisigi',
  'bitisiginde',
  'civari',
  'civarinda',
  'yakini',
  'yakininda',
]);
const RELATION_STOP = new Set([
  'hemen', 'tam', 'bizim', 'sizin', 'onun', 'bunun', 'sunun', 'evin', 'kapinin', 'kapi', 'su', 'bu', 'o',
  'cok', 'daha', 'bir', 'nasil', 'ne', 'hani', 'iste', 'yok', 'evet', 'hayir', 'ben', 'biz', 'sey',
  'tamam', 'yani', 'size', 'bize', 'ama', 've',
]);
// "Dilaverler koyu 12", "Eregli yolu no 15" (village / road addresses)
const VILLAGE_ROAD = /^(koy|koyu|koyunde|koyune|koyden|koyde|koye|koyumuz|koyumuzde|yolu|yolunda|yoluzeri|yolustu|mevkii|mevkiinde)$/;

function isLocativeWe(w: string): boolean {
  return w.length >= 7 && /(dayiz|deyiz|tayiz|teyiz|dayim|deyim|tayim|teyim)$/.test(w);
}

/**
 * Question words that turn "X gelecek" into a question, not a destination:
 * "siparisim kacta gelecek", "kurye nerede".
 */
function hasTimeOrPlaceQuestion(ws: string[]): boolean {
  const joined = ` ${ws.join(' ')} `;
  return (
    ws.some((w) => w.startsWith('kac') || w === 'nerede' || w === 'nerde' || w === 'neredesiniz' || w === 'nerdesiniz') ||
    [' ne zaman', ' ne kadar', ' hangi saat', ' saat kac'].some((p) => joined.includes(p))
  );
}

/**
 * Classify free text the customer typed where an address is expected.
 *   full       → street + number/detail ("Orhangazi Mah. Gul Sok. No:5")
 *   landmark   → a site / complex / "X'e gidecek" / "X'tayiz"
 *   directions → a delivery note ("konuma gelince cocuk cikip alacak")
 *   vague      → an area without detail ("Yeni mahallesi", "evdeyiz")
 *   none       → anything else ("Yanlis oldu", "2 kola ekle")
 */
export function classifyAddressText(raw: string): { kind: AddressKind; hasDetail: boolean } {
  const ws = words(raw);
  const folded = ws.join(' ');
  const wc = ws.length;
  if (wc === 0) return { kind: 'none', hasDetail: false };

  // "siparisim kacta gelecek" is a question, not a destination.
  const question = hasQuestionSignal(raw) || hasTimeOrPlaceQuestion(ws);
  const street = ws.filter(
    (w) => STREET_EXACT.has(w) || STREET_PREFIX.some((p) => w.startsWith(p))
  ).length;
  const site =
    ws.filter(
      (w) =>
        SITE_STARTS.some((s) => w.startsWith(s)) ||
        w === 'kent' ||
        w.startsWith('kente') ||
        w.startsWith('kentte') ||
        w.startsWith('kenti') ||
        (w.length >= 6 && w.endsWith('kent'))
    ).length +
    // a bare "koyu" / "yolu" is too ambiguous on its own
    (wc >= 2 && !question ? ws.filter((w) => VILLAGE_ROAD.test(w)).length : 0);
  const foldedRaw = foldTr(raw);
  const hasDetail =
    ws.some((w) => DETAIL_EXACT.includes(w)) ||
    /\bno\s*[:.]?\s*\d+/.test(foldedRaw) ||
    /\d+\s*\/\s*\d+/.test(foldedRaw) ||
    /\b(kat|daire|blok)\s*\w{0,2}\d+/.test(foldedRaw);
  const locWe = ws.some(isLocativeWe);
  const dest = ws.some((w) => DESTINATION_WORDS.includes(w));

  if (
    ((street >= 1 && (hasDetail || /\d/.test(folded) || street >= 2)) ||
      (site >= 1 && hasDetail)) &&
    folded.length >= 10
  ) {
    return { kind: 'full', hasDetail };
  }
  if (site >= 1 || (locWe && wc >= 2 && !question) || (dest && wc >= 3 && !question)) {
    return { kind: 'landmark', hasDetail };
  }
  if (DIRECTIONS_PHRASES.some((p) => ` ${folded} `.includes(` ${p}`))) {
    return { kind: 'directions', hasDetail };
  }
  const relIdx = ws.findIndex((w) => RELATION_WORDS.has(w));
  if (relIdx >= 0) {
    // 'yani' is also "I mean" ("nasil yani"): it needs a place name right before it.
    const yaniOk = ws[relIdx] !== 'yani' || (relIdx > 0 && ws[relIdx - 1].length >= 3 && !RELATION_STOP.has(ws[relIdx - 1]));
    // A place name, not a verb: "evin arkasinda bekliyorum" has no named place.
    const verbLike = (w: string) =>
      /(iyor|iyorum|iyoruz|iyorsunuz|yorum|yoruz|acak|ecek|acagim|ecegim|acagiz|ecegiz|abilir|ebilir|iniz|yin|yiniz|sin|sun)$/.test(w) ||
      w.startsWith('bekle');
    const named = ws.some(
      (w, i) =>
        i !== relIdx &&
        !RELATION_WORDS.has(w) &&
        !RELATION_STOP.has(w) &&
        !verbLike(w) &&
        (w.length >= 3 || /^\d+$/.test(w))
    );
    if (yaniOk && !question) return { kind: named ? 'landmark' : 'directions', hasDetail };
  }
  if (street >= 1 || (wc <= 2 && (locWe || dest) && !question)) {
    return { kind: 'vague', hasDetail };
  }
  return { kind: 'none', hasDetail };
}

// ==================== QUESTIONS / COMPLAINTS ====================

/**
 * Does the text carry a question? Deliberately narrow (explicit '?', a
 * standalone mi/mu particle or an unambiguous phrase) — bare "ne"/"kac" would
 * trip ordinary order text like "2 kola kac tane".
 */
export function hasQuestionSignal(raw: string): boolean {
  if (!raw) return false;
  if (raw.includes('?')) return true;
  const ws = words(raw);
  if (ws.includes('mi') || ws.includes('mu')) return true;
  const folded = foldTr(raw);
  const phrases = [
    'nedir',
    'kac para',
    'kac tl',
    'kac lira',
    'ne kadar',
    'icinde ne',
    'neler var',
    'fark ne',
    'farki ne',
    'hangisi',
    'nasil',
    'ne onerir',
    'ne kadar surer',
    'kac dakika',
    'vejetaryen',
    'vejeteryan',
    'glutensiz',
    'helal',
    'acili',
    'var mi',
    'gecer mi',
    'olur mu',
    'oluyor mu',
    'ne zaman',
    'hangi saat',
  ];
  if (phrases.some((p) => folded.includes(p))) return true;
  // "kacta gelir", "kurye nerede": whole words only
  return ws.some((w) => ['kacta', 'kacda', 'nerede', 'nerde', 'neredesiniz', 'nerdesiniz'].includes(w));
}

const BANK_PHRASES = [
  'iban',
  'havale',
  'hesap numara',
  'hesap no',
  'banka hesab',
  'papara',
  'hesaba at',
  'hesaba yatir',
];
const AMOUNT_PHRASES = [
  'odeyecegim miktar',
  'odeyecegim tutar',
  'odenecek tutar',
  'odenecek miktar',
  'ne kadar odeyece',
  'ne kadar odeye',
  'ne kadar odiycem',
  'toplam tutar',
  'toplam ne kadar',
  'toplam kac',
  'tutar ne',
  'tutari ne',
  'tutari yaz',
  'miktari yaz',
  'hesap ne kadar',
  'ne kadar tuttu',
  'kac tuttu',
  'kaca geldi',
  'kac para oldu',
  'kac lira oldu',
];
const METHOD_PHRASES = [
  'nasil odey',
  'nasil odi',
  'nasil odenecek',
  'odeme nasil',
  'odeme secenek',
  'odeme yontem',
  'kart gecer',
  'kart geciyor',
  'kartla odeyebilir',
  'kart ile odeyebilir',
  'pos var',
  'pos cihaz',
  'kapida kart',
  'kapida odeme',
  'odemeyi kapida',
  'kapida mi',
  'nakit mi',
  'kartla mi',
  'kart ile mi',
  'can i pay',
  'do you accept card',
  'do you take card',
  'yemek karti',
  'multinet',
  'sodexo',
  'setcard',
  'pluxee',
  'ticket restaurant',
  'metropol kart',
  // the former pre-confirm payment list
  'odeme linki',
  'odeme link',
  'link gonder',
  'link atar',
  'link at',
  'nasil odeyecegim',
  'nasil odeyecem',
  'nasil odiycem',
  'online odeme',
  'kartla odeme',
  'kredi karti ile',
];

/**
 * Payment question detector. "margherita ne kadar" stays false (no amount
 * phrase) so item-price questions keep reaching the answer layer.
 */
/**
 * A misspelt payment choice ("cahs", "nkt", "nakid"): one letter off "nakit" /
 * "cash", or a known short form. Card is left alone ("cart" is English).
 */
export function misspeltPaymentChoice(raw: string): 'CASH' | null {
  const ws = words(raw);
  if (ws.length === 0 || ws.length > 2) return null;
  // real words one letter off "nakit" / "cash" (review 28.11: "vakit yok acele")
  const REAL = ['vakit', 'vakti', 'nakil', 'nakli', 'naklit', 'case', 'cast', 'each', 'wash', 'dash', 'bash', 'mash', 'cache', 'cas', 'akit'];
  if (ws.some((w) => REAL.includes(w))) return null;
  const near = (a: string, b: string) => {
    if (Math.abs(a.length - b.length) > 1) return false;
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        // a swap of two neighbouring letters ("cahs") is one slip
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
    return dp[a.length][b.length] <= 1;
  };
  const short = ['nkt', 'nakt', 'nakid', 'nakıt', 'nkit', 'csh', 'kesh', 'kash'];
  return ws.some((w) => short.includes(w) || (w.length >= 4 && (near(w, 'nakit') || near(w, 'cash')))) ? 'CASH' : null;
}

/**
 * A cancel word that is NOT a cancel request: a question about it ("Siparişim
 * iptal mi oldu?", "why did you cancel my order") or a refusal ("siparişi
 * iptal etmeyin", "siparişten vazgeçmedim", "please don't cancel"). Review
 * 28.11.2026: after the order was placed these really cancelled it (refund).
 */
export function isCancelQuestionOrRefusal(raw: string): boolean {
  if (!raw) return false;
  const ws = words(raw);
  const t = ` ${ws.join(' ')} `;
  // A status question ("iptal mi oldu", "iptal oldu mu"); a polite request
  // ("siler misiniz", "Can you cancel it?") is still a cancel request.
  if (ws.some((w) => ['mi', 'mu', 'midir', 'mudur', 'miydi', 'muydu'].includes(w))) return true;
  if (/ (is|was|has|have) (my|the|it|our|this) /.test(t) || / (is|was) it /.test(t)) return true;
  // negative verbs only ("iptal etmeyin"); "iptal etmek istiyorum" is a request
  if (/ (iptal etme|iptal etmeyin|iptal etmeyiniz|iptal etmesin|iptal etmeyelim|iptal etmedim|iptal etmiyorum|iptal etmeyecegim|vazgecme|vazgecmeyin|vazgecmedim|vazgecmiyorum|silmeyin|silmeyiniz) /.test(t)) return true;
  if (/ (dont|don t|do not|never|didn t|didnt|did|why|was it|is it|has it|have you|wasn t|isn t) /.test(t)) return true;
  if (/ (neden|niye|nicin) /.test(t)) return true;
  return false;
}

/** hasQuestionSignal plus the personal question particles ("yapabilir miyim", "geçer misiniz"). */
export function hasPersonalQuestionSignal(raw: string): boolean {
  if (hasQuestionSignal(raw)) return true;
  return words(raw).some((w) => ['miyim', 'misin', 'misiniz', 'musun', 'musunuz', 'muyum', 'miyiz', 'muyuz'].includes(w));
}

export function isPaymentQuestion(raw: string): {
  asked: boolean;
  bankTransfer: boolean;
  amount: boolean;
} {
  const folded = ` ${words(raw).join(' ')} `;
  const has = (list: string[]) => list.some((p) => folded.includes(` ${p}`));
  // 'eft' only as a whole word: "defter", "seftali" contain it.
  const bankTransfer = has(BANK_PHRASES) || words(raw).includes('eft');
  const amount = has(AMOUNT_PHRASES);
  const method = has(METHOD_PHRASES);
  return { asked: bankTransfer || amount || method, bankTransfer, amount };
}

/**
 * Complaint about an out-of-area pin. Whole words / word-start phrases only:
 * the raw substring match made "Osmaniye koyu" and "bir saniye" (both contain
 * "niye") a complaint.
 */
export function isAreaComplaint(raw: string): boolean {
  const p = padded(raw);
  const exactWords = [
    'yakin',
    'yakiniz',
    'yakinim',
    'yakinsiniz',
    'neden',
    'niye',
    'nicin',
    'anlamadim',
    'dibinde',
    'dibindeyiz',
  ];
  if (exactWords.some((w) => p.includes(` ${w} `))) return true;
  const phrases = [
    'nasil yani',
    'nasil olur',
    'hizmet vermiyor',
    'gelmiyor musunuz',
    'gelmez misiniz',
    'gelemez misiniz',
    'getiremez misiniz',
    'uzak degil',
    'yan sokak',
    'hemen yan',
    'bolge disi',
    'hizmet alani',
    'olmaz mi',
    'yanlis yer',
    'yanlis dus',
    'yanlis goster',
    'yanlis konum',
    'konum yanlis',
  ];
  return phrases.some((ph) => p.includes(` ${ph}`));
}

// "Konum atamiyorum / bilmiyorum / olmuyor": pin gonderemeyen musterinin kelimeleri.
const LOCATION_INABILITY = new Set([
  'bilmiyorum', 'bilemiyorum', 'bulamadim', 'bulamiyorum', 'beceremedim', 'beceremiyorum',
  'olmuyor', 'olmadi', 'gitmiyor', 'gitmedi', 'atamadim', 'atamiyorum', 'atamam', 'atmiyor',
  'gonderemedim', 'gonderemiyorum', 'gondermiyor', 'paylasamadim', 'paylasamiyorum',
  'yapamadim', 'yapamiyorum', 'acilmiyor', 'calismiyor', 'istemiyorum', 'yok',
]);
// Ret/giris kaliplarinin kendi kelimeleri; geriye kalan metin adresin kendisidir.
const ADDRESS_LEAD_IN = new Set([
  'acik', 'adres', 'adresi', 'adresim', 'adresimi', 'adresimiz', 'yazili', 'yazayim', 'yazsam',
  'yazacagim', 'vereyim', 'ben', 'biz', 'ama', 'abi', 'ya', 'hic', 'telefonum', 'telefon',
]);

/**
 * Metin ret/giris kelimeleri cikarildiktan sonra GERCEK bir adres tasiyor mu?
 * "Acik adresim: Orhangazi Mah. Gul Sok. No 5", "Konum yok adres: Tezel konaklari
 * B blok daire 4", "Camiye yakin Gul sokak no 3" → evet. "konum atmayi bilmiyorum",
 * "Olmuyor" → hayir. Eskiden ret/sikayet kelimesi metnin herhangi bir yerinde
 * gecince tam adres bile reddediliyor, bot "Acik adresinizi yazar misiniz?"
 * sorusunu sonsuza kadar tekrarliyordu (dogrulama bulgusu, 14.09).
 */
export function hasAddressEvidence(raw: string): boolean {
  const rest = words(raw).filter(
    (w) => !w.startsWith('konum') && !LOCATION_INABILITY.has(w) && !ADDRESS_LEAD_IN.has(w)
  );
  if (rest.length === 0) return false;
  const text = rest.join(' ');
  const cls = classifyAddressText(text);
  if (cls.kind === 'full' || cls.kind === 'landmark') return true;
  return /\d/.test(text) && rest.length >= 2;
}

export function isLocationRefusal(raw: string): boolean {
  // Adresin kendisini de iceren metin ret degil, adrestir.
  if (hasAddressEvidence(raw)) return false;
  const ws = words(raw);
  const folded = ` ${ws.join(' ')} `;
  // "konum atmayi bilmiyorum", "Ben konumu bulamadim", "telefonum konum atmiyor"
  if (ws.some((w) => w.startsWith('konum')) && ws.some((w) => LOCATION_INABILITY.has(w))) return true;
  // Tek basina "Olmuyor", "yapamadim" (konum adiminda soylenince). "yok" ve
  // "istemiyorum" tek basina baska sorulara da cevap olabilir, sayilmaz.
  if (
    ws.length > 0 &&
    ws.length <= 2 &&
    ws.every((w) => LOCATION_INABILITY.has(w) || ['hic', 'ya', 'abi', 'ama', 'bir', 'turlu'].includes(w)) &&
    ws.some((w) => LOCATION_INABILITY.has(w) && w !== 'yok' && w !== 'istemiyorum')
  ) {
    return true;
  }
  const phrases = [
    'konum atamiyorum',
    'konum atamam',
    'konum gonderemiyorum',
    'konum paylasamiyorum',
    'konum atmak istemiyorum',
    'konum paylasmak istemiyorum',
    'konum vermek istemiyorum',
    'konum gondermek istemiyorum',
    'konumum yok',
    'konum yok',
    'konum nasil',
    'adres yazsam',
    'adresi yazsam',
    'adres yazayim',
    'adresimi yazayim',
    'adres yazacagim',
    'acik adres',
    'adres vereyim',
    'yazili adres',
  ];
  return phrases.some((p) => folded.includes(` ${p}`));
}

export function isConfusionAboutCart(raw: string): boolean {
  const ws = words(raw);
  if (ws.some((w) => w.startsWith('yanlis') || w === 'hata' || w === 'hatali')) return true;
  const folded = foldTr(raw);
  return ['olmadi', 'ben bunu istemedim', 'eklemedim'].some((p) => folded.includes(p));
}

/**
 * The conservative gate for cart edits after the order was confirmed
 * (delivery / location / address / payment steps). Only an explicit edit
 * that names a menu item may reach the NLU — everything else is handled by
 * the step itself, so a sentence can never silently add a product.
 */
/** "kolay gelsin", "merhaba": "kolay" also matches the menu name "Kola". */
function isGreeting(raw: string): boolean {
  return hasPhrase(raw, ['kolay gelsin', 'merhaba', 'selam', 'iyi gunler', 'iyi aksamlar', 'tesekkur', 'sagol']);
}

/**
 * Menu-word add wording that is only safe next to a menu match: "kola getirin",
 * "yanina patates kizartmasi da", "bir buyuk boy margarita".
 */
function hasMenuBoundAddWording(raw: string): boolean {
  const ws = words(raw);
  if (ws.length === 0) return false;
  if (ws.some((w) => w.startsWith('getir') || w.startsWith('yolla') || w.startsWith('koyun') || w === 'gonderin')) return true;
  if (ws.length <= 6 && (ws[ws.length - 1] === 'da' || ws[ws.length - 1] === 'de')) return true;
  return ws.length <= 5 && (ws[0] === 'bir' || ws[0] === 'bi');
}

export function isExplicitMidFlowEdit(raw: string, menuMatch: boolean): boolean {
  if (isPaymentQuestion(raw).asked) return false;
  if (isLocationRefusal(raw) || isAreaComplaint(raw) || isConfusionAboutCart(raw)) return false;
  if (isGreeting(raw)) return false;
  if (classifyAddressText(raw).kind !== 'none' && !hasAddSignal(raw)) return false;
  if (!menuMatch) return false;
  return (
    hasAddSignal(raw) ||
    hasItemRemoveSignal(raw) ||
    hasQuantityToken(raw) ||
    hasMenuBoundAddWording(raw) ||
    words(raw).length <= 3
  );
}

/**
 * The text names a menu item but is not an explicit edit ("margarita da
 * guzelmis", "buyuk boy margarita var"). After the order was confirmed we ask
 * "X eklensin mi?" instead of silently dropping the product or adding it.
 */
export function isMidFlowItemMention(raw: string, menuMatch: boolean): boolean {
  if (!menuMatch) return false;
  if (isPaymentQuestion(raw).asked || isLocationRefusal(raw) || isAreaComplaint(raw)) return false;
  if (isConfusionAboutCart(raw) || isGreeting(raw) || hasQuestionSignal(raw)) return false;
  return classifyAddressText(raw).kind === 'none';
}

// ==================== WRITTEN-ADDRESS REPLIES ====================

const WAIT_STARTS = [
  'yaziyor', 'yazacag', 'yazica', 'yaziyom', 'atiyor', 'atacag', 'atica', 'atiyom', 'gonderiyor',
  'gondereceg', 'gonderice', 'paylasiyor', 'paylasacag', 'saniye', 'dakika', 'bekle',
];

/** "tamam yaziyorum", "bir saniye", "simdi atiyorum konumu": the address is still coming. */
export function isAddressWaitReply(raw: string): boolean {
  return words(raw).some((w) => WAIT_STARTS.some((s) => w.startsWith(s)));
}

const CONFIRM_POSITIVE = new Set([
  'evet', 'dogru', 'dogrudur', 'tamam', 'tamamdir', 'olur', 'onayla', 'onayliyorum', 'aynen', 'kesinlikle',
  'guzel', 'super', 'harika', 'ok', 'okey', 'tabi', 'tabii', 'mukemmel', 'evt',
]);
const CONFIRM_FILLER = new Set(['adres', 'adresi', 'adresim', 'bu', 'o', 'cok', 'tesekkurler', 'tesekkur', 'ederim', 'sagol', 'sagolun', 'abi', 'hocam', 'efendim', 'ya', 'de', 'da']);

/**
 * "tamam dogru", "adres dogru", "Tamamdir", "evet dogru adres bu": a yes to
 * "Bu adres dogru mu?". Never with a number or an address/negation word, so
 * "tamam ama daire 5" stays a correction.
 */
export function isAddressConfirmReply(raw: string): boolean {
  const ws = words(raw);
  if (ws.length === 0 || ws.length > 5 || /\d/.test(raw)) return false;
  if (ws.some((w) => w === 'degil' || w.startsWith('yanlis') || w === 'hayir' || w === 'ama' || w === 'fakat')) return false;
  if (hasPhrase(raw, ['sorun yok'])) return true;
  return ws.some((w) => CONFIRM_POSITIVE.has(w)) && ws.every((w) => CONFIRM_POSITIVE.has(w) || CONFIRM_FILLER.has(w));
}

/** "dogru degil", "yanlis adres": the customer rejects the address shown. */
export function isAddressRejectReply(raw: string): boolean {
  const ws = words(raw);
  if (ws.length === 0 || ws.length > 4) return false;
  return ws.includes('degil') || ws.some((w) => w.startsWith('yanlis'));
}

// ==================== YES / NO GUARDS ====================
// Same rules as SuperPersonel (27.09, shared rule set B1–B5). matchesKeyword
// folds Turkish letters and matches at a word start, so CONFIRM 'dogru',
// 'super', 'guzel' also hit "doğru değil", "süper ama istemiyorum",
// "güzeldi" and CANCEL 'sil' hit "Şile": a no became a yes (address, save,
// CAMPAIGN CONSENT) and a typed address cancelled the order.

// Whole words (and "yanlis*") that turn a reply into a no, whatever else it says.
// Not "yok": "sorun yok" is a yes.
const NEGATION_WORDS = new Set([
  'hayir', 'degil', 'degildir', 'olmaz', 'olmadi', 'istemem', 'istemiyorum', 'istemiyoruz', 'istemeyiz',
  // English (28.11 copy-env run: English customers' "no" / "not" / "don't")
  // ("not" is left out: in Turkish it is "a note" — "evet doğru, not: kapıcıya")
  'nope', 'dont', 'don', 'wrong',
]);

/** A refusal word at index i. English "no" counts unless it is a house number ("No 5", "no:12"). */
function isNegationAt(ws: string[], i: number): boolean {
  const w = ws[i];
  if (NEGATION_WORDS.has(w) || w.startsWith('yanlis')) return true;
  return w === 'no' && !/^\d/.test(ws[i + 1] ?? '');
}

/** "dogru degil", "hayir", "yanlis adres", "istemiyorum", "no", "not this": never a yes to the step's question. */
export function hasNegation(raw: string): boolean {
  const ws = words(raw);
  return ws.some((_, i) => isNegationAt(ws, i));
}

// "Kampanyalarimizdan ... haberdar olmak ister misiniz?" — only a plain yes is consent.
const CONSENT_YES = new Set([
  'evet', 'evt', 'isterim', 'istiyorum', 'istiyoruz', 'olur', 'onayla', 'onayliyorum', 'onaylarim', 'kabul',
  'tabi', 'tabii', 'tabiki', 'kesinlikle',
]);
const CONSENT_FILLER = new Set([
  'tamam', 'ok', 'okey', 'olsun', 'ki', 'lutfen', 'ederim', 'ediyorum', 'ediyoruz', 'tesekkurler', 'tesekkur',
  'sagol', 'sagolun', 'abi', 'abla', 'hocam', 'efendim',
]);

/**
 * An explicit yes to the campaign opt-in question: "evet", "Evet, istiyorum",
 * "isterim", "kabul ediyorum", "tabii ki". At most 4 words, every word from the
 * lists above — so a compliment right after the survey ("Süper, teşekkürler",
 * "yemekler çok güzeldi"), a refusal ("süper ama istemiyorum", "hiç güzel
 * değil") or a lone "tamam" is never recorded as consent.
 */
export function isExplicitConsentReply(raw: string): boolean {
  const ws = words(raw);
  if (ws.length === 0 || ws.length > 4 || /\d/.test(raw)) return false;
  return ws.some((w) => CONSENT_YES.has(w)) && ws.every((w) => CONSENT_YES.has(w) || CONSENT_FILLER.has(w));
}

// The delete verb "sil" and its request forms — whole words only.
const DELETE_VERB =
  /^sil(?:in|iniz|insin|sene|senize|sin|elim|eyim|er|ermisin|ermisiniz|ebilir|ebilirmisin|ebilirmisiniz|ebilirsin|ebilirsiniz|mek|meniz|menizi|mesini|inmesini|iver|iverin)?$/;

/**
 * "sil", "hepsini silin", "silebilir misin": the delete verb. Not a word that
 * merely starts with "sil" — "Şile" (folded: sile), "Silivri", "Silifke",
 * "şilte", "Şili", "Silahtar Sok." are addresses and things, not a cancel.
 */
export function hasDeleteVerb(raw: string): boolean {
  return words(raw).some((w) => DELETE_VERB.test(w));
}

const DONE_FILLER = new Set(['tamam', 'evet', 'lutfen', 'tesekkurler', 'tesekkur', 'ederim', 'olur', 'peki', 'abi', 'hocam', 'simdilik', 'o', 'zaman',
  'ok', 'okay', 'yes', 'thanks', 'thank', 'you', 'please', 'pls', 'thx', 'for', 'now', 'so']);
const DONE_PHRASES = new Set([
  'baska bir sey istemiyorum', 'baska sey istemiyorum', 'baska istemiyorum', 'baska bir sey yok', 'baska yok',
  'bu kadar', 'bu kadar yeter', 'bu kadar yeterli', 'sadece bu', 'sadece bu kadar', 'sadece bunlar', 'hepsi bu',
  'hepsi bu kadar', 'bu yeterli', 'yeterli', 'bunlar yeterli', 'bunlar', 'bu kadari yeter', 'baska bir sey almayacagim',
  // English ("THATS IT" stayed at the summary, 28.11 copy-env run)
  'thats it', 'that s it', 'thats all', 'that s all', 'that is all', 'that is it', 'nothing else', 'nothing more',
  'thats everything', 'that s everything', 'all good', 'done', 'im done', 'i m done', 'no more',
]);

/** "tamam baska bir sey istemiyorum", "sadece bu kadar": the customer is done ordering (show the summary). */
export function isOrderDonePhrase(raw: string): boolean {
  const ws = words(raw);
  let s = 0;
  let e = ws.length;
  while (s < e && DONE_FILLER.has(ws[s])) s++;
  while (e > s && DONE_FILLER.has(ws[e - 1])) e--;
  if (s >= e) return false;
  return DONE_PHRASES.has(ws.slice(s, e).join(' '));
}

// ==================== STEP ANSWERS (parity audit, 27.09) ====================
// Same rules in OtOrder AI and SuperPersonel: a step's typed answer is read
// the same way in both products, and a "no" never selects anything.

// Word starts of a plain yes (the flow's CONFIRM keywords, word start) and the
// politeness that may stand next to them.
const CONFIRM_REPLY_STARTS = [
  'evet', 'onayl', 'tamam', 'olsun', 'olur', 'harika', 'super', 'guzel', 'iyi', 'mukemmel', 'dogru', 'aynen',
  'kesinlikle',
];
// English yes words — whole words only ("süre" folds to "sure", "yeşil" to "yesil").
const CONFIRM_REPLY_EN = new Set(['yes', 'yeah', 'yep', 'yup', 'confirm', 'confirmed', 'approve', 'approved', 'correct', 'ok', 'okay', 'perfect', 'great', 'alright']);
const CONFIRM_REPLY_FILLER = new Set([
  'ok', 'okey', 'peki', 'o', 'zaman', 'boyle', 'oyle', 'bu', 'sekilde', 'kalsin', 'lutfen', 'tesekkurler',
  'tesekkur', 'ederim', 'ederiz', 'sagol', 'sagolun', 'abi', 'abim', 'abicim', 'abla', 'hocam', 'kardesim', 'kanka',
  'reis', 'usta', 'efendim', 'ya', 'cok', 'gayet', 'simdilik',
  'hepsi', 'her', 'sey', 'devam', 'edelim', 'edin', 'gonder', 'gonderin', 'yolla', 'yollayin', 'siparis',
  'siparisi', 'siparisim', 'siparisimi',
  // English fillers
  'please', 'pls', 'plz', 'thanks', 'thank', 'you', 'it', 'go', 'ahead', 'that', 'is', 's', 'all', 'looks', 'good',
  'the', 'order', 'my', 'right', 'now', 'just', 'do', 'fine', 'i', 'we', 'its', 'thats', 'this', 'one',
  'cool', 'k', 'kk', 'okie', 'great', 'perfect', 'awesome', 'nice',
]);

/**
 * "tamam", "tamamdır", "tamam olsun", "evet onaylıyorum", "süper teşekkürler":
 * a plain yes with nothing else in it — the ORDER_COLLECTING shortcut to the
 * cart for Onayla and the "ekleme kaydedildi" acknowledgement. Any other word
 * makes it an order line for the NLU: a wish ("acısız olsun", "iyi pişmiş
 * olsun", "sadece peynir olsun", "tamam soğan olmasın"), a product ("kola
 * olsun") or a quantity. Those used to be taken as the yes and the request
 * was lost.
 */
export function isPlainConfirmReply(raw: string): boolean {
  const ws = words(raw);
  if (ws.length === 0 || ws.length > 6 || /\d/.test(raw)) return false;
  const isYes = (w: string) => CONFIRM_REPLY_EN.has(w) || CONFIRM_REPLY_STARTS.some((s) => w.startsWith(s));
  return ws.some(isYes) && ws.every((w) => isYes(w) || CONFIRM_REPLY_FILLER.has(w));
}

/**
 * The words after the last "no" word, folded and joined ("paket istemiyorum
 * gel al" → "gel al", "nakit değil kartla" → "kartla", "gel al istemiyorum" →
 * ""); null when the text has no "no" word. A step choice (delivery type,
 * payment method) is read only from what follows the refusal: "X değil Y"
 * chooses Y, "X istemiyorum" chooses nothing. "nakit istemiyorum" used to
 * place a CASH order and "gel al istemiyorum" chose Gel Al.
 */
export function textAfterNegation(raw: string): string | null {
  const ws = words(raw);
  let last = -1;
  ws.forEach((_, i) => {
    if (isNegationAt(ws, i)) last = i;
  });
  return last < 0 ? null : ws.slice(last + 1).join(' ');
}

const PAY_PLACE = ['kapida', 'kasada', 'door'];

/**
 * The part of a payment-step reply that chooses the method, folded: the words
 * after the last "no" word (textAfterNegation), plus "kapıda" when only the
 * method before it was refused ("kapıda nakit değil kartla" → card at the
 * door; "kapıda değil, kartla" / "kapıda ödeme istemiyorum kartla" refuse the
 * place itself). Empty when nothing is chosen ("nakit istemiyorum") and for
 * "menü kartı(nı)" — asking for the menu card is no card payment.
 */
export function paymentChoiceText(raw: string): string {
  const ws = words(raw);
  if (ws.some((w) => w.startsWith('menu'))) return '';
  let last = -1;
  ws.forEach((_, i) => {
    if (isNegationAt(ws, i)) last = i;
  });
  if (last < 0) return ws.join(' ');
  const tail = ws.slice(last + 1);
  if (tail.length === 0) return '';
  const isPlace = (w: string) => PAY_PLACE.some((p) => w.startsWith(p));
  let refused = last - 1; // the word the "no" refers to, skipping "ödeme / ödemek"
  while (refused >= 0 && ws[refused].startsWith('odem')) refused--;
  const placeKept = ws.slice(0, last).some((w, i) => isPlace(w) && i !== refused);
  return (placeKept && !tail.some(isPlace) ? ['kapida', ...tail] : tail).join(' ');
}

/** "eklemeyin", "hayır ekleme", "eklemesin": the negated verb "ekle" — never an accept. */
export function hasNegatedAddVerb(raw: string): boolean {
  return words(raw).some((w) => w === 'ekleme' || w.startsWith('eklemey') || w === 'eklemesin');
}

// "Kampanyalarimizdan haberdar olmak ister misiniz?" — a plain no.
const REFUSAL_NO = new Set(['hayir', 'hayr', 'yok', 'istemem', 'istemiyorum', 'istemiyoruz', 'istemeyiz', 'kalsin']);
const REFUSAL_FILLER = new Set([...CONSENT_FILLER, 'gerek', 'simdilik', 'hic', 'ben', 'biz']);

/**
 * A plain no to the campaign question ("hayır", "hayır teşekkürler", "yok
 * sağol", "gerek yok"): recorded as an opt-out. At most 4 words from the lists,
 * so a comment ("hiç güzel değil") is still neither a yes nor a no.
 */
export function isExplicitRefusalReply(raw: string): boolean {
  const ws = words(raw);
  if (ws.length === 0 || ws.length > 4 || /\d/.test(raw)) return false;
  return ws.some((w) => REFUSAL_NO.has(w)) && ws.every((w) => REFUSAL_NO.has(w) || REFUSAL_FILLER.has(w));
}

const SAVE_YES = new Set([
  'kaydet', 'kaydedin', 'kaydedelim', 'kaydetsene', 'kaydediver', 'kaydeder', 'kaydedermisin', 'kaydedermisiniz',
  'kaydedebilir', 'kaydedebilirsin', 'kaydedebilirsiniz', 'kaydedebilirmisin', 'kaydedebilirmisiniz',
]);

/**
 * The verb of "Bu adresi kaydetmek ister misiniz?" typed as the answer:
 * "kaydet" / "kaydedin" → yes, "kaydetme" / "kaydetmeyin" → no. "kaydetmek"
 * alone is neither.
 */
export function saveVerbReply(raw: string): 'yes' | 'no' | null {
  const ws = words(raw);
  if (ws.some((w) => w === 'kaydetme' || w.startsWith('kaydetmey') || w === 'kaydetmesin')) return 'no';
  return ws.some((w) => SAVE_YES.has(w)) ? 'yes' : null;
}

// Leading words of "evet ama daire 5" / "Tamam, B blok" that are not address.
const ADDRESS_ACK_LEAD = new Set(['evet', 'evt', 'tamam', 'tamamdir', 'ok', 'okey', 'ama', 'fakat', 'ancak', 'yalniz', 'ayrica']);
// Only as "dogru ama ..." / "aynen, ...": "Doğru Sokak 12" is a street.
const ADDRESS_ACK_BEFORE_BUT = new Set(['dogru', 'aynen', 'super', 'guzel', 'harika']);
const ADDRESS_BUT = new Set(['ama', 'fakat', 'ancak', 'yalniz']);

/**
 * The address detail of a free-text reply to "Bu adres doğru mu?", without
 * the leading yes / but words, in the customer's spelling: "evet ama daire 5"
 * → "daire 5", "Tamam, B blok" → "B blok", "Doğru Sokak 12" unchanged.
 */
export function stripAddressAck(raw: string): string {
  const tokens = (raw || '').trim().split(/\s+/).filter(Boolean);
  const bare = (t: string) => words(t).join(' ');
  let i = 0;
  while (i < tokens.length) {
    const w = bare(tokens[i]);
    if (!w || ADDRESS_ACK_LEAD.has(w)) {
      i++;
      continue;
    }
    if (ADDRESS_ACK_BEFORE_BUT.has(w) && (/[,.;:!]$/.test(tokens[i]) || ADDRESS_BUT.has(bare(tokens[i + 1] || '')))) {
      i++;
      continue;
    }
    break;
  }
  return tokens.slice(i).join(' ');
}

/**
 * A complete address of its own — a street word plus a number or detail
 * ("Güzelyalı mah 12. sok no 5", "Doğrular sok no 4"). Typed while another
 * address waits for confirmation it REPLACES that address; a detail ("daire
 * 5", "Süperkent sitesi A blok") extends it instead.
 */
export function isStandaloneAddress(raw: string): boolean {
  const ws = words(raw);
  const street = ws.some((w) => STREET_EXACT.has(w) || STREET_PREFIX.some((p) => w.startsWith(p)));
  return street && classifyAddressText(raw).kind === 'full';
}

// ==================== UNDO ====================

const UNDO_EXCLUDE_EXACT = ['km', 'mah', 'cad', 'pin', 'yer', 'yere', 'yeri', 'yerde', 'yerden'];
const UNDO_EXCLUDE_PREFIX = [
  'konum',
  'adres',
  'bolge',
  'mesafe',
  'sokak',
  'mahalle',
  'cadde',
  'apartman',
  'daire',
  'site',
  'nakit',
  'kart',
  'iban',
  'link',
  'pini',
  // "yanlis yere dustu", "yanlis yer gosteriyor" is about the pin, not the cart
  'gosteri',
  'dustu',
  'dusmus',
  'harita',
  'lokasyon',
];
const UNDO_PHRASES = [
  'geri al',
  'undo',
  'yanlis oldu',
  'yanlis eklen',
  'yanlis ekledi',
  'yanlis anla',
  'onu cikar',
  'onu kaldir',
  'onu sil',
  'bunu cikar',
  'bunu kaldir',
  'bunu sil',
  'sonuncuyu',
  'son ekleneni',
  'ekledigini',
  'eklediginizi',
  'ekleneni',
  'fazladan eklen',
  'ben onu demedim',
  'oyle bir sey demedim',
  'ben bunu istemedim',
];
const UNDO_WORDS = ['istemedim', 'eklemedim', 'eklemeyin', 'eklemediniz', 'demedim', 'hatali'];

/**
 * "Undo the last cart change" intent ("yanlis oldu", "geri al", "onu sil").
 *   'undo' → always an undo request
 *   'soft' → a bare "istemiyorum" / "vazgectim": an undo ONLY right after a
 *            change, otherwise the caller's normal full-cancel path applies
 * Location / address / payment wording ("konum yanlis") is never a cart undo,
 * and a bare "iptal" is always a full cancel (null).
 */
export function isUndoLastChangeIntent(raw: string): 'undo' | 'soft' | null {
  const ws = words(raw);
  if (ws.length === 0 || ws.length > 8) return null;
  if (
    ws.some(
      (w) => UNDO_EXCLUDE_EXACT.includes(w) || UNDO_EXCLUDE_PREFIX.some((p) => w.startsWith(p))
    )
  ) {
    return null;
  }
  const joined = ` ${ws.join(' ')} `;
  if (UNDO_PHRASES.some((p) => joined.includes(` ${p}`))) return 'undo';
  if (ws.some((w) => w.startsWith('yanlis') || UNDO_WORDS.some((u) => w === u || w.startsWith(u))))
    return 'undo';
  if (ws.length <= 3 && ws.some((w) => ['istemiyorum', 'istemem', 'vazgectim'].includes(w)))
    return 'soft';
  return null;
}


// ==================== MENU REQUEST ====================

// Menu-request contract (27.09): the ONLY words that may stand next to the head
// word. Anything else — a product ("pizza menu"), an address ("Listeli Sok."),
// an order ("menuden adana istiyorum") — makes the text something other than a
// plain "show me the menu". Verbs are whole words, never stems.
const MENU_REQUEST_VERBS = new Set([
  'goster', 'gosterir', 'gosterin', 'gosterirmisin', 'gosterirmisiniz', 'gostersene', 'gostersenize',
  'gosterebilir', 'gosterebilirmisin', 'gosterebilirmisiniz', 'gonder', 'gonderir', 'gonderin',
  'gonderirmisin', 'gonderirmisiniz', 'gondersene', 'gondersenize', 'gonderebilir', 'gonderebilirmisin',
  'gonderebilirmisiniz', 'at', 'atar', 'atin', 'atsana', 'atsaniza', 'atarmisin', 'atarmisiniz', 'atabilir',
  'atabilirmisin', 'atabilirmisiniz', 'ativer', 'yolla', 'yollar', 'yollayin', 'yollasana', 'yollarmisin',
  'yollarmisiniz', 'yollayabilir', 'yollayabilirmisin', 'yollayabilirmisiniz', 'paylas', 'paylasir',
  'paylasin', 'paylasirmisin', 'paylasirmisiniz', 'paylasabilir', 'paylasabilirmisin', 'paylasabilirmisiniz',
  'gor', 'gorebilir', 'gorebilirim', 'gorebilirmiyim', 'gorebilirmiyiz', 'gorelim', 'goreyim', 'gormek',
  'bak', 'bakabilir', 'bakabilirim', 'bakabilirmiyim', 'bakabilirmiyiz', 'bakmak', 'bakiyim', 'alabilir',
  'alabilirmiyim', 'alabilirmiyiz', 'verir', 'verirmisin', 'verirmisiniz', 'verebilir', 'verebilirmisin',
  'verebilirmisiniz', 'yazar', 'yazarmisin', 'yazarmisiniz', 'ilet', 'iletir', 'iletirmisin', 'iletirmisiniz',
  'ogrenebilir', 'ogrenebilirmiyim',
]);
const MENU_REQUEST_FILLERS = new Set([
  // question / courtesy / thanks
  'mi', 'mu', 'misin', 'misiniz', 'musun', 'musunuz', 'miyim', 'miyiz', 'var', 'varmi', 'acaba', 'lutfen',
  'rica', 'ederim', 'ederiz', 'bakalim', 'bakayim', 'tesekkurler', 'tesekkur', 'sagol', 'sagolun',
  // address / greeting ("iyi" is below: only as "iyi gunler / aksamlar / geceler")
  'hocam', 'abi', 'abla', 'kardesim', 'reis', 'kral', 'usta', 'efendim', 'merhaba', 'merhabalar', 'selam',
  'selamlar', 'slm', 'mrb', 'sa', 'selamun', 'aleykum', 'gunaydin', 'gunler', 'aksamlar', 'geceler', 'kolay',
  'gelsin',
  // pronoun / adjective / adverb
  'bana', 'bize', 'sizin', 'sizde', 'sizden', 'guncel', 'yeni', 'tum', 'butun', 'tam', 'nedir', 'ne',
  'neler', 'nerede', 'nereden', 'nerde', 'nerden', 'nasil', 'bugun', 'simdi', 'hemen',
  ...MENU_REQUEST_VERBS,
]);
// Filler only in front of the head: "tamam menuyu goster" asks for it, "menu tamam" / "fiyatlar tamam" judges it.
const MENU_REQUEST_ACK = new Set(['tamam', 'ok', 'okey', 'peki', 'evet']);
// "iyi" only as a greeting ("iyi aksamlar"); "menu iyi" is a comment.
const MENU_REQUEST_GOOD_TIMES = new Set(['gunler', 'aksamlar', 'geceler']);
// Filler only next to a request verb ("bi menu atar misin", "menuyu tekrar atar misin");
// "bir menu" / "yine menu" are orders. "daha" only in "bir daha".
const MENU_REQUEST_WITH_VERB = new Set(['bir', 'bi', 'tekrar', 'yine']);

/**
 * The purpose phrase "sipariş için" / "sipariş vermek için" in front of the head
 * ("Sipariş için menü alabilir miyim", High Five 13.11 — answered with a category
 * list instead of the menu). Only before the head and only as the whole phrase:
 * "menü siparişi" and "siparişim" stay something else.
 */
function isOrderPurposeWord(ws: string[], i: number, firstHead: number): boolean {
  if (i >= firstHead) return false;
  const w = ws[i];
  if (w === 'siparis') return ws[i + 1] === 'icin' || (ws[i + 1] === 'vermek' && ws[i + 2] === 'icin');
  if (w === 'vermek') return ws[i - 1] === 'siparis' && ws[i + 1] === 'icin';
  if (w === 'icin') return ws[i - 1] === 'siparis' || (ws[i - 1] === 'vermek' && ws[i - 2] === 'siparis');
  return false;
}
// Filler only next to a see/look verb ("menuyu gormek istiyorum"), a price list
// ("fiyat listesi istiyorum") or "your menu" ("menunuzu istiyorum"): none of those
// can be ordered. "menu istiyorum" / "menuyu istiyorum" may be an order (a "... Menu").
const MENU_REQUEST_WANT = new Set(['istiyorum', 'isterim', 'istiyoruz']);
// "menü kartı / kartını / kartınızı" right after the head is the menu itself
// ("menü kartını atar mısınız"). At the payment step its 'kart' used to start
// an ONLINE CARD PAYMENT.
const MENU_CARD_WORDS = new Set(['kart', 'karti', 'kartini', 'kartiniz', 'kartinizi']);

/**
 * A word naming the restaurant's menu. Not "menum/menumu" (my order: "menum
 * nerede") and not "menulu/menusuz" (a product option).
 */
function isMenuHeadWord(w: string): boolean {
  return w.startsWith('menu') && !/^menu(m|lu|suz)/.test(w);
}

/** Head words and whether a request verb is present, or null when the text is not a menu request. */
function parseMenuRequest(raw: string): { heads: string[]; verb: boolean } | null {
  const ws = foldTr(raw)
    .replace(/['‘’`´ʼ]/g, '') // apostrophes are deleted: "menü'yü" → menuyu
    .replace(/[^\p{L}\p{N}\s]/gu, ' ') // other punctuation separates: "Merhaba,menüyü" → merhaba menuyu
    .split(/\s+/)
    .filter(Boolean);
  if (ws.length === 0 || ws.length > 8) return null;
  if (ws.some((w) => /\d/.test(w))) return null;

  const head = new Set<number>();
  let notOrderable = false; // a price list or "your menu"
  ws.forEach((w, i) => {
    if (isMenuHeadWord(w) || w.startsWith('fiyatlar')) head.add(i);
    if (w.startsWith('menunuz')) notOrderable = true;
    if (w === 'neler' && ws[i + 1] === 'var') {
      head.add(i);
      head.add(i + 1);
    }
    if (w === 'fiyat' && (ws[i + 1] || '').startsWith('liste')) {
      head.add(i);
      head.add(i + 1);
      notOrderable = true;
    }
  });
  if (head.size === 0) return null;
  const firstHead = Math.min(...head);

  const verbs = ws.filter((w) => MENU_REQUEST_VERBS.has(w));
  const seeVerb = verbs.some((w) => w.startsWith('gor') || w.startsWith('bak'));
  const cardWord = (w: string, i: number) => MENU_CARD_WORDS.has(w) && i > 0 && isMenuHeadWord(ws[i - 1]);
  const ok = ws.every(
    (w, i) =>
      head.has(i) ||
      MENU_REQUEST_FILLERS.has(w) ||
      cardWord(w, i) ||
      (MENU_REQUEST_ACK.has(w) && i < firstHead) ||
      isOrderPurposeWord(ws, i, firstHead) ||
      (w === 'iyi' && MENU_REQUEST_GOOD_TIMES.has(ws[i + 1])) ||
      (MENU_REQUEST_WITH_VERB.has(w) && verbs.length > 0) ||
      (w === 'daha' && (ws[i - 1] === 'bir' || ws[i - 1] === 'bi') && verbs.length > 0) ||
      (MENU_REQUEST_WANT.has(w) && (seeVerb || notOrderable))
  );
  // "menü kartı" asks for the card: never the bare answer "menü" to a "... Menü mü?" question
  const explicit = verbs.length > 0 || ws.some(cardWord);
  return ok ? { heads: [...head].map((i) => ws[i]), verb: explicit } : null;
}

/**
 * A plain "show me the menu" request ("menü", "menüyü görebilir miyim",
 * "neler var", "fiyat listesi"), answered in EVERY conversation state.
 *
 * Strict on purpose: the old MENU_KEYWORDS test (menu/fiyat/liste prefix, <= 3
 * words) turned "2'li pizza menü", "pizza menü" and "fiyatı ne" into a menu
 * dump, while the phase handlers swallowed the real requests as a survey
 * comment, an address or a yes (SuperPersonel 22–24.09: 9 of 13 lost).
 *   - apostrophes are deleted, any other punctuation separates words
 *   - no digit, at most 8 words
 *   - a head: a word starting "menu" (not "menum", "menulu", "menusuz"),
 *     "neler var", "fiyat liste*" or a word starting "fiyatlar" (a single
 *     "fiyat"/"fiyati" is a product price question)
 *   - every other word from the filler lists above
 */
export function isMenuRequest(raw: string): boolean {
  return parseMenuRequest(raw) !== null;
}

/**
 * A menu request that can also be the ANSWER to a question offering a "...
 * Menü" product ("Döner olarak hangisini istersiniz: Dürüm mü, Menü mü?" →
 * "menü"): no request verb, and the head is the word alone ("menu", "menuyu",
 * "menusu") — not "menunuz", "menude neler var" or a price list. The flow
 * decides with the question it asked last.
 */
export function isBareMenuMention(raw: string): boolean {
  const p = parseMenuRequest(raw);
  return !!p && !p.verb && p.heads.every((h) => h === 'menu' || h === 'menuyu' || h === 'menusu');
}

// ==================== HUMAN REQUEST (owner decision 28.11) ====================

// "mudur" alone is the question particle "-mudur" folded ("Kola soğuk mudur?"):
// only the inflected forms count. Case endings only (review 28.11):
// "yetkiliyle", "temsilciye"; never "sorumluluk", "temsilcilik", "operatörüm"
// (an operator is counted only with a connect / talk verb, below).
// STRONG: asks for a person by itself (with a request verb, or alone).
const HUMAN_STRONG_TR = /\b(yetkili(ye|yle|le|yi|niz|nize|nizle|lerle|lerden|den)?|yetkili biri\w*|temsilci(ye|yle|le|yi|niz|nizle|den)?|mudurle|mudure|mudur (bey|hanim)\w*|mudurunuz|mudurunuzle|mudurunuze|muduru|muduruyle|sorumlu(ya|yla|su|suyla|nuz|nuzla)?|canli destek|musteri hizmetler\w*|biri(yle|siyle) (gorus|konus)\w*|telefonla (gorus|konus)\w*|beni arayin|beni arasin|beni arar misiniz|beni arayabilir misiniz)\b/;
// WEAK (review 29.11 A2): a person only with a TALK verb — "insan gibi pişmiş
// 2 lahmacun", "2 insan için menü", "insan başı", "personel menü istiyorum",
// "personeliniz çok ilgiliydi", "sen insan mısın" are not requests;
// "insanla konuşmak istiyorum", "personelinizle görüşmek istiyorum" are.
const HUMAN_WEAK_TR = /\b(insan|insanla|insana|insani|insanin|insanlarla|bir insan|personel(le|e|iniz|inizle|inize)?|gercek (bir )?(kisi|insan)\w*|bot degil\w*)\b/;
const HUMAN_TALK_VERB = /\b(gorus\w*|konus\w*|bagla\w*|aktar\w*|yonlendir\w*)\b/;
const HUMAN_REQUEST_VERB = /\b(ister|istiyorum|istiyoruz|isterim|lazim|verin|yazsin|ilgilensin|ara|arayin|arasin|arar misiniz)\b/;
// "patron" alone is a menu name ("Patron burger istiyorum", "1 patron kebap
// verin", "patron dürüm lazım" — review 29.11 third, ORTA-1): only an inflected
// form with a talk / request verb ("patronla görüşmek istiyorum", "patronunuzu
// verin", "patrona bağlayın").
const PATRON_REQUEST = /\bpatron(la|a|u|unuz|unuzla|unuzu|unuza|uyla|unla)\b/;
/** Words that may stand next to a bare request word ("evet yetkili", "temsilci lütfen", "canlı destek hemen"). */
const HUMAN_FILLER = new Set(['lutfen', 'acil', 'hemen', 'bir', 'biri', 'ile', 'evet', 'ya', 'abi', 'hocam', 'merhaba', 'selam', 'simdi', 'rica', 'ederim', 'bana', 'var', 'mi', 'yok', 'mu', 'please', 'now', 'hi', 'hello']);
const OPERATOR_REQUEST = /\boperator(e|le|la|u|un)?\b.*\b(bagla\w*|aktar\w*|konus\w*|gorus\w*|yonlendir\w*)|\b(bagla\w*|aktar\w*) .*\boperator/;
// "manager" alone is a menu name ("Manager menü", "I want a manager pizza"):
// only "talk to the manager", "a manager please", "manager" as the whole message
// ("is there a manager?" as the whole message too — like "yetkili var mı").
const HUMAN_REQUEST_EN = /\b(real person|real human|supervisor|representative|human agent|live agent|staff member|(talk|speak) (to|with) (someone|somebody|a person|a human|a real person|staff|the owner|the manager|a manager|your manager|an employee)|call me( back)?|ring me|phone me|give me a call|customer service|live support|connect me( to (someone|somebody|a person|staff|the owner|a manager|a human))?|transfer me|put me through|(give|get) (me|us) (a|an|some|the) (person|human|employee|manager)|someone real|need to talk to the owner|(talk|speak) (to|with) (a |an |the |your )?(human|agent|live agent)|(need|want) (a |an )?(real )?human|(need|want|get) (some )?help from (a |an |some )?(real )?(person|human|someone|somebody|staff|manager|employee))\b|^ (an? |live |human )?agent( please| pls| now)? $|^ (a |the |your )?(real )?(human|manager|person)( please| now)? $|\b(want|need) (a|the|your) manager( please| now)? $|\bis there (a |an |any )?(manager|supervisor|human|real person|someone)( i can (talk|speak) (to|with))?( here)? $/;

/** Every word but the request words is filler ("evet yetkili", "canlı destek lütfen"). */
function onlyHumanWordAndFiller(t: string, word: RegExp): boolean {
  const rest = t.replace(new RegExp(word.source, 'g'), ' ').trim().split(/\s+/).filter(Boolean);
  return rest.every((w) => HUMAN_FILLER.has(w));
}

const WITHDRAW_WHO = '(yetkili\\w*|insan\\w*|temsilci\\w*|mudur\\w*|personel\\w*|aramaniz\\w*|someone|somebody|staff|manager|person|human)';
const WITHDRAW_WORD = '(gerek (yok|kalmadi)|vazgectim|bosver\\w*|istemiyorum|never ?mind|no need|not needed|dont need|don t need|forget it|cancel)';
const WITHDRAW_GAP = '((gorus\\w*|konus\\w*|bagla\\w*|aktar\\w*|ile|de|da|artik|bir|biri\\w*|for|a|an|the|to|with|any|your|talk|speak|i|we|anymore) )*';
const WITHDRAW_PERSON = new RegExp(`\\b${WITHDRAW_WHO} ${WITHDRAW_GAP}${WITHDRAW_WORD}\\b|\\b${WITHDRAW_WORD} ${WITHDRAW_GAP}${WITHDRAW_WHO}\\b`);

/**
 * The customer withdraws a request for a person: "boşver gerek kalmadı",
 * "tamam yetkiliye gerek yok", "never mind", "no need anymore".
 */
export function isHumanRequestWithdrawn(raw: string, opts: { bare?: boolean } = {}): boolean {
  const t = foldTr(raw).replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  // Only a bare withdrawal ("boşver", "tamam gerek kalmadı", "never mind") or one
  // that names the person ("yetkiliye gerek yok", "no need for staff"); "soğana
  // gerek yok", "kolayı vazgeçtim", "it's fine, add a cola" are about the order
  // (review 28.11).
  if (COURIER_CALL.test(` ${t} `)) return false;
  // bare: only withdrawal / filler words ("tamam boşver gerek kalmadı", "never mind thanks")
  const FILL = new Set(['tamam', 'ok', 'okay', 'peki', 'yok', 'artik', 'anymore', 'thanks', 'thank', 'you', 'tesekkurler', 'sagol', 'ya', 'abi',
    'bosver', 'bosverin', 'gerek', 'kalmadi', 'vazgectim', 'ihtiyac', 'never', 'mind', 'nevermind', 'no', 'need', 'not', 'needed', 'its', 'it', 's', 'fine', 'all', 'good', 'forget']);
  const ws = t.split(' ').filter(Boolean);
  const bare = ws.length > 0 && ws.length <= 8 && ws.every((w) => FILL.has(w)) &&
    /\b(bosver\w*|gerek kalmadi|gerek yok|vazgectim|ihtiyac kalmadi|never ?mind|no need|not needed|its fine|it s fine|all good|forget it)\b/.test(t);
  // `bare: false` (review 29.11 A9): a bare "gerek yok" may answer another
  // question (an upsell, a sauce) — only a withdrawal that names the person.
  // Aimed AT the person (review 29.11 third, DÜŞÜK-9): "yetkiliye gerek yok",
  // "yetkiliyle görüşmek istemiyorum", "no need for a manager" — the person and
  // the withdrawal side by side, only talk verbs / small words between. "personel
  // menü istemiyorum" declines a menu, not the request.
  return (opts.bare !== false && bare) || WITHDRAW_PERSON.test(` ${t} `);
}

/**
 * "kapıya gelince beni arayın", "zili çalmayın beni arayın", "site girişinde
 * beni arayın", "kuryeniz beni arasın", "call me when you arrive": a delivery
 * note, not a request for a person (review 29.11 A1: door / bell / courier /
 * delivery / site / entrance context).
 */
const COURIER_CALL = /\b(gelince|gelirken|gelmeden|geldiginde|kapi\w*|kurye\w*|zil\w*|teslimat\w*|site\w*|giris\w*|apartman\w*|bina\w*|inerim|inecegim|yaklas\w*|varinca|aramadan|adres\w*|bebek|when you (arrive|get here|are here)|on arrival|before you (come|arrive)|at the door|outside|doorbell|courier|driver|rider|gate|entrance|lobby|building|apartment|downstairs|come down|deliver\w*|bell|door\w*|knock\w*|arriv\w*|nearby|close by|get here|almost here|on (the|your) way|baby)\b/;
/** "beni arayın", "arasın", "call me", "ring me": counts as a request only outside a delivery context. */
const CALL_ME = /\b(call me( back)?|ring me|phone me|give me a (call|ring)|beni ara\w*|arayin|arasin|arar misiniz)\b/g;

function foldHumanText(raw: string): string {
  return ` ${foldTr(raw).replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
}

/**
 * "Yanlış adres yazdım, beni arayın", "adresim eksik, arar mısınız", "I gave
 * the wrong address, call me": a call back to fix the address is a request for
 * a person, not a delivery note — the customer cannot fix a sent order alone
 * (review 29.11 third, DÜŞÜK-8). The address word then gives no delivery context.
 */
const WRONG_ADDRESS = /\b(yanlis|hatali|eksik) adres\w*|\badres\w* (yanlis|hatali|eksik|degis\w*|duzelt\w*)|\b(wrong|incorrect|incomplete) address\b|\baddress (is |was )?(wrong|incorrect|incomplete)\b/g;

/** The call-me words of a delivery note are dropped; whatever else the message asks still counts. */
function withoutCourierCall(t: string): string {
  if (!COURIER_CALL.test(t.replace(WRONG_ADDRESS, ' '))) return t;
  return ` ${t.replace(CALL_ME, ' ').replace(/\s+/g, ' ').trim()} `;
}

/**
 * "yetkiliyle görüşmek istiyorum", "temsilci", "canlı destek", "real person",
 * "can I speak to a manager": the customer asks for a person. A question
 * about the restaurant's staff is not ("personel kaç kişi", "personeliniz çok
 * ilgili"), nor a courier instruction ("kapıya gelince beni arayın") —
 * review 28.11.2026.
 */
export function isHumanRequest(raw: string): boolean {
  return humanRequestIn(withoutCourierCall(foldHumanText(raw)));
}

/**
 * At the address, location and payment steps only an EXPLICIT request counts
 * (review 29.11 A1): "yetkiliyle / temsilciyle / müdürünüzle görüşmek
 * istiyorum", "canlı destek", "insanla konuşmak istiyorum". A bare "beni
 * arayın" there is a delivery / payment note ("nakit, beni arayın").
 */
export function isExplicitHumanRequest(raw: string): boolean {
  const t = foldHumanText(raw);
  // "Yanlış adres yazdım, beni arayın" is no address / payment answer either
  if (new RegExp(WRONG_ADDRESS.source).test(t) && humanRequestIn(withoutCourierCall(t))) return true;
  return humanRequestIn(` ${t.replace(CALL_ME, ' ').replace(/\s+/g, ' ').trim()} `);
}

/** Folds one char to one char (Turkish letters to ASCII, lower case): indexes stay valid on the original. */
function foldSameLength(raw: string): string {
  const map: Record<string, string> = { 'ç': 'c', 'ğ': 'g', 'ı': 'i', 'ö': 'o', 'ş': 's', 'ü': 'u', 'â': 'a', 'î': 'i', 'û': 'u' };
  return Array.from(raw)
    .map((c) => {
      const l = c === 'I' ? 'ı' : c === 'İ' ? 'i' : c.toLowerCase();
      const one = l.length === 1 ? l : c;
      return map[one] ?? one;
    })
    .join('');
}

/** Where a request may start inside a clause ("Gül sokak no 5 yetkiliyle görüşmek istiyorum" → at "yetkiliyle"). */
const HUMAN_REQUEST_START = /\b(yetkili|temsilci|mudur|patron|canli destek|musteri hizmet|insan|bir insan|personel|biriyle|birisiyle|telefonla|operator|sorumlu|destek|gercek|bot degil|beni ara|kimse)/g;
const HUMAN_REQUEST_START_EN = /\b(human|real person|real human|manager|supervisor|representative|someone|somebody|customer service|live support|live agent|agent|talk to|talk with|speak to|speak with|connect me|transfer me|put me through|call me|ring me|phone me|give me a call|help from)/g;
// A street / district name is never where a request starts: "Destek sokak",
// "Gerçek Sok.", "İnsan Hakları Cad.", "Yetkili Sokak" (review 29.11 third, DÜŞÜK-6).
const STREET_AFTER = /^\S*(\s+\S+(lari|leri))?\s+(sok|sokak|sokagi|sk|cad|cadde|caddesi|cd|mah|mahalle|mahallesi|mh|bulvar|bulvari|blv|apt|apartman\w*|sitesi)\b/;
/** English words that lead into the request ("Main st 5, I want to | talk to a manager"): not part of the rest. */
const EN_REQUEST_LEAD = new Set(['i', 'we', 'want', 'wanna', 'need', 'would', 'like', 'd', 'to', 'can', 'could', 'may', 'please', 'pls', 'let', 'me', 'you', 'will', 'get', 'give', 'have', 'a', 'an', 'the', 'is', 'there', 'just',
  // the person of "please have a manager | call me"
  'manager', 'human', 'person', 'real', 'staff', 'agent', 'supervisor', 'representative', 'employee']);
const REMAINDER_FILLER = new Set([...HUMAN_FILLER, 'de', 'da', 've', 'ki', 'ayrica', 'iyi', 'gunler', 'aksamlar', 'tamam', 'tesekkurler', 'sagolun', 'acaba', 'also', 'and', 'thanks', 'ok', 'okay']);
// "evet" / "yok" answer the step's question ("evet, yetkiliyle görüşmek
// istiyorum" at the order summary confirms it, like "hayır, …" and "onayla, …"
// already did) — never dropped as filler (DÜŞÜK-6).
REMAINDER_FILLER.delete('evet');
REMAINDER_FILLER.delete('yok');
/** Small words dropped at the END of the kept part ("Gül sokak no 5 daire 2 lütfen bir yetkili ilgilensin" → "… daire 2"). */
const REMAINDER_TAIL = new Set([...REMAINDER_FILLER, 'ama', 'fakat', 'ancak', 'bide',
  // the English lead-in of the request ("Can I talk to a real person", "please have someone call me")
  'a', 'an', 'the', 'to', 'with', 'i', 'we', 'can', 'could', 'may', 'want', 'need', 'would', 'like', 'let', 'me', 'us', 'get', 'have', 'talk', 'speak', 'someone', 'somebody']);
/** Abbreviations whose "." does not end a sentence ("Atatürk Mah. Gerçek Sok. No. 4", "Main St. 5"). */
const NOT_SENTENCE_END = /^(mah|mh|mahl|sok|sk|cad|cd|no|apt|ap|blv|bul|bulv|kat|d|dr|daire|sit|bl|blok|mev|km|prof|doc|op|av|vb|vs|st|ave|rd|blvd|ln|ste|fl|mr|mrs|ms)$/;

function isAnyHumanRequest(c: string): boolean {
  return isHumanRequest(c) || isExplicitHumanRequest(c);
}

/**
 * Where the request starts: the LAST request word whose tail is a request and
 * whose head is not ("Atatürk Mah. Gerçek Sok. No 4 yetkiliyle görüşmek
 * istiyorum" → at "yetkiliyle", not "Gerçek"; "bir yetkili beni arasın" → at
 * "yetkili"; "Main st 5 I want to talk to a manager" → at "manager"). `en`:
 * an English request word, whose English lead-in is dropped too. at -1 when no
 * request word is found.
 */
function humanRequestStart(c: string): { at: number; en: boolean } {
  const f = foldSameLength(c);
  const en = new Set([...f.matchAll(HUMAN_REQUEST_START_EN)].map((m) => m.index ?? 0));
  const starts = [...new Set([...[...f.matchAll(HUMAN_REQUEST_START)].map((m) => m.index ?? 0), ...en])]
    .filter((i) => !STREET_AFTER.test(f.slice(i)))
    .sort((a, b) => a - b);
  for (let k = starts.length - 1; k >= 0; k--) {
    const i = starts[k];
    if (isAnyHumanRequest(c.slice(i)) && !isAnyHumanRequest(c.slice(0, i))) return { at: i, en: en.has(i) };
  }
  return starts.length ? { at: starts[0], en: en.has(starts[0]) } : { at: -1, en: false };
}

/** The kept part without small words at its end ("…, lütfen bir" → "…"; "Main st 5 I want to" → "Main st 5"). */
function trimRemainderTail(part: string, en: boolean): string {
  const ws = part.trim().split(/\s+/).filter(Boolean);
  while (ws.length) {
    const w = foldTr(ws[ws.length - 1]).replace(/[^\p{L}\p{N}]/gu, '');
    if (w && !REMAINDER_TAIL.has(w) && !(en && EN_REQUEST_LEAD.has(w)) && !/^alo+$/.test(w)) break;
    ws.pop();
  }
  return ws.join(' ').replace(/[\s,;:.-]+$/, '');
}

/**
 * The part of a message that is NOT the request for a person (review 29.11
 * A1c, third review DÜŞÜK-6): "Gül sokak no 5, yetkiliyle görüşmek istiyorum"
 * → "Gül sokak no 5", "nakit ve yetkiliyle görüşmek istiyorum" → "nakit",
 * "Yetkiliyle görüşmek istiyorum. Nakit ödeyeceğim" → "Nakit ödeyeceğim",
 * "evet, yetkiliyle görüşmek istiyorum" → "evet", "Main st 5, I want to talk to
 * a manager" → "Main st 5". The original spelling is kept. '' when nothing but
 * the request (and filler) is left.
 */
export function humanRequestRemainder(raw: string): string {
  // a "." ends a sentence unless it follows an abbreviation or a number
  // ("Cad.", "No.", "Mah.", "St.", "2. kat")
  const sentences = raw.replace(/(\S+)\.(?=\s)/g, (all, w: string) => {
    const f = foldTr(w).replace(/[^\p{L}\p{N}]/gu, '');
    return NOT_SENTENCE_END.test(f) || /^\d+$/.test(f) ? all : `${w}\n`;
  });
  const clauses = sentences.split(/[,;!?\n]+|\s+(?:ve|ayrıca|ayrica|and|also)\s+/i).map((c) => c.trim()).filter(Boolean);
  const kept: string[] = [];
  for (const c of clauses) {
    if (!isAnyHumanRequest(c)) {
      kept.push(c);
      continue;
    }
    const { at, en } = humanRequestStart(c);
    const before = at > 0 ? trimRemainderTail(c.slice(0, at), en) : '';
    if (before) kept.push(before);
  }
  const rest = kept.join(', ');
  const words = foldTr(rest).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  return words.some((w) => !REMAINDER_FILLER.has(w) && !/^alo+$/.test(w) && (w.length >= 2 || /\d/.test(w))) ? rest : '';
}

// "görüşürüz", "görüşmek üzere", "konuşuruz": a goodbye, not a talk verb
// ("personeliniz çok ilgiliydi teşekkürler görüşürüz" — review 29.11 third, DÜŞÜK-7).
const FAREWELL = /\b(gorusuruz|gorusuruzz+|gorusmek (uzere|dilegiyle)|gorusmek uzre|gorusmeye devam|konusuruz)\b/g;

function humanRequestIn(t: string): boolean {
  t = t.replace(FAREWELL, ' ');
  // "yetkiliye gerek yok", "no need for a manager": a withdrawal, never a request
  if (/\b(gerek (yok|kalmadi)|istemiyorum|istemem|lazim degil|no need|not needed|dont need|don t need)\b/.test(t)) return false;
  if (HUMAN_REQUEST_EN.test(t)) return true;
  if (OPERATOR_REQUEST.test(t)) return true;
  if (HUMAN_WEAK_TR.test(t) && HUMAN_TALK_VERB.test(t)) return true;
  // "bir insan lazım", "insan istiyorum" — the word right before the verb, never
  // "2 insan için menü istiyorum", "insan gibi bir pide lazım" (DÜŞÜK-8)
  if (/(?<!\b(\d+|iki|uc|dort|bes|alti) )\b(bir |gercek (bir )?)?insan (lazim|istiyorum|isterim|ariyorum)\b/.test(t)) return true;
  // "aloo kimse yok mu", "orada kimse var mı"
  if (/^ ((alo+|hey|merhaba|selam|ya|hocam|abi|pardon) )*(orada |orda )?kimse (yok mu|var mi)( ya| acaba| orada)? $/.test(t)) return true;
  // "bot değil insan olsun lütfen": a person instead of the bot
  if (/\b(bir |gercek (bir )?)?insan olsun\b/.test(t)) return true;
  if (PATRON_REQUEST.test(t) && (HUMAN_TALK_VERB.test(t) || HUMAN_REQUEST_VERB.test(t))) return true;
  if (HUMAN_STRONG_TR.test(t)) {
    if (HUMAN_TALK_VERB.test(t) || HUMAN_REQUEST_VERB.test(t)) return true;
    // "yetkili var mı", "canlı destek yok mu" — only right after the request word
    // ("yetkili servis gibi hızlı olsun" is not a request)
    if (/\b(yetkili|temsilci|mudur\w*|sorumlu|destek) (var mi|yok mu|olsun)\b/.test(t)) return true;
    // a bare request word: "yetkili", "evet yetkili", "temsilci lütfen" (not "yetkili bayi misiniz")
    return onlyHumanWordAndFiller(t, HUMAN_STRONG_TR);
  }
  // "destek" alone or "destek lazım"; never "destek menü", "Destek sok 5", "destek olur musunuz"
  if (/\bdestek\b/.test(t)) {
    return /\bdestek (lazim|istiyorum|isterim|var mi|yok mu)\b/.test(t) || onlyHumanWordAndFiller(t, /\bdestek\b/);
  }
  return false;
}

/**
 * A removal wish written together with an option pick ("cazip pizza sucuksuz
 * ve mısırsız olsun", "high five özel biber olmasın", "anadolu yoğurtsuz",
 * "no onions on the pepperoni"): the wish as written (for the line note), or
 * null. Words that are part of an option name never count ("Mantarsız" option).
 */
export function removalWish(raw: string, optionNames: string[]): string | null {
  const optWords = new Set(optionNames.flatMap((n) => words(n)));
  const parts: string[] = [];
  const src = raw.replace(/\s+/g, ' ').trim();
  const tokens = src.split(' ');
  const folded = tokens.map((t) => words(t)[0] || '');
  for (let i = 0; i < folded.length; i++) {
    const w = folded[i];
    if (!w || optWords.has(w)) continue;
    if (w.length > 4 && /(siz|suz)$/.test(w) && !/^(misiniz|musunuz|misin|musun|siz)$/.test(w)) parts.push(tokens[i]);
    else if (['olmasin', 'olmasn', 'istemiyorum', 'koymayin', 'koyma'].includes(w) && i > 0 && !optWords.has(folded[i - 1])) {
      parts.push(`${tokens[i - 1]} ${tokens[i]}`);
    } else if (
      ['no', 'without'].includes(w) && folded[i + 1] && folded[i + 1].length >= 3 && !optWords.has(folded[i + 1]) &&
      !/^\d/.test(folded[i + 1]) &&
      !['the', 'that', 'this', 'one', 'its', 'okay', 'wait', 'sorry', 'thanks', 'yes', 'not', 'need', 'problem', 'more', 'worries', 'way'].includes(folded[i + 1])
    ) {
      parts.push(`${tokens[i]} ${tokens[i + 1]}`);
    }
  }
  return parts.length ? parts.join(', ').replace(/[.!?]+$/, '') : null;
}
