/**
 * Cart grounding (nlu/cart-grounding.ts, NLU_DAYANAK=1) — R1–R4 + R12.
 *
 * Every root-cause test uses a real customer sentence from the 28.11 runs
 * (siniflama-son.jsonl: ana-son-tr / ana-son-en / ana-holdout-*), with the cart
 * and the extractor answer of that turn. The false-positive block replays
 * turns of PASSED conversations: an ordinary cart change must go through
 * unchanged. Run: node scripts/test-api.mjs cart-grounding
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { LlmExtractedItem } from '@whatres/shared';
import { verifyCartChange, GroundingMenuItem, GroundingReason } from '../nlu/cart-grounding';
import { toEnglish } from '../customer-text-en';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { nluOrchestratorService } from '../nlu/orchestrator.service';
import { menuCandidateService } from '../nlu/menu-candidate.service';
import { llmExtractorService } from '../nlu/llm-extractor.service';
import { preferencesService } from '../nlu/preferences.service';
import { intentAnalysisService } from '../nlu/intent-analysis.service';
import { modelRouterService } from '../ai/model-router.service';
import { claudeClientService } from '../ai/claude-client.service';
import { trainingCaptureService } from '../ai/training-capture.service';
import { menuService } from '../menu.service';
import { HaikuUnavailableError } from '../ai/haiku-gateway.service';
import { TEMPLATES } from '../message-templates';

// ---------------------------------------------------------------- High Five menu (copy of 26.11, v21; singles + the packs the tests use)

const MENU_ROWS: Array<[string, string, string[], string?]> = [
  ["Salamanca", "Eko Pizzalar", [], "Domates Sos Mozarella Salam"],
  ["Margherita", "Eko Pizzalar", [], "Domates sos, mozzarella, taze fesleğen."],
  ["Mısır Sosis", "Eko Pizzalar", ["misir sosis"], "Domates Sos Mozarella Sosis  Mısır"],
  ["Cazip Pizza", "Eko Pizzalar", [], "San Marzano Domates Sosu, Mozarella Peyniri, Sucuk,Salam,mısır"],
  ["Margherita Mantarlı", "Gurme Pizzalar", ["margherita mantarli"], "Domates, Suda Mozzarella, Taze Fesleğen, Mantar"],
  ["Pepperoni", "Gurme Pizzalar", [], "Domates sosu, mozarella,sucuk parmesan"],
  ["Karışık", "Gurme Pizzalar", ["karisik"], "Domates sos, mozzarella, sucuk, salam, mantar."],
  ["Akdeniz", "Gurme Pizzalar", [], "Domates sos, Suda Mozarella, Çeri Domates, Kırmızı Biber"],
  ["Peynir Mantarlı", "Gurme Pizzalar", ["peynir mantarli"], "Mozarella, Parmesan,Cheddar ve Mantar"],
  ["Dört Peynirli", "Gurme Pizzalar", ["dort peynirli"], "Domates sos, mozzarella, cheddar, parmesan. Peynir cenneti!"],
  ["Acılı", "Gurme Pizzalar", ["acili"], "Domates sos, mozzarella, sucuk, jalapeno, kırmızı biber."],
  ["High Five Özel", "Efsane Pizzalar", ["high five ozel"], "Domates sos, mozzarella, sucuk, füme et, biber."],
  ["Meat Five", "Efsane Pizzalar", []],
  ["High Five Cheddar", "Efsane Pizzalar", [], "San Marzano domates sos, füme antrikot,cheddar ve mozarella peyniri ."],
  ["Anadolu", "Efsane Pizzalar", [], "Domates sos, mozzarella üstüne, köfte parçacıkları ve eşsiz yoğurt lezzetiyle"],
  ["HİFAİİ", "Efsane Pizzalar", ["hifaii"], "Pizzada ananas mı olur demeyin, eşsiz san marzano domatesi üzerinde mozzarella ve ananasın tatlılığı ile domatesin ekşiliğinin eşsiz karışımı ferahlatan lezzet"],
  ["Ayran", "İçecek", [], "Geleneksel, köpüklü"],
  ["Damla Su", "İçecek", []],
  ["Büyük Ayran", "İçecek", ["buyuk ayran"]],
  ["Pepsi Zero", "İçecek", []],
  ["Su", "İçecek", []],
  ["Pepsi", "İçecek", []],
  ["Seven Up", "İçecek", []],
  ["Tropicana (M. Suyu)", "İçecek", []],
  ["Yedigün", "İçecek", ["yedigun"]],
  ["İceTea Limon", "İçecek", ["icetea limon"]],
  ["İceTea Mango", "İçecek", ["icetea mango"]],
  ["İceTea Şeftali", "İçecek", ["icetea seftali", "icetea şeftali"]],
  ["Calzopeppe", "Calzone", [], "Domates sos, Mozzarella, Sucuk"],
  ["Calzomix", "Calzone", [], "Domates sos, Mozzarella, Sucuk, Dana Jambon, Kırmızı Biber. Mantar"],
  ["HighFive Calzone", "Calzone", [], "Domates Sos, Mozzarella, Füme Et, Biber"],
  ["Peynirli Calzone", "Calzone", [], "Mozzarella, Cheddar. Parmesan"],
  ["HighFive Calzone Cheddar", "Calzone", [], "Domates Sos, Mozzarella, Cheddar, Füme Et, Biber"],
  ["Arabiatta", "Makarna", [], "Kırmızı Biber Soslu"],
  ["Köri", "Makarna", ["kori"], "Köri Sosu"],
  ["Napolitan", "Makarna", [], "domates sos, parmesan."],
  ["Kremalı Mantarlı", "Makarna", ["kremali mantarli"], "Krema ve Mantar"],
  ["Pesto", "Makarna", [], "Pesto Soslu Parmesan Krema"],
  ["Salamanca Yarım", "Sandviç", ["salamanca yarim"], "Domates sos, Salam, Domates, Mozarella, Kırmızı Biber"],
  ["İtaliano Yarım", "Sandviç", ["italiano yarim", "italiano yarım"], "Domates,Suda Mozarella, Fesleğen ve Pesto sos"],
  ["Füme Cheddar Yarım", "Sandviç", ["fume cheddar yarim"], "Füme Et Cheddar ve Kırmızı Biber"],
  ["Salamanca Tam", "Sandviç", [], "Domates sos, Salam, Domates, Kırmızı Biber"],
  ["İtaliano Tam", "Sandviç", ["italiano tam"], "Domates , Suda Mozarella ,Feslepen ve Pesto sos"],
  ["Füme Cheddar Tam", "Sandviç", ["fume cheddar tam"], "Füme Et Cheddar ve Kırmızı Biber"],
  ["Choco Five Yarım", "Tatlı", ["choco five yarim"]],
  ["Choco Five Tam", "Tatlı", []],
  ["3'lü Eko Pizza + İçecek", "Eko Pizzalar", ["3'lu eko pizza + icecek", "3'lü eko pizza + içecek"], "3 Eko pizza + 3 içecek — dilediğini seç."],
  ["2'li Gurme Pizza", "Gurme Pizzalar", [], "2 Gurme pizza — dilediğini seç."],
  ["2'li Efsane Pizza", "Efsane Pizzalar", [], "2 Efsane pizza — dilediğini seç."],
  ["3'lü Efsane Pizza", "Efsane Pizzalar", ["3'lu efsane pizza"], "3 Efsane pizza — dilediğini seç."],
  ["2'li Makarna", "Makarna", [], "2 makarna — dilediğini seç."],
  ["3'lü Makarna", "Makarna", ["3'lu makarna"], "3 makarna — dilediğini seç."],
  ["2'li Yarım Sandviç", "Sandviç", ["2'li yarim sandvic"], "2 yarım sandviç — dilediğini seç."],
  ["3'lü Yarım Sandviç + İçecek + Tatlı", "Sandviç", ["3'lu yarim sandvic + icecek + tatli", "3'lü yarım sandviç + içecek + tatlı"], "3 yarım sandviç + 3 içecek + Choco Five (tam) — dilediğini seç."],];

const idOf = (name: string) => `mi-${name.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, '-')}`;
const MENU: GroundingMenuItem[] = MENU_ROWS.map(([name, category, synonyms, description]) => ({
  menuItemId: idOf(name),
  name,
  category,
  synonyms,
  description: description ?? null,
}));
const byName = new Map(MENU.map((m) => [m.name, m]));
const nameOf = (id: string) => MENU.find((m) => m.menuItemId === id)?.name ?? id;

/** "2 Pepperoni;1 Ayran" */
function cartOf(s: string) {
  return s
    .split(';')
    .filter(Boolean)
    .map((x) => {
      const [q, ...n] = x.trim().split(' ');
      const m = byName.get(n.join(' '));
      if (!m) throw new Error(`no menu item ${n.join(' ')}`);
      return { menuItemId: m.menuItemId, name: m.name, qty: Number(q), category: m.category };
    });
}

