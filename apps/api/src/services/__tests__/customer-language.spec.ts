/**
 * Customer language (owner decision 28.11.2026): a customer who writes English
 * gets the bot's fixed messages and buttons in English; a Turkish customer sees
 * no change. The DB row keeps the Turkish text the flow built (history checks
 * look for Turkish markers); payloadJson.sentText holds what was sent.
 *
 * Run: node scripts/test-api.mjs customer-language
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage, customerLanguageService } from '../customer-language.service';
import { toEnglish, titleToEnglish, buttonsToEnglish } from '../customer-text-en';
import { TEMPLATES, optionSelectionPrompt } from '../message-templates';
import { WHATSAPP_KVKK_MESSAGE } from '../legal-texts';
import { whatsappService } from '../whatsapp.service';
import { inboxService } from '../inbox.service';
import { whatsappProviderService } from '../whatsapp-provider.service';
import { whatsappConfigService } from '../whatsapp-config.service';
import { isUndoLastChangeIntent } from '../nlu/flow-text-signals';

const restores: Array<() => void> = [];
function stub(obj: object, key: string, impl: (...args: any[]) => unknown): Array<any[]> {
  const target = obj as Record<string, unknown>;
  const orig = target[key];
  const calls: Array<any[]> = [];
  target[key] = (...args: any[]) => {
    calls.push(args);
    return impl(...args);
  };
  restores.push(() => {
    target[key] = orig;
  });
  return calls;
}
afterEach(() => {
  while (restores.length) restores.pop()!();
});

// ---------------------------------------------------------------- detection

test('detectLanguage: clear English / Turkish, ambiguous stays null', () => {
  assert.equal(detectLanguage("Hi, I'd like to order two pizzas please"), 'en');
  assert.equal(detectLanguage('I want 2 margherita and 1 ayran'), 'en');
  assert.equal(detectLanguage('can I get a large pizza please'), 'en');
  assert.equal(detectLanguage('yes please'), null); // weak words alone never decide
  assert.equal(detectLanguage('2 margherita 1 ayran istiyorum'), 'tr');
  assert.equal(detectLanguage('merhaba, bir gurme pizza alabilir miyim'), 'tr');
  assert.equal(detectLanguage('tamam'), 'tr');
  // a Turkish customer's "ok" / "thanks" / dish name never flips to English
  assert.equal(detectLanguage('ok'), null);
  assert.equal(detectLanguage('thanks'), null);
  assert.equal(detectLanguage('2 margherita'), null);
  assert.equal(detectLanguage('Atatürk Mah. Cumhuriyet Cad. No:12 Daire:5'), null);
  assert.equal(detectLanguage('👍'), null);
  // review 28.11: addresses, dish names and courtesy words never switch a Turkish customer
  for (const t of [
    'Atatürk Cad. No: 12 Daire No: 5', 'Gül Sok. No 5 Kat 2 Daire No 3', 'is yeri No 5', 'No:5 D:3 Can Apt',
    'thank you', 'extra cheese', 'Mac and Cheese', '2 meat five 1 water', 'Hilton Hotel Room 305', 'no onion please',
  ]) {
    assert.notEqual(detectLanguage(t), 'en', t);
  }
});

test('observe: sticky language, back to Turkish only on clear evidence', async () => {
  const id = 'conv-lang-1';
  await customerLanguageService.reset(id);
  assert.equal(await customerLanguageService.get(id), 'tr');
  assert.equal(await customerLanguageService.observe(id, 'hello, can I get a pizza'), 'en');
  assert.equal(await customerLanguageService.observe(id, '1 Acılı'), 'en');
  assert.equal(await customerLanguageService.observe(id, 'tamam'), 'en'); // one Turkish word: stays
  assert.equal(await customerLanguageService.observe(id, 'tamam bir de ayran ekle'), 'tr');
  await customerLanguageService.reset(id);
});

// ---------------------------------------------------------------- translation

test('toEnglish: fixed templates and dynamic lines', () => {
  assert.match(toEnglish(WHATSAPP_KVKK_MESSAGE), /^To prepare your order, some of your personal data is processed\./);
  assert.match(toEnglish(TEMPLATES.locationRequest), /^Please share your delivery location/);
  assert.equal(toEnglish(TEMPLATES.addressConfirmButtons.body), 'Is this address correct?');
  assert.equal(toEnglish(TEMPLATES.askSaveAddressButtons.body), 'Would you like to save this address?');

  const summary = TEMPLATES.orderSummary(
    [{ name: "2'li Gurme Pizza", qty: 1, price: 760, options: ['Pepperoni', 'Acılı'], notes: 'Ozel istek: Mantar olmasin' }],
    760,
    50,
  );
  const en = toEnglish(summary);
  assert.match(en, /^Your order:/);
  assert.match(en, /1x 2'li Gurme Pizza \(Pepperoni, Acılı\) - 760\.00 TL/); // menu names untouched
  assert.match(en, /Note: Special request: Mantar olmasin/);
  assert.match(en, /Subtotal: 760\.00 TL\nDelivery fee: 50\.00 TL\nTotal: 810\.00 TL/);

  const cash = toEnglish(TEMPLATES.cashConfirmed(42));
  assert.equal(cash, '*Your order has been placed!*\n\nOrder no: #42\nPayment: cash on delivery\nWaiting for the restaurant to confirm...');

  assert.equal(
    toEnglish(optionSelectionPrompt("2'li Efsane Pizza", 1, 'Efsane Pizza Seçimi')),
    "2'li Efsane Pizza\n1. Efsane Pizza selection:\n_Pick one from the Options list or type its name._",
  );
  assert.equal(
    toEnglish(optionSelectionPrompt("2'li Gurme Pizza + İçecek", 3, 'İçecek')),
    "2'li Gurme Pizza + İçecek\n3. Choose your İçecek:\n_Pick one from the Options list or type its name._",
  );
  assert.match(toEnglish(TEMPLATES.locationConfirmed('Akçakoca', 30, 1.2)), /^Your order will be delivered from our \*Akçakoca\* branch\.\nDistance: 1\.2 km\nDelivery fee: 30\.00 TL$/);
  assert.equal(toEnglish('Siparişinizi nasıl almak istersiniz?'), 'How would you like to get your order?');
});

test('toEnglish: English and unknown text pass through unchanged', () => {
  for (const t of ['Sure, the Margherita is 400 TL.', 'Merhaba Ali, bugün nasılsın?', '']) {
    assert.equal(toEnglish(t), t);
  }
});

test('option list rows are menu data and never translated', async () => {
  const { sectionsToEnglish } = await import('../customer-text-en');
  const out = sectionsToEnglish([{ title: 'Seçenekler', rows: [{ id: 'opt_Diger', title: 'Diger' }, { id: 'new_address', title: 'Yeni Adres' }] }]);
  assert.equal(out[0].rows[0].title, 'Diger');
  assert.equal(out[0].rows[1].title, 'New address');
});

test('buttons: titles by wording, ids unchanged, within WhatsApp limits', () => {
  const b = buttonsToEnglish([...TEMPLATES.orderConfirmButtons.buttons, ...TEMPLATES.paymentMethodButtons.buttons]);
  assert.deepEqual(b.map((x) => x.id), ['confirm_order', 'cancel_order', 'pay_cash', 'pay_card_door', 'pay_card_online']);
  assert.deepEqual(b.map((x) => x.title), ['Confirm', 'Cancel', 'Cash on delivery', 'Card on delivery', 'Online card payment']);
  assert.equal(titleToEnglish('Ekle 650 TL'), 'Add 650 TL');
  assert.equal(titleToEnglish('Pepperoni'), 'Pepperoni');
  for (const t of [
    "Gel Al'a Geç", 'Başka Konum Gönder', 'Adresimi Yazayım', 'Bu adresle devam', 'Evet, ekle', 'Hayır, eklemeyin',
    'Evet, Doğru', 'Hayır, Değiştir', 'Evet, Kaydet', 'Nakit (kasada)', 'Kart (kasada)', 'Gel Al', 'Paket Servis',
  ]) {
    assert.ok(titleToEnglish(t).length <= 20, t);
    assert.notEqual(titleToEnglish(t), t, t);
  }
});

test('English undo word is understood (the English hint tells the customer to type "undo")', () => {
  assert.equal(isUndoLastChangeIntent('undo'), 'undo');
  assert.equal(isUndoLastChangeIntent('please undo that'), 'undo');
});

// ---------------------------------------------------------------- send layer

function sendStubs() {
  const created: any[] = [];
  const provider: any[] = [];
  stub(inboxService, 'getConversation', async () => ({ customerPhone: 'chatbot-test' }));
  stub(inboxService, 'createMessage', async (_t: string, _c: string, _d: string, _k: string, text: string, payload: any) => {
    created.push({ text, payload });
    return { id: `m${created.length}` };
  });
  stub(whatsappConfigService, 'getDecryptedConfig', async () => null);
  stub(whatsappProviderService, 'sendText', async (_to: string, text: string) => {
    provider.push({ text });
    return { messageId: 'x' };
  });
  stub(whatsappProviderService, 'sendInteractiveButtons', async (_to: string, body: string, buttons: any) => {
    provider.push({ body, buttons });
    return { messageId: 'x' };
  });
  stub(whatsappProviderService, 'sendListMessage', async (_to: string, body: string, buttonText: string, sections: any) => {
    provider.push({ body, buttonText, sections });
    return { messageId: 'x' };
  });
  return { created, provider };
}

test('send layer: English conversation gets English, DB keeps the Turkish text', async () => {
  const id = 'conv-lang-2';
  await customerLanguageService.reset(id);
  await customerLanguageService.observe(id, 'hi, I would like a pizza please');
  const { created, provider } = sendStubs();

  await whatsappService.sendInteractiveButtons('t1', id, TEMPLATES.addressConfirmButtons.body, TEMPLATES.addressConfirmButtons.buttons);
  assert.equal(provider[0].body, 'Is this address correct?');
  assert.deepEqual(provider[0].buttons.map((b: any) => b.title), ['Yes, correct', 'No, change it']);
  assert.equal(created[0].text, 'Bu adres doğru mu?');
  assert.equal(created[0].payload.sentText, 'Is this address correct?');

  await whatsappService.sendListMessage('t1', id, optionSelectionPrompt('X', 1, 'İçecek'), 'Seçenekler', [
    { title: 'İçecek', rows: [{ id: 'o1', title: 'Pepsi' }] },
  ]);
  assert.equal(provider[1].buttonText, 'Options');
  assert.equal(provider[1].sections[0].rows[0].title, 'Pepsi');

  // an agent's message is never rewritten
  await whatsappService.sendText('t1', id, 'Siparişiniz:', 'user-1');
  assert.equal(provider[2].text, 'Siparişiniz:');
  await customerLanguageService.reset(id);
});

test('send layer: Turkish conversation is byte-identical (no sentText)', async () => {
  const id = 'conv-lang-3';
  await customerLanguageService.reset(id);
  await customerLanguageService.observe(id, 'merhaba bir pizza istiyorum');
  const { created, provider } = sendStubs();
  await whatsappService.sendInteractiveButtons('t1', id, TEMPLATES.addressConfirmButtons.body, TEMPLATES.addressConfirmButtons.buttons);
  await whatsappService.sendText('t1', id, TEMPLATES.locationRequest);
  assert.equal(provider[0].body, 'Bu adres doğru mu?');
  assert.deepEqual(provider[0].buttons, TEMPLATES.addressConfirmButtons.buttons);
  assert.equal(provider[1].text, TEMPLATES.locationRequest);
  assert.equal(created[0].payload.sentText, undefined);
  assert.equal(created[1].payload.sentText, undefined);
  await customerLanguageService.reset(id);
});

// ---------------------------------------------------------------- 30.11 ikinci ücretsiz tur: tek dil, her giden metin

import { UNTRANSLATED_FALLBACK_EN } from '../whatsapp.service';

test('30.11 detectLanguage: English food words decide only next to another English word', () => {
  assert.equal(detectLanguage('i want the curry'), 'en');
  assert.equal(detectLanguage('can i get the spicy one with water'), 'en');
  // review 30.11: English menu names with «and / with» never flip a Turkish customer
  for (const t of ['Spicy Chicken Burger', 'Mac and Cheese', 'no onion please', '2 meat five 1 water', 'extra cheese',
    '1 Chicken and Cheese Burger lütfen', '2 Spicy Chicken Wings and Fries alayım', 'Mac and Cheese ve Chicken Burger',
    'Chicken Burger with Cheese', 'Tuna Salad with Corn', 'Big Mac and Fries', '1 spicy pizza and 1 meat five']) {
    assert.notEqual(detectLanguage(t), 'en', t);
  }
  assert.equal(detectLanguage('2 cheese burger ve 1 ayran istiyorum'), 'tr');
});

test('30.11 send layer: a Turkish model text never reaches an English conversation; English and fixed texts pass', async () => {
  const id = 'conv-lang-net';
  await customerLanguageService.reset(id);
  await customerLanguageService.observe(id, 'hi, i would like to order a pizza please');
  const s = sendStubs();
  await whatsappService.sendText('t1', id, 'Extra cheddar eklemek istediginizi anladim, ancak menude extra cheddar secenegi bulunmuyor. Isterseniz siparis notuna ekleyeyim mi?');
  await whatsappService.sendText('t1', id, 'Your current cart total is 900.00 TL for 2x Margherita.');
  await whatsappService.sendText('t1', id, TEMPLATES.orderCancelled);
  const out = s.provider.map((p) => p.text);
  assert.equal(out[0], UNTRANSLATED_FALLBACK_EN);
  assert.equal(out[1], 'Your current cart total is 900.00 TL for 2x Margherita.');
  assert.notEqual(out[2], UNTRANSLATED_FALLBACK_EN);
  assert.ok(!/iptal edildi/.test(out[2]), out[2]);
  // the DB row keeps what the flow built (history checks read Turkish)
  assert.match(s.created[0].text, /Extra cheddar eklemek/);
});

test('30.11 send layer: Turkish conversation and agent messages are untouched', async () => {
  const id = 'conv-lang-net-tr';
  await customerLanguageService.reset(id);
  const s = sendStubs();
  const tr = 'Ekstra cheddar menüde yok, isterseniz nota ekleyeyim mi?';
  await whatsappService.sendText('t1', id, tr);
  assert.equal(s.provider[0].text, tr);
  await customerLanguageService.observe(id, 'hi, i would like to order a pizza please');
  await whatsappService.sendText('t1', id, tr, 'user-1');
  assert.equal(s.provider[1].text, tr);
});

test('30.11 send layer: a translated summary with a long Turkish kitchen note is kept, never replaced', async () => {
  const id = 'conv-lang-net-note';
  await customerLanguageService.reset(id);
  await customerLanguageService.observe(id, 'hi, i would like to order a pizza please');
  const s = sendStubs();
  const summary = 'Siparişiniz:\n\n  1x Margherita - 450.00 TL\n    Not: Özel istek: çok az pişmiş olsun, soğan olmasın, bol peynir olsun lütfen\n\nAra Toplam: 450.00 TL';
  await whatsappService.sendText('t1', id, summary);
  assert.notEqual(s.provider[0].text, UNTRANSLATED_FALLBACK_EN);
  assert.match(s.provider[0].text, /Your order:/);
});

test('review3 #9: an English text with a Turkish dish name is never replaced by the fallback', async () => {
  const id = 'conv-lang-net-dish';
  await customerLanguageService.reset(id);
  await customerLanguageService.observe(id, 'hi, i would like to order a pizza please');
  const s = sendStubs();
  for (const t of ['Köfte ve Patates is 250 TL.', 'Tavuk Şiş ve Pilav: 280 TL', 'Karışık Pizza: domates sos, sucuk, biber ve zeytin.']) {
    await whatsappService.sendText('t1', id, t);
  }
  assert.ok(s.provider.every((p) => p.text !== UNTRANSLATED_FALLBACK_EN), JSON.stringify(s.provider));
});
