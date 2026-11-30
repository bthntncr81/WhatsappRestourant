/**
 * Customer-facing fixed texts (28.11.2026 spelling fix): every fixed text the
 * bot sends is written with Turkish characters, has an English counterpart,
 * respects the WhatsApp title limits, and the history searches that look for a
 * sent text still find rows stored under the OLD (ASCII) spelling.
 *
 * Run: node scripts/test-api.mjs customer-text
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import {
  TEMPLATES,
  ADDRESS_ASK_MARKER,
  LEGACY_ADDRESS_ASK_MARKER,
  LEGACY_TEXTS,
  LEGACY_MIXED_TEXTS,
  LEGACY_ORDER_NOTICE_TEMPLATES,
  textContainsAny,
} from '../message-templates';
import { toEnglish, titleToEnglish, foldAscii } from '../customer-text-en';
import {
  OFF_TOPIC_FIRST,
  OFF_TOPIC_FINAL,
  OFF_TOPIC_FIRST_MARKER,
  LEGACY_OFF_TOPIC_FIRST_MARKER,
  OFF_TOPIC_FINAL_MARKER,
  LEGACY_OFF_TOPIC_FINAL_MARKER,
  GREETING_MARKER,
  LEGACY_GREETING_MARKER,
} from '../nlu/conversation-answer.service';

const SRC = process.env.API_SRC_DIR || path.resolve(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(SRC, 'services', rel), 'utf8');

// ---------------------------------------------------------------- collecting the texts

const URL = 'https://pay.example/x';
const SAMPLES: Record<string, unknown[][]> = {
  orderSummary: [
    [[{ name: 'Pizza', qty: 2, price: 100, originalPrice: 120, options: ['Büyük'], notes: 'az pişmiş' }], 200, 15, 'Ozel istek: az pişmiş'],
  ],
  orderItemAdded: [['Pizza', 2]],
  seamlessAdditionConfirmed: [[12, 'Kola', 20, 120]],
  seamlessAdditionPaymentNeeded: [[12, 'Kola', 20, URL, 120]],
  paymentChangeLinkSent: [[12, 120, URL]],
  paymentChangeSuccess: [[12]],
  locationOutOfService: [
    [{ distanceKm: 4.2, radiusKm: 3, pickupDiscountPercent: 10 }],
    [{ distanceKm: null, radiusKm: null }],
  ],
  outOfAreaComplaint: [
    [{ distanceKm: 4.2, radiusKm: 3, storeName: 'Merkez', storePhone: '03745550000' }],
    [{ distanceKm: null, radiusKm: null, storeName: null, storePhone: null }],
  ],
  locationConfirmed: [['Merkez', 10, 2.5]],
  typedAddressDetailAsk: [['Kepez']],
  typedAddressAccepted: [['Kepez Mah. 5', 'Merkez', 10], ['Kepez Mah. 5', null, null]],
  locationRequestWithParked: [['Kepez']],
  midFlowAddAsk: [['Kola']],
  paymentInfo: [
    [{ subtotal: 100, isPickup: false, deliveryFee: 10, feeIsEstimate: true, onlineEnabled: true, bankTransferAsked: true, preConfirm: true }],
    [{ subtotal: null, isPickup: true, deliveryFee: null, feeIsEstimate: false, onlineEnabled: false, bankTransferAsked: false, preConfirm: false }],
  ],
  paymentInfoConfirmed: [[12, 100, 'CASH', true], [12, 100, 'CREDIT_CARD', false]],
  midFlowUndoDone: [['1x Kola', true]],
  midFlowUndoNothing: [['1x Kola']],
  locationMinBasketNotMet: [[150, 100]],
  addressConfirmation: [['Kepez']],
  paymentLinkSent: [[URL]],
  paymentSuccess: [[12]],
  cashConfirmed: [[12]],
  reminderPayment: [[URL]],
  pendingConfirmation: [[12]],
  restaurantApproved: [[12]],
  orderPreparing: [[12]],
  orderReady: [[12]],
  orderDelivered: [[12]],
  orderCancelledNotification: [[12]],
  additionPrompt: [[12]],
  additionStarted: [[12]],
  additionNotAllowed: [[12]],
  additionReadyFoodOnly: [['Kola']],
  additionApproved: [[12]],
  additionRejected: [[12, 'Stok yok']],
  orderRejected: [[12, 'Stok yok']],
  refundInitiated: [[12]],
  addressSaved: [['Ev']],
  savedAddressOutOfArea: [['Ev']],
  upsellButtons: [[25]],
  upsellReask: [['Kola', 25]],
  surveyAsk: [[12]],
  favoritesListHeader: [[5]],
  optionSelectionPrompt: [],
};

/** TEMPLATES fields that are button / list labels (translated by titleToEnglish, not toEnglish). */
const LABEL_KEYS = new Set([
  'savedAddressListButton',
  'newAddressRowTitle',
  'newAddressRowDescription',
  'parkedAddressRowTitle',
  'favoritesListButton',
  'favoritesListHeaderText',
]);