/** "add 2 Pepperoni;remove 1 Ayran" */
function opsOf(s: string): LlmExtractedItem[] {
  return s
    .split(';')
    .filter(Boolean)
    .map((x) => {
      const [action, q, ...n] = x.trim().split(' ');
      const m = byName.get(n.join(' '));
      if (!m) throw new Error(`no menu item ${n.join(' ')}`);
      return { menuItemId: m.menuItemId, qty: Number(q), action: action as LlmExtractedItem['action'], optionSelections: [], extras: [], notes: null, itemConfidence: 0.9 };
    });
}

/** The cart after the applied ops, as "qty Name" sorted by name. */
function cartAfter(cart: string, apply: LlmExtractedItem[]): string {
  const m = new Map<string, number>(cartOf(cart).map((c) => [c.name, c.qty]));
  for (const op of apply) {
    const n = nameOf(op.menuItemId);
    if (op.action === 'add') m.set(n, (m.get(n) ?? 0) + op.qty);
    else if (op.action === 'set') m.set(n, op.qty);
    else if (op.action === 'remove') m.delete(n);
  }
  return [...m].sort((a, b) => a[0].localeCompare(b[0], 'tr')).map(([n, q]) => `${q} ${n}`).join(';');
}

function run(message: string, o: { cart?: string; ops?: string; last?: string | null; trusted?: number[] } = {}) {
  const cart = o.cart ?? '';
  const ops = opsOf(o.ops ?? '');
  const r = verifyCartChange({
    cart: cartOf(cart),
    ops,
    message,
    lastBotText: o.last ?? null,
    menu: MENU,
    trusted: o.trusted ? new Set(o.trusted) : undefined,
  });
  return { ...r, after: cartAfter(cart, r.apply), before: cartAfter(cart, ops), rules: [...new Set(r.reasons.map((x: GroundingReason) => x.rule))] };
}
const sorted = (s: string) => s.split(';').filter(Boolean).sort((a, b) => a.replace(/^\d+ /, '').localeCompare(b.replace(/^\d+ /, ''), 'tr')).join(';');
const SUMMARY = (lines: string) => `Siparisiniz:\n\n${lines.split(';').map((l) => `  ${l.replace(/^(\d+) /, '$1x ')} - 100.00 TL`).join('\n')}\n\nAra Toplam: 100.00 TL`;

// ================================================================ R4: change returned as an addition

test('R4 degistirme-ekleme-olarak-uygulandi: "tam yapın / yarım olsun / ok full" changes the line, the new one takes its qty (TR-057, TR-086, EN-246)', () => {
  let r = run('yarım az gelir tam yapın', { cart: '2 İtaliano Yarım', ops: 'add 2 İtaliano Tam', last: SUMMARY('2 İtaliano Yarım') });
  assert.equal(r.after, '2 İtaliano Tam');
  assert.deepEqual(r.rules, ['R4']);
  r = run('yarım olsun', { cart: '1 Füme Cheddar Tam', ops: 'add 1 Füme Cheddar Yarım', last: SUMMARY('1 Füme Cheddar Tam') });
  assert.equal(r.after, '1 Füme Cheddar Yarım');
  r = run('ok full. total for all?', {
    cart: '1 Pesto;1 Calzomix;1 Pepsi;1 İceTea Mango;1 Choco Five Yarım',
    ops: 'add 1 Choco Five Tam',
    last: 'Your order:\n\n  1x Choco Five Yarım - 300.00 TL\n\nSubtotal: 1510.00 TL',
  });
  assert.equal(r.after, sorted('1 Pesto;1 Calzomix;1 Pepsi;1 İceTea Mango;1 Choco Five Tam'));
  assert.equal(r.ask, null);
});

test('R4: a leading "no / yok" or "hmm X" after our cart summary is a change (EN-457, EN-284, TR-420, TR-108)', () => {
  // EN-457: our summary ended with a question — still a change ("no wait")
  let r = run('no wait dort peynirli', { cart: '1 Acılı', ops: 'add 1 Dört Peynirli', last: `${SUMMARY('1 Acılı')}\n\nSiparişi onaylamak için başka bir ürün eklemek ister misiniz?` });
  assert.equal(r.after, '1 Dört Peynirli');
  r = run('hmm salamanca half', { cart: '1 İtaliano Yarım', ops: 'add 1 Salamanca Yarım', last: SUMMARY('1 İtaliano Yarım') });
  assert.equal(r.after, '1 Salamanca Yarım');
  // a calzone, a pizza and a sandwich are one kind of change (main dishes)
  r = run('yok yok füme cheddar tam sandviç 🥪', { cart: '1 Calzomix', ops: 'add 1 Füme Cheddar Tam', last: 'Calzomix bir kapali pizza, genelde elle tutup yiyebilirsiniz.' });
  assert.equal(r.after, '1 Füme Cheddar Tam');
  r = run('yok sandviç füme cheddar tam', { cart: '1 Karışık', ops: 'add 1 Füme Cheddar Tam', last: SUMMARY('1 Karışık') });
  assert.equal(r.after, '1 Füme Cheddar Tam');
});

test('R4 degistirme-hedefi-yanlis-satir: "instead of 1" is a quantity, a drink never replaces a pizza (EN-107, EN-238)', () => {
  let r = run('make the peynirli calzone 2 instead of 1', { cart: '1 HighFive Calzone Cheddar;1 Peynirli Calzone', ops: 'set 2 Peynirli Calzone', last: SUMMARY('1 HighFive Calzone Cheddar;1 Peynirli Calzone') });
  assert.equal(r.after, sorted('1 HighFive Calzone Cheddar;2 Peynirli Calzone'));
  assert.equal(r.ask, null);
  r = run('wait, make it pepsi zero instead', { cart: '1 Meat Five', ops: 'add 1 Pepsi Zero', last: 'Your order:\n\n  1x Meat Five - 750.00 TL\n\nSubtotal: 750.00 TL' });
  assert.equal(r.after, sorted('1 Meat Five;1 Pepsi Zero'));
});

test('R4: more than one possible line is asked, not guessed (TR-108 T4)', () => {
  const r = run('ya pizza kalsın margherita mantarlı yerine', { cart: '1 Füme Cheddar Tam;1 HighFive Calzone Cheddar', ops: 'add 1 Margherita Mantarlı', last: SUMMARY('1 Füme Cheddar Tam;1 HighFive Calzone Cheddar') });
  assert.equal(r.after, sorted('1 Füme Cheddar Tam;1 HighFive Calzone Cheddar'));
  assert.equal(r.ask, 'Hangi ürünün yerine Margherita Mantarlı koyayım: Füme Cheddar Tam veya HighFive Calzone Cheddar?');
  const en = toEnglish(r.ask!);
  assert.equal(en, 'Which item should I replace with Margherita Mantarlı: Füme Cheddar Tam or HighFive Calzone Cheddar?');
});

test('R4 degistirmede-yeni-urun-eklenmedi: "makarnayı kremalı mantarlı yapın" — the model only removed Pesto (TR-095)', () => {
  const r = run('makarnayı kremalı mantarlı yapın az tuzlu kalsın', { cart: '1 Margherita;1 Pesto;1 Su', ops: 'remove 1 Pesto', last: SUMMARY('1 Margherita;1 Pesto;1 Su') });
  assert.equal(r.after, sorted('1 Margherita;1 Kremalı Mantarlı;1 Su'));
});

test('R4: the model\'s own swap keeps the replaced quantity (TR-497 "pepsi değil seven up olsun")', () => {
  const r = run('arkadaş diyor pepsi değil seven up olsun', { cart: '2 Napolitan;2 Pepsi', ops: 'remove 2 Pepsi;add 1 Seven Up', last: SUMMARY('2 Napolitan;2 Pepsi') });
  assert.equal(r.after, sorted('2 Napolitan;2 Seven Up'));
});

// ================================================================ R1: product evidence

test('R1 ret-cumlesi-urun-ekledi: "hayır sadece kola istiyordum" adds no Pepsi and offers nothing (TR-214)', () => {
  const r = run('hayır sadece kola istiyordum', { ops: 'add 1 Pepsi', last: 'Evet, Pepsi (130 TL) ve Seven Up (130 TL) menümüzde mevcut. Hangisinden kaç adet eklememi istersiniz?' });
  assert.equal(r.after, '');
  assert.equal(r.ask, null);
  assert.deepEqual(r.rules, ['R1']);
});

test('R1 kategori-sozu-urun-sanildi: "makarna değil sandviç olsun" removes the pasta, asks which sandwich (TR-106, EN-215)', () => {
  let r = run('aslında makarna değil sandviç olsun', { cart: "1 2'li Makarna", ops: "remove 1 2'li Makarna;add 1 Salamanca Yarım", last: "Siparişiniz:\n\n  1x 2'li Makarna (Napolitan, Köri) - 649.00 TL" });
  assert.equal(r.after, '');
  assert.match(r.ask!, /^Hangisini istersiniz: Salamanca Yarım, İtaliano Yarım, Füme Cheddar Yarım, Salamanca Tam, İtaliano Tam veya Füme Cheddar Tam\?$/);
  assert.match(toEnglish(r.ask!), /^Which one would you like: Salamanca Yarım, .* or Füme Cheddar Tam\?$/);
  // the orchestrator puts an open special request in front of the question (High Five 12.09 "Sandviç istiyoruz, sade …")
  assert.equal(
    toEnglish('Özel isteğinizi (Sadece mozerella, sade) not alacağım. Hangisini istersiniz: İtaliano Yarım veya İtaliano Tam?'),
    'I will note your special request (Sadece mozerella, sade). Which one would you like: İtaliano Yarım or İtaliano Tam?',
  );
  // EN-215: "2 pieces of sandwich half" is no 2'li pack
  r = run('I want to order 2 pieces of sandwich half', { ops: "add 1 2'li Yarım Sandviç" });
  assert.equal(r.after, '');
  assert.match(r.ask!, /^Hangisini istersiniz: Salamanca Yarım/);
});

test('R1 belirsiz-istekte-urun-uyduruldu: "something small for my kid" is asked, not added (EN-114)', () => {
  const r = run("something small for my kid too, he's 5", { cart: '1 Meat Five', ops: 'add 1 Choco Five Yarım', last: 'Your current cart has 1x Meat Five at 750.00 TL. Would you like anything else added, such as a drink or a dessert?' });
  assert.equal(r.after, '1 Meat Five');
  assert.equal(r.ask, 'Choco Five Yarım eklememi ister misiniz?');
  assert.equal(toEnglish(r.ask!), 'Would you like me to add Choco Five Yarım?');
  // the next turn: our offer + "yes" grounds it
  const r2 = run('yes please', { cart: '1 Meat Five', ops: 'add 1 Choco Five Yarım', last: toEnglish(r.ask!) });
  assert.equal(r2.after, sorted('1 Meat Five;1 Choco Five Yarım'));
});

test('R1 menude-olmayan-yerine-benzer-urun: "ayran aşı çorbası" is not an Ayran (TR-338)', () => {
  const r = run('ayran aşı çorbası', { ops: 'add 2 Ayran', last: 'Maalesef tavuklu pilav menümüzde yok.' });
  assert.equal(r.after, '');
  assert.equal(r.ask, 'Menümüzde ayran aşı çorbası bulunmuyor. Ayran ister misiniz?');
  assert.equal(toEnglish(r.ask!), 'ayran aşı çorbası is not on our menu. Would you like Ayran?');
});