interface Collected {
  /** Message bodies (translated with toEnglish). */
  texts: Array<{ where: string; text: string }>;
  /** Button / list labels with the WhatsApp limit that applies. */
  labels: Array<{ where: string; text: string; limit: number }>;
}

function collectTemplates(): Collected {
  const out: Collected = { texts: [], labels: [] };
  const walk = (where: string, v: unknown, key = '') => {
    if (typeof v === 'string') {
      if (LABEL_KEYS.has(key)) out.labels.push({ where, text: v, limit: key === 'newAddressRowDescription' ? 72 : 24 });
      else out.texts.push({ where, text: v });
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => walk(`${where}[${i}]`, x));
    } else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.id === 'string' && typeof o.title === 'string') {
        out.labels.push({ where: `${where}.title`, text: o.title, limit: 20 });
        return;
      }
      for (const [k, x] of Object.entries(o)) walk(`${where}.${k}`, x, k);
    }
  };
  for (const [name, value] of Object.entries(TEMPLATES)) {
    if (typeof value === 'function') {
      if (name === 'upsellButtons') {
        walk(`TEMPLATES.${name}(999)`, (value as any)(999));
        continue;
      }
      const samples = SAMPLES[name];
      assert.ok(samples && samples.length > 0, `TEMPLATES.${name}() has no sample in customer-text.spec — add one`);
      samples.forEach((args, i) => walk(`TEMPLATES.${name}#${i}`, (value as any)(...args)));
    } else {
      walk(`TEMPLATES.${name}`, value, name);
    }
  }
  return out;
}

const WORD = /[A-Za-zÇĞİÖŞÜçğıöşü]{3,}/g;
const words = (s: string) => (s.match(WORD) || []).length;

/** Literal pieces (string / template parts) of a source file with their line and the node. */
function literalPieces(file: string): Array<{ line: number; text: string; node: ts.Node }> {
  const src = read(file);
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
  const out: Array<{ line: number; text: string; node: ts.Node }> = [];
  const visit = (n: ts.Node) => {
    if (
      ts.isStringLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddle(n) ||
      ts.isTemplateTail(n)
    ) {
      out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, text: n.text, node: n });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const SEND_CALLS = new Set([
  'sendText',
  'sendGreetingOnce',
  'sendInteractiveButtons',
  'sendListMessage',
  'sendLocationRequest',
  'sendOrderConfirmButtons',
]);

function calleeName(call: ts.CallExpression): string {
  const e = call.expression;
  return ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : '';
}

/** Pieces of the conversation flow that sit inside the arguments of a send call. */
function flowSendPieces(): Array<{ line: number; text: string }> {
  const file = 'conversation-flow.service.ts';
  return literalPieces(file)
    .filter(({ node }) => {
      for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
        if (ts.isCallExpression(p) && SEND_CALLS.has(calleeName(p))) return true;
      }
      return false;
    })
    .map(({ line, text }) => ({ line, text }));
}