test('R1: a cart product the message does not name is kept as it is (EN-228 "hmm add a water too then")', () => {
  const r = run('hmm add a water too then. 440 ok', { cart: '1 Napolitan;1 Ayran', ops: 'add 1 Ayran;add 1 Su', last: SUMMARY('1 Napolitan;1 Ayran') });
  assert.equal(r.after, sorted('1 Napolitan;1 Ayran;1 Su'));
  assert.equal(r.ask, null);
});

test('R1 sayi-paket-boyu-sanildi: "3lü efsane … 2 farklı set" opens no 2\'li pack (HTR-023)', () => {
  const r = run('3lü efsane pizza aileme 2 farklı set lazım', { ops: "add 1 2'li Efsane Pizza" });
  assert.equal(r.after, '');
  assert.equal(r.ask, "3'lü Efsane Pizza eklememi ister misiniz?");
  // the pack that IS named passes
  assert.equal(run('3lü efsane pizza aileme 2 farklı set lazım', { ops: "add 1 3'lü Efsane Pizza" }).after, "1 3'lü Efsane Pizza");
});

// ================================================================ R2: negation and question scope

test('R2 olumsuzlanan-urun-eklendi: the refused product is not added, the ordered one is (HTR-075, EN-435)', () => {
  let r = run('peynir mantarlı da olmaz o da mantarlı, pepperoni yazın', { ops: 'add 1 Peynir Mantarlı;add 1 Pepperoni' });
  assert.equal(r.after, '1 Pepperoni');
  assert.deepEqual(r.rules, ['R2']);
  r = run('and a pepsi... no ayran... no wait seven up', { cart: '1 Acılı', ops: 'add 1 Ayran;add 1 Seven Up', last: SUMMARY('1 Acılı') });
  assert.equal(r.after, sorted('1 Acılı;1 Seven Up'));
});

test('R2 soru-cumlesi-urun-ekledi: "X instead?", "X da var mı" add nothing (EN-459, TR-420)', () => {
  let r = run('ok keep the acili. hmm ice tea peach for 3 of them instead?', { cart: '2 Pepperoni;1 Acılı;6 Ayran;6 Pepsi', ops: 'add 3 İceTea Şeftali', last: 'I am not certain how spicy the Acılı is.' });
  assert.equal(r.after, r.before.replace(';3 İceTea Şeftali', '').replace('3 İceTea Şeftali;', ''));
  assert.equal(r.ask, null);
  r = run('pepsi zero da var mı 😅 yok yok normal pepsi kalsın', { cart: '1 Calzomix;1 İtaliano Tam;1 Pepsi', ops: 'add 1 Pepsi Zero', last: SUMMARY('1 Calzomix;1 İtaliano Tam;1 Pepsi') });
  assert.equal(r.after, sorted('1 Calzomix;1 İtaliano Tam;1 Pepsi'));
  r = run('how much is the pepperoni?', { ops: 'add 1 Pepperoni' });
  assert.equal(r.after, '');
  r = run('margherita kaç para', { ops: 'add 1 Margherita' });
  assert.equal(r.after, '');
});

test('R2 soru-ekli-siparis-eklenmedi: a question with an order part keeps the order (TR-474, TR-489, TR-412)', () => {
  assert.equal(run('1 margherita bol fesleğenli olsun kaç para', { ops: 'add 1 Margherita' }).after, '1 Margherita');
  assert.equal(run('1 köri 1 pesto kaç para', { ops: 'add 1 Köri;add 1 Pesto' }).after, sorted('1 Köri;1 Pesto'));
  assert.equal(run('3 margherita 3 su kaç para', { ops: 'add 3 Margherita;add 3 Su' }).after, sorted('3 Margherita;3 Su'));
  assert.equal(run('two margherita please, is it spicy?', { ops: 'add 2 Margherita' }).after, '2 Margherita');
  // the answer to our own question is not a question ("Margherita mı, Margherita Mantarlı mı?" → "margarita dedim di mi")
  assert.equal(
    run('ee margarita dedim di mi', { ops: 'add 1 Margherita', last: 'Hangisini istersiniz: Margherita (450 TL) mı, yoksa Margherita Mantarlı (500 TL) mı?' }).after,
    '1 Margherita',
  );
});

// ================================================================ R3: quantity evidence

test('R3 mutlak-adet-ekleme-sanildi: "pesto 1 napolitan 1 olsun" is a total, "make the pepperoni 3" too (TR-175, EN-420)', () => {
  let r = run('bir tane daha ekleyin pesto 1 napolitan 1 olsun', { cart: '1 Pesto;1 Köri', ops: 'add 1 Pesto;add 1 Napolitan', last: 'Tabii, siparişinizde neyi değiştirelim?' });
  assert.equal(r.after, sorted('1 Pesto;1 Köri;1 Napolitan'));
  assert.deepEqual(r.rules, ['R3']);
  r = run('make the pepperoni 3', { cart: '2 Pepperoni;1 Acılı', ops: 'add 3 Pepperoni', last: SUMMARY('2 Pepperoni;1 Acılı') });
  assert.equal(r.after, sorted('3 Pepperoni;1 Acılı'));
});

test('R3 zaten-sepette-olan-de-ekle-adet-artti: "calzomixi de ekleyin ikisi olsun" keeps one Calzomix (TR-168)', () => {
  const r = run('calzomixi de ekleyin ikisi olsun', { cart: '1 Calzomix;1 Kremalı Mantarlı', ops: 'add 1 Calzomix', last: SUMMARY('1 Calzomix;1 Kremalı Mantarlı') });
  assert.equal(r.after, sorted('1 Calzomix;1 Kremalı Mantarlı'));
  // without "ikisi" the product already in the cart is one question
  const r2 = run('calzomix de ekleyin', { cart: '1 Calzomix;1 Kremalı Mantarlı', ops: 'add 1 Calzomix', last: SUMMARY('1 Calzomix;1 Kremalı Mantarlı') });
  assert.equal(r2.after, sorted('1 Calzomix;1 Kremalı Mantarlı'));
  assert.equal(r2.ask, 'Sepetinizde 1 Calzomix var. Bir tane daha ekleyeyim mi?');
  assert.equal(toEnglish(r2.ask!), 'You have 1 Calzomix in your cart. Should I add one more?');
});