/** Customer-facing words that were sent without Turkish characters. ("kasada" is correct Turkish.) */
const BANNED = [
  'siparis', 'siparisiniz', 'siparisinizi', 'lutfen', 'tesekkur', 'tesekkurler', 'urun', 'urunu', 'odeme', 'icin', 'degil',
  'secin', 'yazin', 'kapida', 'alindi', 'onaylandi', 'hazirlaniyor', 'musteri', 'hayir', 'baska', 'simdi', 'sube', 'dogru',
];
const L = 'A-Za-zÇĞİÖŞÜçğıöşü';
const BANNED_RE = new RegExp(`(?<![${L}])(${BANNED.join('|')})(?![${L}])`, 'i');
const IPTAL_RE = new RegExp(`(?<![${L}])Iptal(?![${L}])`);
const asciiTurkish = (s: string): string | null => BANNED_RE.exec(s)?.[1] ?? IPTAL_RE.exec(s)?.[0] ?? null;

/** Literals that are not customer text: LLM prompts, log lines, keyword lists. */
function exempt(node: ts.Node): boolean {
  for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
    if ((ts.isPropertyAssignment(p) || ts.isVariableDeclaration(p)) && /system|prompt|instruction|description|stable|dynamic|situation/i.test(p.name.getText())) return true;
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken && /system|prompt|situation/i.test(p.left.getText())) return true;
    if (ts.isCallExpression(p) && /^(logger|log)\b/.test(p.expression.getText())) return true;
    if (ts.isCallExpression(p) && /^new (Set|RegExp)/.test(p.getText())) return true;
    if (ts.isArrayLiteralExpression(p) && p.elements.filter((e) => ts.isStringLiteralLike(e)).length >= 3) return true;
    if (ts.isNewExpression(p) && /^(Set|RegExp|AppError)$/.test(p.expression.getText())) return true;
    if (ts.isTemplateExpression(p) && /^`(\\n)*(Ozel istek|Teslimat notu)/.test(p.getText())) return true;
  }
  return false;
}

// ---------------------------------------------------------------- 1. English counterpart

test('every TEMPLATES text has an English counterpart (no Turkish reaches an English customer)', () => {
  const { texts, labels } = collectTemplates();
  assert.ok(texts.length > 80, 'collected the templates');
  const bad: string[] = [];
  for (const { where, text } of texts) {
    if (toEnglish(text) === text) bad.push(`${where}: ${text}`);
  }
  for (const { where, text } of labels) {
    if (titleToEnglish(text) === text) bad.push(`${where}: ${text}`);
  }
  assert.deepEqual(bad, []);
});

test('English output of the templates holds no Turkish word, old or new spelling', () => {
  const { texts } = collectTemplates();
  const bad: string[] = [];
  for (const { where, text } of texts) {
    const en = toEnglish(text);
    const w = asciiTurkish(en) ?? asciiTurkish(foldAscii(en));
    // The English text may quote the Turkish keyword the customer types ("nakit", "iptal").
    if (w && !['iptal'].includes(w.toLowerCase())) bad.push(`${where}: ${w} in ${en}`);
  }
  assert.deepEqual(bad, []);
});

test('every fixed sentence the flow sends has an English counterpart', () => {
  // Whole sentences only: parts of a template (they start / end inside a sentence), ids and titles are skipped.
  const direct = flowSendPieces().filter(
    (p) => words(p.text) >= 3 && !/^\s|[\s*(]$/.test(p.text) && !/^[A-Za-z_]+$/.test(p.text) && (p.text.length > 24 || /[.?!:]$/.test(p.text)),
  );
  assert.ok(direct.length > 40, `collected ${direct.length} flow sentences`);
  const bad = direct.filter((p) => toEnglish(p.text) === p.text).map((p) => `${p.line}: ${p.text}`);
  assert.deepEqual(bad, []);
});

test('fixed sentences built outside the send calls also have an English counterpart', () => {
  const extra = [
    'Önce ne yemek istersiniz?',
    'Önce ne sipariş etmek istediğinizi yazar mısınız?',
    'Siparişin tamamını iptal etmek isterseniz *iptal* yazın.',
    'Az önce yazdığınız siparişe devam edelim.',
    'Teslimat notunuzu aldım, siparişinize ekleyeceğim.',
    'Adresinizi teslimat adımında alacağım.',
    OFF_TOPIC_FIRST,
    OFF_TOPIC_FINAL,
    'Siparişinizi tam anlayamadım. Lütfen ne istediğinizi biraz daha açıklar mısınız?',
    'Menümüzden ne istediğinizi tam anlayamadım. Hangi ürünü denemek istersiniz?',
    'Özel isteğinizi sipariş notuna ekledim, mutfağımız buna göre hazırlayacak.',
    'Özel isteğinizi (az pişmiş) hangi ürüne ekleyelim: Pizza, Kola?',
    'Özel isteğinizi (az pişmiş) sipariş notuna ekleyeceğim. Hangisini istersiniz: Pizza (10.00 TL), Kola (5.00 TL)?',
    'Size şu lezzetleri önerebilirim: Pizza (10.00 TL), Kola (5.00 TL). Hangisini isterseniz yazmanız yeterli.',
    'Menümüzde Lahmacun bulunmuyor. Pizza (10.00 TL) ister misiniz?',
    'Pizza için emin olamadım. Tam olarak ne istediğinizi belirtir misiniz?',
    'Bugün kapalı günümüz. Bir sonraki açılış: Salı 09:00\n\nÇalışma saatlerimiz:\nPazartesi: Kapalı\nSalı: 24 Saat Açık',
    'Şu an sipariş alamıyoruz. Bugünün çalışma saati: 09:00 - 22:00',
    'Tahmini teslimat süresi: ~45 dakika.',
    'Not: Minimum sipariş tutarı 150.00 TL. Mevcut sepetiniz: 100.00 TL',
    'Gel al seçildi! %10 indirim uygulandı (10.00 TL indirim). Yeni toplam: 90.00 TL',
  ];
  const bad = extra.filter((t) => toEnglish(t) === t);
  assert.deepEqual(bad, []);
});

test('the old ASCII rows of the history translate too (staff panel shows old rows)', () => {
  const samples = [
    TEMPLATES.orderCancelledNotification(12),
    TEMPLATES.restaurantApproved(12),
    TEMPLATES.cashConfirmed(12),
    TEMPLATES.surveyAsk(12),
    TEMPLATES.typedAddressPrompt,
    TEMPLATES.orderEmpty,
    OFF_TOPIC_FIRST,
    OFF_TOPIC_FINAL,
    'Teslimat adresiniz:\n\n*Kepez*',
    'Çalışma saatlerimiz:\nPazartesi: Kapalı\nSalı: 24 Saat Açık',
  ];
  for (const s of samples) {
    const old = foldAscii(s);
    assert.notEqual(toEnglish(old), old, `old spelling: ${old}`);
  }
  for (const old of [
    LEGACY_TEXTS.storeClosed,
    LEGACY_TEXTS.menuMediaIntro,
    LEGACY_TEXTS.menuNotAvailable,
    'Merhaba, hosgeldiniz. Bugun ne yemek istersiniz?',
    'Mevcut siparisinia (#12) var. Ekleme mi yapmak istiyorsunuz, yoksa yeni siparis mi vermek istiyorsunuz?',
  ]) {
    assert.notEqual(toEnglish(old), old, old);
  }
  assert.equal(titleToEnglish('Hayir, Degistir'), 'No, change it');
  assert.equal(titleToEnglish('Hayır, Değiştir'), 'No, change it');
  assert.equal(titleToEnglish('Online Kredi Karti'), 'Online card payment');
});

// ---------------------------------------------------------------- 2. WhatsApp limits

test('button titles <= 20, list row titles <= 24 characters (Turkish and English)', () => {
  const { labels } = collectTemplates();
  const flowTitles: Array<{ where: string; text: string; limit: number }> = [];
  const sf = ts.createSourceFile('flow.ts', read('conversation-flow.service.ts'), ts.ScriptTarget.Latest, true);
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAssignment(n) && n.name.getText() === 'title' && ts.isStringLiteralLike(n.initializer)) {
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      flowTitles.push({ where: `flow:${line}`, text: n.initializer.text, limit: 20 });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.ok(flowTitles.length >= 4, 'flow titles collected');
  const bad: string[] = [];
  for (const t of [...labels, ...flowTitles]) {
    if (t.text.length > t.limit) bad.push(`${t.where}: "${t.text}" (${t.text.length} > ${t.limit})`);
    const en = titleToEnglish(t.text);
    if (en.length > t.limit) bad.push(`${t.where}: EN "${en}" (${en.length} > ${t.limit})`);
  }
  assert.deepEqual(bad, []);
  assert.ok(titleToEnglish('Ekle 999 TL').length <= 20);
});

// ---------------------------------------------------------------- 3. no ASCII spelling in customer text

test('customer texts hold no Turkish word written without Turkish characters', () => {
  const bad: string[] = [];
  const { texts, labels } = collectTemplates();
  for (const { where, text } of [...texts, ...labels]) {
    const w = asciiTurkish(text);
    if (w) bad.push(`${where}: "${w}" in ${text.slice(0, 80)}`);
  }
  for (const text of [OFF_TOPIC_FIRST, OFF_TOPIC_FINAL, OFF_TOPIC_FIRST_MARKER, OFF_TOPIC_FINAL_MARKER, GREETING_MARKER, ADDRESS_ASK_MARKER]) {
    const w = asciiTurkish(text);
    if (w) bad.push(`constant: "${w}" in ${text}`);
  }
  // Source files: every multi-word literal, minus prompts / log lines / keyword lists / internal notes.
  const scanned = [
    'conversation-flow.service.ts',
    'order.service.ts',
    'upsell.service.ts',
    'inactivity-timeout.service.ts',
    'nlu/orchestrator.service.ts',
    'nlu/category-request.ts',
    'nlu/cart-grounding.ts',
  ];
  const INTERNAL = /^\s*(EKLEME -| IPTAL \(musteri\)|Konum paylasilmadi| - paylasilan konum)/;
  for (const file of scanned) {
    for (const { line, text, node } of literalPieces(file)) {
      if (words(text) < 2 || INTERNAL.test(text) || exempt(node)) continue;
      const w = asciiTurkish(text);
      if (w) bad.push(`${file}:${line}: "${w}" in ${text.slice(0, 80)}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('the guard itself catches the old spelling', () => {
  for (const old of ['Siparisiniz alindi!', 'Lutfen teslimat adresinizi yazin', 'Iptal', 'Odeme yontemini secin:', 'Musteri bekliyor']) {
    assert.ok(asciiTurkish(old), old);
  }
  for (const ok of ['Siparişiniz alındı!', 'Lütfen teslimat adresinizi yazın', 'İptal', 'Nakit (kasada)', 'iptal']) {
    assert.equal(asciiTurkish(ok), null, ok);
  }
});

// ---------------------------------------------------------------- 4. history markers (old and new spelling)

type Row = { text: string };
/** What Prisma does with `where: { OR: [{ text: { contains } }] }` on the stored rows. */
const matchRows = (rows: Row[], where: { OR: Array<{ text: { contains: string } }> }) =>
  rows.filter((r) => where.OR.some((c) => r.text.includes(c.text.contains)));

test('ADDRESS_ASK_MARKER: the prompts carry the new marker; a row stored with the old spelling is still found', () => {
  const prompts = [
    TEMPLATES.typedAddressPrompt,
    TEMPLATES.typedAddressDetailAsk('Kepez'),
  ];
  for (const p of prompts) {
    assert.ok(p.includes(ADDRESS_ASK_MARKER), p);
    assert.equal(matchRows([{ text: p }], textContainsAny(ADDRESS_ASK_MARKER, LEGACY_ADDRESS_ASK_MARKER)).length, 1);
  }
  // A row written before the fix (same sentence, ASCII spelling).
  const oldRow = { text: foldAscii(TEMPLATES.typedAddressPrompt) };
  assert.ok(!oldRow.text.includes(ADDRESS_ASK_MARKER));
  assert.equal(matchRows([oldRow], textContainsAny(ADDRESS_ASK_MARKER, LEGACY_ADDRESS_ASK_MARKER)).length, 1);
  assert.equal(matchRows([{ text: 'Merhaba' }], textContainsAny(ADDRESS_ASK_MARKER, LEGACY_ADDRESS_ASK_MARKER)).length, 0);
});

test('greeting / off-topic markers find both the new and the old rows', () => {
  const greetingNew = TEMPLATES.greeting;
  const greetingOld = 'Merhaba, hosgeldiniz. Bugun ne yemek istersiniz?';
  const g = textContainsAny(GREETING_MARKER, LEGACY_GREETING_MARKER);
  assert.equal(matchRows([{ text: greetingNew }, { text: greetingOld }], g).length, 2);
  // An AI reply that merely says "hoş geldiniz" is not the greeting template.
  assert.equal(matchRows([{ text: 'Hoş geldiniz! Buyurun.' }, { text: 'Evet hoş geldiniz, buyurun' }], g).length, 0);

  const first = textContainsAny(OFF_TOPIC_FIRST_MARKER, LEGACY_OFF_TOPIC_FIRST_MARKER);
  assert.equal(matchRows([{ text: OFF_TOPIC_FIRST }, { text: foldAscii(OFF_TOPIC_FIRST) }], first).length, 2);
  const fin = textContainsAny(OFF_TOPIC_FINAL_MARKER, LEGACY_OFF_TOPIC_FINAL_MARKER);
  assert.equal(matchRows([{ text: OFF_TOPIC_FINAL }, { text: foldAscii(OFF_TOPIC_FINAL) }], fin).length, 2);
});

test('storeClosed: the stored old text differs from the new one and is kept as LEGACY_TEXTS', () => {
  assert.notEqual(LEGACY_TEXTS.storeClosed, TEMPLATES.storeClosed);
  assert.equal(foldAscii(TEMPLATES.storeClosed).replace('Su anda', 'Suanda'), LEGACY_TEXTS.storeClosed);
  for (const key of ['menuMediaIntro', 'menuMediaFooter', 'menuNotAvailable', 'menuResumeBridge', 'inactivityResumed'] as const) {
    assert.equal(foldAscii(TEMPLATES[key]), LEGACY_TEXTS[key], key);
  }
});

test('order status notices: the old rows still match the "not a question" filter patterns', () => {
  const nums = [12, 345];
  const fns: Array<(n: number) => string> = [
    TEMPLATES.pendingConfirmation,
    TEMPLATES.restaurantApproved,
    TEMPLATES.additionApproved,
    TEMPLATES.orderPreparing,
    TEMPLATES.orderReady,
    TEMPLATES.orderDelivered,
    TEMPLATES.orderCancelledNotification,
  ];
  assert.equal(LEGACY_ORDER_NOTICE_TEMPLATES.length, fns.length);
  for (const n of nums) {
    fns.forEach((fn, i) => {
      assert.notEqual(LEGACY_ORDER_NOTICE_TEMPLATES[i](n), fn(n), `template ${i} changed`);
      // the old text is the new one in ASCII (the "hazirlık" mix aside)
      assert.equal(LEGACY_ORDER_NOTICE_TEMPLATES[i](n).replace('hazirlık', 'hazirlik'), foldAscii(fn(n)));
    });
  }
});

test('totals said after an upsell and on the placed order read in English', () => {
  assert.equal(toEnglish('Kola sepete eklendi!\nGüncel toplam: 1140.00 TL'), 'Kola added to your cart!\nCurrent total: 1140.00 TL');
  assert.equal(
    toEnglish('*Siparişiniz alındı!*\n\nSipariş No: #12\nSipariş tutarı: 640.00 TL\nÖdeme: Kapıda nakit\nRestoran onayınız bekleniyor...').split('\n').slice(2, 4).join('|'),
    'Order no: #12|Order amount: 640.00 TL',
  );
});

test('review 29.11 A1c: the short «ilettim» reply has its English text', async () => {
  const { HUMAN_FORWARDED_SHORT, HUMAN_FORWARDED_REPLY } = await import('../human-handoff.service');
  assert.equal(toEnglish(HUMAN_FORWARDED_SHORT), 'I have passed your request to our restaurant team.');
  assert.match(toEnglish(HUMAN_FORWARDED_REPLY), /^I have passed your request to our restaurant team\. Meanwhile I can keep helping/);
});

test('review 29.11 A8: «ister misiniz», «var mı?» — no «ister mısınız» / «var mi?» in a customer text; the old row is still recognised', () => {
  const all: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'string') all.push(v);
    else if (typeof v === 'function') {
      try {
        const r = (v as (...a: unknown[]) => unknown)(1, 2, 3);
        if (typeof r === 'string') all.push(r);
      } catch {
        /* needs other arguments */
      }
    } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(TEMPLATES);
  for (const t of all) assert.ok(!/ister mısınız|\bvar mi\?/.test(t), t);
  assert.equal(TEMPLATES.askSaveAddressButtons.body, 'Bu adresi kaydetmek ister misiniz?');
  assert.equal(TEMPLATES.broadcastOptInAsk, 'Kampanyalarımızdan ve size özel fırsatlardan haberdar olmak ister misiniz?');
  assert.equal(TEMPLATES.menuMediaFooter, 'Beğendiğiniz bir şey var mı?');
  for (const f of ['conversation-flow.service.ts', 'message-templates.ts']) {
    const src = read(f).replace(/export const LEGACY_MIXED_TEXTS = \{[\s\S]*?\};/, '').replace(/export const LEGACY_TEXTS = \{[\s\S]*?\};/, '');
    assert.ok(!/ister mısınız/.test(src) && !/'[^'\n]*[^\x00-\x7F][^'\n]*var mi\?'/.test(src), f);
  }
  // history: the 28.11 mixed row and the old ASCII row are both the same footer
  assert.equal(LEGACY_MIXED_TEXTS.menuMediaFooter, 'Beğendiğiniz bir şey var mi?');
  assert.equal(foldAscii(TEMPLATES.menuMediaFooter), LEGACY_TEXTS.menuMediaFooter);
  assert.ok(read('conversation-flow.service.ts').includes('LEGACY_MIXED_TEXTS.menuMediaFooter'), 'skip list of the last question');
});