test('R3 kisi-sayisi-adet-sanildi: a head count is no quantity (EN-124, EN-027, TR-215, TR-495)', () => {
  assert.equal(run('ordering for 2: I want a pepperoni', { ops: 'add 2 Pepperoni' }).after, '1 Pepperoni');
  assert.equal(
    run('Hi, 2 erasmus girls here, we want the 3 half sandwiches + drink + dessert combo', { ops: "add 2 3'lü Yarım Sandviç + İçecek + Tatlı" }).after,
    "1 3'lü Yarım Sandviç + İçecek + Tatlı",
  );
  assert.equal(run('selam biz iki arkadaşız ben pepperoni istiyorum', { ops: 'add 2 Pepperoni' }).after, '1 Pepperoni');
  // TR-215: the totals change, the 3'lü pack the model opened is not opened (no question: the word "makarna" is used)
  const r = run('ee dur bi dk 3 kişiymişiz makarna 3 olsun ayran da 3 olsun', {
    cart: '2 Kremalı Mantarlı;2 Ayran',
    ops: "add 1 3'lü Makarna;set 3 Kremalı Mantarlı;set 3 Ayran",
    last: SUMMARY('2 Kremalı Mantarlı;2 Ayran'),
  });
  assert.equal(r.after, sorted('3 Kremalı Mantarlı;3 Ayran'));
  assert.equal(r.ask, null);
});

test('R3 bir-tane-daha-eklenmedi: "add one more water", "bir tane daha ayran" = +1 (HEN-096)', () => {
  let r = run('Sam: add one more water', { cart: '1 Pepperoni;1 Su', ops: 'set 1 Su', last: SUMMARY('1 Pepperoni;1 Su') });
  assert.equal(r.after, sorted('1 Pepperoni;2 Su'));
  r = run('bir tane daha ayran', { cart: '2 Ayran;1 Pesto', ops: 'set 2 Ayran', last: SUMMARY('2 Ayran;1 Pesto') });
  assert.equal(r.after, sorted('3 Ayran;1 Pesto'));
});

test('R3 soylenmemis-adet-kurali-onceki-adedi-dusurdu: "evet onaylıyorum" takes the quantities of our offer (TR-477)', () => {
  const last = 'Toplam tutar 390 TL: 1 Choco Five Yarım (300 TL) + 2 Ayran (2 x 45 = 90 TL). Bu siparişi eklemek ister misiniz?';
  assert.equal(run('evet onaylıyorum', { ops: 'add 1 Choco Five Yarım;add 2 Ayran', last }).after, sorted('1 Choco Five Yarım;2 Ayran'));
  // the old unspoken-quantity rule had set the Ayran to 1: our offer said 2
  const r = run('evet onaylıyorum', { ops: 'add 1 Choco Five Yarım;add 1 Ayran', last });
  assert.equal(r.after, sorted('1 Choco Five Yarım;2 Ayran'));
});

test('R3: a bare "N X" for a cart line is one question; our question\'s answer is applied (EN-156, HTR-073)', () => {
  let r = run('ok and the pepsi 2 pieces', { cart: '1 Pepsi;2 Salamanca Tam', ops: 'add 1 Pepsi', last: SUMMARY('1 Pepsi;2 Salamanca Tam') });
  assert.equal(r.after, sorted('1 Pepsi;2 Salamanca Tam'));
  assert.equal(r.ask, 'Sepetinizde 1 Pepsi var. Toplam 2 tane mi olsun, yoksa 2 tane daha mı ekleyeyim?');
  assert.equal(toEnglish(r.ask!), 'You have 1 Pepsi in your cart. Should it be 2 in total, or should I add 2 more?');
  r = run('3 tane pepsi', { cart: '2 Dört Peynirli;1 Pepsi', ops: 'add 2 Pepsi', last: SUMMARY('2 Dört Peynirli;1 Pepsi') });
  assert.match(r.ask!, /^Sepetinizde 1 Pepsi var\. Toplam 3 tane mi olsun/);
  const q = r.ask!;
  assert.equal(run('toplam 3 olsun', { cart: '2 Dört Peynirli;1 Pepsi', ops: 'set 3 Pepsi', last: q }).after, sorted('2 Dört Peynirli;3 Pepsi'));
  assert.equal(run('3 tane daha ekle', { cart: '2 Dört Peynirli;1 Pepsi', ops: 'add 3 Pepsi', last: q }).after, sorted('2 Dört Peynirli;4 Pepsi'));
  assert.equal(run('daha ekle', { cart: '2 Dört Peynirli;1 Pepsi', ops: 'add 3 Pepsi', last: q }).after, sorted('2 Dört Peynirli;4 Pepsi'));
  // English answer to the English question
  assert.equal(run('in total', { cart: '1 Pepsi', ops: 'set 2 Pepsi', last: toEnglish('Sepetinizde 1 Pepsi var. Toplam 2 tane mi olsun, yoksa 2 tane daha mı ekleyeyim?') }).after, '2 Pepsi');
});

test('R3: an unspoken quantity is 1 for a new product, unchanged for a cart line (TR-194, TR-168 T4)', () => {
  assert.equal(run('bir de choco five yarım', { cart: '2 İtaliano Yarım', ops: 'add 2 Choco Five Yarım', last: SUMMARY('2 İtaliano Yarım') }).after, sorted('2 İtaliano Yarım;1 Choco Five Yarım'));
  assert.equal(run('choco five de koyun tam', { cart: '1 Kremalı Mantarlı', ops: 'add 2 Choco Five Tam', last: SUMMARY('1 Kremalı Mantarlı') }).after, sorted('1 Kremalı Mantarlı;1 Choco Five Tam'));
});

// ================================================================ R12: one question, grounded parts applied

test('R12: one question per turn; the grounded part is applied (HTR-054, TR-106)', () => {
  const r = run('2 tane hifaii 2 tane ayran', { cart: '1 HİFAİİ;1 Ayran', ops: 'add 1 HİFAİİ;add 1 Ayran', last: SUMMARY('1 HİFAİİ;1 Ayran') });
  assert.equal(r.ask, 'Sepetinizde 1 HİFAİİ var. Toplam 2 tane mi olsun, yoksa 2 tane daha mı ekleyeyim?');
  assert.equal(r.reasons.filter((x) => x.why.startsWith('bare quantity')).length, 2);
  // a grounded addition goes through next to the question
  const r2 = run('bir pepsi ekleyin, bir de something sweet', { cart: '1 Pepperoni', ops: 'add 1 Pepsi;add 1 Choco Five Tam', last: SUMMARY('1 Pepperoni') });
  assert.equal(r2.after, sorted('1 Pepperoni;1 Pepsi'));
  // "something sweet" names the dessert category: the choice is asked
  assert.equal(r2.ask, 'Hangisini istersiniz: Choco Five Yarım veya Choco Five Tam?');
});

test('trusted ops (our own pending pack / plural swap) pass through untouched', () => {
  const r = run('cazip pizza', { ops: "add 1 3'lü Eko Pizza + İçecek", trusted: [0] });
  assert.equal(r.after, "1 3'lü Eko Pizza + İçecek");
  assert.deepEqual(r.reasons, []);
});