test('review 29.11 A8 (EN): the new and the 28.11 mixed spelling both read in English', () => {
  assert.equal(toEnglish(TEMPLATES.menuMediaFooter), 'Anything you like?');
  assert.equal(toEnglish(LEGACY_MIXED_TEXTS.menuMediaFooter), 'Anything you like?');
  assert.equal(toEnglish(LEGACY_TEXTS.menuMediaFooter), 'Anything you like?');
  for (const [now, old, en] of [
    ['Yanında başka bir şey ister misiniz?', 'Yanında başka bir şey ister mısınız?', 'Would you like anything else with it?'],
    [TEMPLATES.askSaveAddressButtons.body, 'Bu adresi kaydetmek ister mısınız?', 'Would you like to save this address?'],
    [TEMPLATES.broadcastOptInAsk, 'Kampanyalarımızdan ve size özel fırsatlardan haberdar olmak ister mısınız?', 'Would you like to hear about our campaigns and special offers?'],
    ['Bu ürün şu anda müsait değil. Başka bir ürün denemek ister misiniz?', 'Bu ürün şu anda müsait değil. Başka bir ürün denemek ister mısınız?', 'This item is not available right now. Would you like to try another one?'],
  ]) {
    assert.equal(toEnglish(now), en, now);
    assert.equal(toEnglish(old), en, old);
  }
  assert.equal(toEnglish('Menümüzde Sushi bulunmuyor. Lahmacun, Pide ister misiniz?'), 'Sushi is not on our menu. Would you like Lahmacun, Pide?');
  assert.equal(toEnglish('Menümüzde Sushi bulunmuyor. Lahmacun, Pide ister mısınız?'), 'Sushi is not on our menu. Would you like Lahmacun, Pide?');
  assert.ok(!/ister mısınız/.test(read('nlu/orchestrator.service.ts')), 'orchestrator clarification spelling');
});

test('placed order with a told courier fee: «Teslimat ücreti» and «Genel toplam» read in English', () => {
  assert.equal(
    toEnglish('*Siparişiniz alındı!*\n\nSipariş No: #12\nSipariş tutarı: 640.00 TL\nTeslimat ücreti: 30.00 TL\nGenel toplam: 670.00 TL\nÖdeme: Kapıda nakit\nRestoran onayınız bekleniyor...').split('\n').slice(3, 6).join('|'),
    'Order amount: 640.00 TL|Delivery fee: 30.00 TL|Grand total: 670.00 TL',
  );
});