// ================================================================ false positives: passed conversations go through unchanged

// [run id + turn, message, cart before, extractor answer (= the change the bot made), our previous message]
const PASSED: Array<[string, string, string, string, string | null]> = [
  ["OT-EN-262 T0", "2 margherita, 1 salamanca and 3 su", "", "add 2 Margherita;add 1 Salamanca;add 3 Su", null],
  ["OT-EN-086 T0", "1 pesto, 1 kremali mantarli, 1 choco five tam, 1 pepsi", "", "add 1 Pesto;add 1 Kremalı Mantarlı;add 1 Choco Five Tam;add 1 Pepsi", null],
  ["OT-TR-434 T0", "2 high five cheddar 1 hifaii 2 yedigün 1 choco five yarım", "", "add 2 High Five Cheddar;add 1 HİFAİİ;add 2 Yedigün;add 1 Choco Five Yarım", null],
  ["OT-EN-470 T0", "Crew order please: 2 high five ozel (well done), 1 meat five (whole, dont cut it), 3 pesto pasta (extra parmesan on the side), 2 italiano full sandwich (toasted), 4 pepsi", "", "add 2 High Five Özel;add 1 Meat Five;add 3 Pesto;add 2 İtaliano Tam;add 4 Pepsi", null],
  ["OT-EN-021 T0", "hi! 1 pepperoni well done pls, 1 calzomix cut in 8 slices, and 1 ayran very cold", "", "add 1 Pepperoni;add 1 Calzomix;add 1 Ayran", null],
  ["OT-TR-354 T0", "1 acılı 1 pepperoni 2 pepsi", "", "add 1 Acılı;add 1 Pepperoni;add 2 Pepsi", null],
  ["OT-TR-022 T0", "1 pepperoni iyi pişmiş olsun, 1 akdeniz kırmızı biber olmasın, 2 su, bi de choco five tam ayrı poşette gelsin", "", "add 1 Pepperoni;add 1 Akdeniz;add 2 Su;add 1 Choco Five Tam", null],
  ["OT-TR-308 T0", "3 meat five 1 hifaii 2 seven up", "", "add 3 Meat Five;add 1 HİFAİİ;add 2 Seven Up", null],
  ["OT-TR-349 T0", "abi şey yaz ee bir dört peynirli bol peynirli olsun ee bir pepperoni dilimli gelsin ee bi de 2 seven up yaz", "", "add 1 Dört Peynirli;add 1 Pepperoni;add 2 Seven Up", null],
  ["OT-EN-096 T1", "1 calzopepe n 1 calzomx", "", "add 1 Calzopeppe;add 1 Calzomix", "Hello! Sure, 2 calzones. Which one would you like?\n- HighFive Calzone (550 TL)\n- Peynirli Calzone (550 TL)\n- HighFive Calzone Cheddar (650 TL)"],
  ["OT-EN-262 T1", "and a misir sosis too", "2 Margherita;1 Salamanca;3 Su", "add 1 Mısır Sosis", "Siparisiniz:\n\n  2x Margherita - 900.00 TL\n  1x Salamanca - 400.00 TL\n  3x Su - 135.00 TL\n\nAra Toplam: 1435.00 TL"],
  ["OT-EN-060 T0", "1 half fume cheddar sandwich", "", "add 1 Füme Cheddar Yarım", null],
  ["OT-TR-422 T0", "ee şey makarna istiyorum evladım kremalı mantarlı olanından", "", "add 1 Kremalı Mantarlı", null],
  ["OT-TR-205 T3", "kremalı mantarlı olsun o zaman iki tane", "", "add 2 Kremalı Mantarlı", "Içerige gore Kremalı Mantarlı ve Pesto (400 TL) daha kremali ve yogun oldugu icin genelde daha doyurucu olur. Hafif bir secenek istersen Napolitan ya da Arabiatta (350 TL) uygun olur. Hangisini istersiniz?"],
  ["OT-EN-108 T0", "2 half fume cheddar sandwiches pls", "", "add 2 Füme Cheddar Yarım", null],
  ["OT-TR-348 T0", "2 calzopeppe ikisi de iyi pişmiş 1 arabiatta fazla acı olsun 1 kremalı mantarlı az kremalı 2 su", "", "add 2 Calzopeppe;add 1 Arabiatta;add 1 Kremalı Mantarlı;add 2 Su", null],
  ["OT-HTR-078 T1", "kremalı mantarlı makarna da bir tane az tuzlu olsun", "1 HighFive Calzone", "add 1 Kremalı Mantarlı", "Siparisiniz:\n\n  1x HighFive Calzone - 550.00 TL\n\nAra Toplam: 550.00 TL"],
  ["OT-EN-441 T0", "coach: 2 misir sosis, no corn on them please, the kids hate it", "", "add 2 Mısır Sosis", null],
  ["OT-EN-411 T0", "HELLO 2 KARISIK AND 2 PEPSI", "", "add 2 Karışık;add 2 Pepsi", null],
  ["OT-HEN-072 T0", "uh yeah hi so like can i get uh the pepperonni one", "", "add 1 Pepperoni", null],
  ["OT-EN-357 T0", "Hello, 3 karisik and 3 water please", "", "add 3 Karışık;add 3 Su", null],
  ["OT-EN-201 T0", "hello, 1 high five ozel but please without the smoked meat, only the sucuk", "", "add 1 High Five Özel", null],
  ["OT-HEN-059 T0", "2 mısır sosis pizzas but no corn on them", "", "add 2 Mısır Sosis", null],
  ["OT-HEN-037 T0", "one karışık pizza", "", "add 1 Karışık", null],
  ["OT-EN-113 T0", "hi 1 highfive calzone cheddar and 1 margherita", "", "add 1 HighFive Calzone Cheddar;add 1 Margherita", null],
  ["OT-HEN-082 T0", "just one napolitan pasta for delivery", "", "add 1 Napolitan", null],
  ["OT-EN-205 T2", "ok italiano half. and also salamanca half", "", "add 1 İtaliano Yarım;add 1 Salamanca Yarım", "Özel isteğinizi (not heavy, not expensive) not alacağım. A \"half sandwich\" (Yarım Sandviç) is a smaller, half-portion sandwich, priced lower than our full-size sandwiches. Our full-size options are Salamanca Full (550 TL), Italiano Full (550 TL) and Füme Cheddar Full (650 TL). Would you like a half sandwich, or a full one? If a half, which flavor: Salamanca, Italiano, or Füme Cheddar?"],
  ["OT-TR-422 T3", "ee pesto olsun vazgeçtim son kararım iki tane", "1 Napolitan", "add 2 Pesto;remove 1 Napolitan", "Siparisiniz:\n\n  1x Napolitan - 350.00 TL\n\nAra Toplam: 350.00 TL"],
  ["OT-TR-020 T3", "ee yok ya 3 tane olsun hepimiz 3 kişiyiz", "1 Pepperoni;1 Dört Peynirli;2 Ayran", "add 1 Ayran", "Siparisiniz:\n\n  1x Pepperoni - 500.00 TL\n  1x Dört Peynirli - 500.00 TL\n  2x Ayran - 90.00 TL\n\nAra Toplam: 1090.00 TL"],
  ["OT-EN-068 T2", "bi de 1 büyük ayran", "2 Pepperoni", "add 1 Büyük Ayran", "Siparisiniz:\n\n  2x Pepperoni - 1000.00 TL\n\nAra Toplam: 1000.00 TL"],
  ["OT-HTR-068 T5", "bi de ayran", "1 Anadolu", "add 1 Ayran", "Anadolu pizzadan 1 adet sepetinizde zaten var, toplam 650.00 TL. Başka bir ürün eklemek ister misiniz?"],
  ["OT-HTR-042 T2", "bi de mısır sosis", "1 Pepperoni;1 Dört Peynirli", "add 1 Mısır Sosis", "Siparisiniz:\n\n  1x Pepperoni - 500.00 TL\n  1x Dört Peynirli - 500.00 TL\n\nAra Toplam: 1000.00 TL"],
  ["OT-TR-092 T4", "bi de 2 su", "1 Choco Five Tam", "add 2 Su", "Siparisiniz:\n\n  1x Choco Five Tam - 500.00 TL\n\nAra Toplam: 500.00 TL"],
  ["OT-HTR-096 T3", "ben bi ayran da", "2 Pepperoni;1 Köri;1 Su", "add 1 Ayran", "Siparisiniz:\n\n  2x Pepperoni - 1000.00 TL\n  1x Köri - 350.00 TL\n  1x Su - 45.00 TL\n\nAra Toplam: 1395.00 TL"],
  ["OT-TR-351 T0", "abi 2 meat five 1 büyük ayran", "", "add 2 Meat Five;add 1 Büyük Ayran", null],
  ["OT-TR-245 T1", "arkadaşım yazıyor: ben de bir calzomix ve bir ayran istiyorum", "2 Napolitan", "add 1 Calzomix;add 1 Ayran", "Siparisiniz:\n\n  2x Napolitan - 700.00 TL\n\nAra Toplam: 700.00 TL"],
  ["OT-EN-177 T1", "and 2 pepsi", "1 High Five Özel;1 Karışık;1 Kremalı Mantarlı", "add 2 Pepsi", "Your order:\n\n  1x High Five Özel - 600.00 TL\n  1x Karışık - 550.00 TL\n  1x Kremalı Mantarlı - 400.00 TL\n\nSubtotal: 1550.00 TL"],
  ["OT-HTR-044 T2", "bi tane peynirli calzone ekleyin", "1 Margherita", "add 1 Peynirli Calzone", "Siparisiniz:\n\n  1x Margherita - 450.00 TL\n\nAra Toplam: 450.00 TL\n\nSiparişiniz:\n\n  1x Margherita - 450.00 TL\n\nAra Toplam: 450.00 TL"],
  ["OT-HTR-071 T6", "bi de dört peynirli pizza", "1 Choco Five Tam", "add 1 Dört Peynirli", "Siparisiniz:\n\n  1x Choco Five Tam - 500.00 TL\n\nAra Toplam: 500.00 TL"],
  ["OT-TR-295 T7", "yanına 2 pepsi", "2 Napolitan", "add 2 Pepsi", "Siparisiniz:\n\n  2x Napolitan - 700.00 TL\n\nAra Toplam: 700.00 TL"],
  ["OT-EN-016 T3", "ok and 2 water", "1 Karışık;1 Calzomix", "add 2 Su", "Your order:\n\n  1x Karışık - 550.00 TL\n    Note: Special request: Mantar olmasin (alerji), Mantar kesinlikle olmasin (alerji), hicbir mantar icermemeli\n  1x Calzomix - 550.00 TL\n    Note: Special request: Mantar olmasin (alerji), Mantar kesinlikle olmasin (alerji), hicbir mantar icermemeli\n\nSubtotal: 1100.00 TL\n\nNote: Müşteri mantar alerjisi bildirdi; mantar içeren malzemeler çıkarılmalı."],
  ["OT-TR-284 T3", "2 pepsi de ekle", "2 Füme Cheddar Tam;1 İtaliano Tam", "add 2 Pepsi", "Siparisiniz:\n\n  2x Füme Cheddar Tam - 1300.00 TL\n    Not: Ozel istek: yarim az gelir olmasin, tam olsun\n  1x İtaliano Tam - 550.00 TL\n\nAra Toplam: 1850.00 TL"],
  ["OT-TR-410 T3", "yanına iki ayran", "1 Peynirli Calzone;1 HighFive Calzone", "add 2 Ayran", "Siparisiniz:\n\n  1x Peynirli Calzone  - 550.00 TL\n  1x HighFive Calzone - 550.00 TL\n\nAra Toplam: 1100.00 TL"],
  ["OT-EN-286 T2", "also drop one cazip, 1 is enough", "2 Cazip Pizza;1 Salamanca;3 Ayran", "set 1 Cazip Pizza", "Your order:\n\n  2x Cazip Pizza - 800.00 TL\n  1x Salamanca - 400.00 TL\n  3x Ayran - 135.00 TL\n\nSubtotal: 1335.00 TL"],
  ["OT-HTR-071 T5", "aslında tam olanı alayım yarım küçük kalır", "1 Choco Five Yarım", "add 1 Choco Five Tam;remove 1 Choco Five Yarım", "Siparisiniz:\n\n  1x Choco Five Yarım - 300.00 TL\n\nAra Toplam: 300.00 TL\n\nNot: Minimum sipariş tutarı 400.00 TL. Mevcut sepetiniz: 300.00 TL"],
  ["OT-TR-428 T6", "pepsilerden birini de iptal", "1 Acılı;1 Pepperoni;2 Pepsi", "set 1 Pepsi", "Mantar sevmediğinizi not aldım. Karışık pizzayı şu an siparişinizde görmüyorum; isterseniz farklı bir pizza seçebilirsiniz. Hangi pizzayı istersiniz: Kremalı Mantarlı (400 TL), Margherita Mantarlı (500 TL) veya Karışık (550 TL)?\n\nSiparişiniz:\n\n  1x Acılı - 550.00 TL\n  1x Pepperoni - 500.00 TL\n  2x Pepsi - 260.00 TL\n\nAra Toplam: 1310.00 TL"],
  ["OT-EN-408 T3", "wait no, ice tea lemon 🍋 mango is sooo sweet", "1 Acılı;1 İceTea Mango", "add 1 İceTea Limon;remove 1 İceTea Mango", "Your order:\n\n  1x Acılı (ekstra cheddar) - 610.00 TL\n  1x İceTea Mango - 130.00 TL\n\nSubtotal: 740.00 TL"],
  ["OT-EN-179 T2", "and only one water", "1 Margherita Mantarlı;1 Dört Peynirli;2 Su", "set 1 Su", "Your order:\n\n  1x Margherita Mantarlı - 500.00 TL\n  1x Dört Peynirli - 500.00 TL\n  2x Su - 90.00 TL\n\nSubtotal: 1090.00 TL"],
  ["OT-HTR-044 T1", "1 tanesini iptal edin", "2 Margherita", "set 1 Margherita", "Siparisiniz:\n\n  2x Margherita - 900.00 TL\n\nAra Toplam: 900.00 TL"],
  ["OT-EN-177 T3", "too expensive. remove the kremali mantarli", "1 Kremalı Mantarlı;2 Pepsi;1 High Five Özel;1 Karışık", "remove 1 Kremalı Mantarlı", "Your cart total is 1810.00 TL for 1x Kremalı Mantarlı, 2x Pepsi, 1x High Five Özel and 1x Karışık. Payment is made at the door in cash or by card once you confirm the order."],
  ["OT-EN-177 T4", "ok and one pepsi less too", "2 Pepsi;1 High Five Özel;1 Karışık", "set 1 Pepsi", "Your order:\n\n  2x Pepsi - 260.00 TL\n  1x High Five Özel - 600.00 TL\n  1x Karışık - 550.00 TL\n\nSubtotal: 1410.00 TL"],
];

test(`false positives: ${PASSED.length} turns of passed conversations go through unchanged`, () => {
  const bad: string[] = [];
  for (const [id, msg, cart, ops, last] of PASSED) {
    const r = run(msg, { cart, ops, last });
    if (r.after !== r.before || r.ask) bad.push(`${id} "${msg}": ${r.before} → ${r.after} ask=${r.ask} ${r.reasons.map((x) => `${x.rule} ${x.op.name}: ${x.why}`).join(' | ')}`);
  }
  assert.deepEqual(bad, []);
  assert.ok(PASSED.length >= 25);
});

// ================================================================ wiring: NLU_DAYANAK switch in the orchestrator

const fake = prismaClient as unknown as FakePrisma;
const restores: Array<() => void> = [];
function stub(obj: object, key: string, impl: (...args: any[]) => unknown) {
  const target = obj as Record<string, unknown>;
  const orig = target[key];
  target[key] = (...args: any[]) => impl(...args);
  restores.push(() => (target[key] = orig));
}
afterEach(() => {
  while (restores.length) restores.pop()!();
  fake.__reset();
  delete process.env.NLU_DAYANAK;
});

/** TR-057 turn 1: cart 2 İtaliano Yarım, "yarım az gelir tam yapın", the model adds 2 İtaliano Tam. */
async function tr057(extract?: () => Promise<unknown>) {
  const yarim = byName.get('İtaliano Yarım')!;
  const tam = byName.get('İtaliano Tam')!;
  const draft = {
    id: 'o1',
    status: 'DRAFT',
    notes: null,
    items: [{ id: 'l1', menuItemId: yarim.menuItemId, menuItemName: yarim.name, qty: 2, unitPrice: 350, optionsJson: null, extrasJson: null, notes: null }],
  };
  stub(menuService, 'getPublishedMenu', async () => null);
  stub(modelRouterService, 'isEnabled', () => false);
  stub(intentAnalysisService, 'analyze', async () => null);
  stub(llmExtractorService, 'isAvailable', () => true);
  stub(menuCandidateService, 'findCandidates', async () => [
    { menuItemId: tam.menuItemId, name: tam.name, category: 'Sandviç', basePrice: 550, synonymsMatched: [], score: 0.5 },
  ]);
  stub(menuCandidateService, 'getOptionGroupsForItems', async () => new Map());
  stub(preferencesService, 'getPreferences', async () => null);
  stub(llmExtractorService, 'extractOrder', extract ?? (async () => ({
    items: [{ menuItemId: tam.menuItemId, qty: 2, action: 'add', optionSelections: [], extras: [], notes: null, itemConfidence: 0.9 }],
    missingFields: [],
    confidence: 0.9,
    clarificationQuestion: null,
    orderNotes: null,
  })));
  stub(claudeClientService, 'generateReply', async () => null);
  stub(trainingCaptureService, 'capture', () => undefined);
  fake.__handlers.order = {
    findFirst: async () => draft,
    update: async () => draft,
    findUnique: async () => draft,
  };
  fake.__handlers.menuItem = {
    findMany: async () => [
      { id: yarim.menuItemId, name: yarim.name, category: 'Sandviç', description: null },
      { id: tam.menuItemId, name: tam.name, category: 'Sandviç', description: null },
    ],
  };
  fake.__handlers.message = { findMany: async () => [{ direction: 'OUT', text: SUMMARY('2 İtaliano Yarım'), kind: 'TEXT' }] };
  const result = await nluOrchestratorService.processMessage('t1', 'c1', 'm1', 'yarım az gelir tam yapın');
  const upd = fake.__calls.find((c) => c.model === 'order' && c.method === 'update');
  const lines = (upd?.args?.data?.items?.create ?? []).map((i: any) => `${i.qty} ${i.menuItemName}`).sort().join(';');
  const intent = fake.__calls.find((c) => c.model === 'orderIntent' && c.method === 'create')?.args?.data?.extractedJson;
  return { lines, intent, result };
}

test('wiring: switch off (default) — the old path, no grounding record (TR-057: 2 Yarım stay, the unspoken-quantity rule adds 1 Tam)', async () => {
  const { lines, intent } = await tr057();
  assert.equal(lines, '1 İtaliano Tam;2 İtaliano Yarım');
  assert.equal(intent?._grounding, undefined);
});

test('wiring: NLU_DAYANAK=1 — the change is applied as a change and the reasons are stored on the order intent', async () => {
  process.env.NLU_DAYANAK = '1';
  const { lines, intent } = await tr057();
  assert.equal(lines, '2 İtaliano Tam');
  assert.equal(intent?._grounding?.reasons?.[0]?.rule, 'R4');
  assert.equal(intent?._grounding?.ask, null);
});

test('timeout (model did not answer twice): "a short hiccup, please resend" — never "did not understand", no hand-off, cart untouched', async () => {
  const { lines, result } = await tr057(async () => {
    throw new HaikuUnavailableError('timeout');
  });
  assert.equal(result.success, true);
  assert.equal(result.needsAgentHandoff, undefined);
  assert.equal(result.clarificationQuestion, TEMPLATES.temporaryGlitch);
  assert.equal(lines, '', 'no cart write');
  assert.equal(toEnglish(TEMPLATES.temporaryGlitch), 'Sorry, there was a short hiccup. Could you send your message again?');
});
