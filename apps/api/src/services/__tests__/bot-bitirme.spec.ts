/**
 * 30.11 bitirme turu — holdout2 (görülmemiş 200) kusurlarının kökleri:
 *  - İngilizce ürün / seçenek adı menüyle eşlenmiyordu («curry» = Köri tek
 *    başına 6 konuşma, «7up», «the spicy one», «mushroom margherita»);
 *  - tarif («the pineapple one», «ananaslı olan») ürün açıklamasına bağlanmıyordu;
 *  - paket adımında / ek satışta gerekçeli iptal («iptal et bırak», «cancel
 *    this», «cancel it, sorry. let me start over») paketi / eski sepeti
 *    bırakıyordu;
 *  - İngilizce müşteriye Türkçe ek satış metni gidiyordu.
 * Hepsi LLM'siz (anahtar yok, sahte prisma).
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { parseOptionPicks, parseOptionEdit } from '../nlu/option-answer';
import { translateFoodWords, pickDescribedOption, hasDescriptorCue } from '../nlu/menu-lexicon';
import { parseConfiguredOptionSwap } from '../nlu/option-swap';
import { turkishNlpService } from '../nlu/turkish-nlp.service';
import { conversationFlowService } from '../conversation-flow.service';
import { inboxService } from '../inbox.service';
import { whatsappService } from '../whatsapp.service';
import { billingService } from '../billing.service';
import { storeService } from '../store.service';
import { orderService } from '../order.service';
import { savedAddressService } from '../saved-address.service';
import { upsellService } from '../upsell.service';
import { haikuGatewayService } from '../ai/haiku-gateway.service';
import { TEMPLATES } from '../message-templates';
import type { MessageDto, WhatsAppWebhookPayload } from '@whatres/shared';

const fake = prismaClient as unknown as FakePrisma;
const restores: Array<() => void> = [];
function stub(obj: object, key: string, impl: (...args: any[]) => unknown): void {
  const t = obj as Record<string, unknown>;
  const orig = t[key];
  t[key] = impl;
  restores.push(() => {
    t[key] = orig;
  });
}
afterEach(() => {
  while (restores.length) restores.pop()!();
  fake.__reset();
});

const names = (xs: string[]) => xs.map((name) => ({ name }));
const MAKARNA = names(['Napolitan', 'Arabiatta', 'Köri', 'Pesto', 'Kremalı Mantarlı']);
const GURME = names(['Akdeniz', 'Dört Peynirli', 'Margherita Mantarlı', 'Pepperoni', 'Acılı', 'Karışık', 'Peynir Mantarlı']);
const ICECEK = names(['Su', 'Pepsi', 'Damla Su', 'İceTea Mango', 'İceTea Limon', 'İceTea Şeftali', 'Seven Up', 'Tropicana (M. Suyu)', 'Ayran', 'Yedigün', 'Büyük Ayran']);
const EFSANE = names(['High Five Özel', 'Anadolu', 'HİFAİİ', 'High Five Cheddar', 'Meat Five']);
const EFSANE_DESC: Record<string, string> = {
  'High Five Özel': 'Domates sos, mozzarella, sucuk, füme et, biber.',
  Anadolu: 'Domates sos, mozzarella üstüne, köfte parçacıkları ve eşsiz yoğurt lezzetiyle',
  HİFAİİ: 'Pizzada ananas mı olur demeyin, eşsiz san marzano domatesi üzerinde mozzarella ve ananasın tatlılığı',
  'High Five Cheddar': 'San Marzano domates sos, füme antrikot,cheddar ve mozarella peyniri .',
  'Meat Five': '',
};

// ---------------------------------------------------------------- shared English food words

test('lexicon: English food words read as the Turkish menu words; Turkish text only folded', () => {
  assert.equal(translateFoodWords('1 curry pasta'), '1 kori pasta');
  assert.equal(translateFoodWords('four cheese'), 'dort peynirli');
  assert.equal(translateFoodWords('7up'), 'seven up');
  assert.equal(translateFoodWords('the pineapple one'), 'the ananas one');
  assert.equal(translateFoodWords('Dört peynirli bi tane'), 'dort peynirli bi tane');
  assert.ok(turkishNlpService.expandSlang('curry pasta').some((t) => t.includes('kori')));
  assert.ok(turkishNlpService.expandSlang('mediterranean pizza').some((t) => t.includes('akdeniz')));
});

test('option step: English names of open options (holdout2 EN)', () => {
  assert.deepEqual(parseOptionPicks('curry', MAKARNA), ['Köri']);
  assert.deepEqual(parseOptionPicks('neapolitan', MAKARNA), ['Napolitan']);
  assert.deepEqual(parseOptionPicks('arrabiata', MAKARNA), ['Arabiatta']);
  assert.deepEqual(parseOptionPicks('creamy mushroom', MAKARNA), ['Kremalı Mantarlı']);
  assert.deepEqual(parseOptionPicks('the spicy one', GURME), ['Acılı']);
  assert.deepEqual(parseOptionPicks('four cheese', GURME), ['Dört Peynirli']);
  assert.deepEqual(parseOptionPicks('7up', ICECEK), ['Seven Up']);
  assert.deepEqual(parseOptionPicks('water', ICECEK), ['Su']);
  assert.deepEqual(parseOptionPicks('mediterranean', GURME), ['Akdeniz']);
  assert.deepEqual(parseOptionPicks('meat five', EFSANE), ['Meat Five']);
  assert.deepEqual(parseOptionPicks('high five special', EFSANE), ['High Five Özel']);
});

test('option step: words in English order, longest name first (Margherita ≠ Margherita Mantarlı)', () => {
  assert.deepEqual(parseOptionPicks('mushroom margherita', GURME), ['Margherita Mantarlı']);
  const eko = names(['Margherita', 'Margherita Mantarlı', 'Salamanca']);
  assert.deepEqual(parseOptionPicks('mushroom margherita', eko), ['Margherita Mantarlı']);
  assert.deepEqual(parseOptionPicks('margherita', eko), ['Margherita']);
});

test('option step: Turkish answers unchanged; no guess from unrelated words', () => {
  assert.deepEqual(parseOptionPicks('ilk menüde pesto pesto köri', MAKARNA), ['Pesto', 'Pesto', 'Köri']);
  assert.deepEqual(parseOptionPicks('sucuklu olsun', ICECEK), []);
  assert.deepEqual(parseOptionPicks('how much is it', GURME), []);
  assert.deepEqual(parseOptionPicks('hot water', ICECEK), ['Su']);
});

test('option step: "actually swap the curry for pesto" takes Köri back, adds Pesto', () => {
  const e = parseOptionEdit('actually swap the curry for pesto', MAKARNA, [
    { name: 'Arabiatta' },
    { name: 'Köri' },
  ]);
  assert.deepEqual(e.add, ['Pesto']);
  assert.deepEqual(e.remove, ['Köri']);
});

test('summary swap: English food word for a configured option ("swap the curry for pesto")', () => {
  const lines = [
    {
      options: [
        { groupName: 'Makarna Seçimi (2x)', optionName: 'Arabiatta' },
        { groupName: 'Makarna Seçimi (2x)', optionName: 'Köri' },
      ],
      groups: [{ name: 'Makarna Seçimi (2x)', options: MAKARNA.map((o) => ({ ...o, priceDelta: 0 })) }],
    },
  ];
  const r = parseConfiguredOptionSwap('swap the curry for pesto', lines);
  assert.ok(r && r.length === 1, JSON.stringify(r));
  assert.equal(r![0].from, 'Köri');
  assert.equal(r![0].to.name, 'Pesto');
});

// ---------------------------------------------------------------- described pick

const efsaneDescribed = EFSANE.map((o) => ({ name: o.name, description: EFSANE_DESC[o.name] }));

test('described pick: one option holds every describing word → that option', () => {
  assert.equal(pickDescribedOption('the pineapple one', efsaneDescribed), 'HİFAİİ');
  assert.equal(pickDescribedOption('pineapple one', efsaneDescribed), 'HİFAİİ');
  assert.equal(pickDescribedOption('ananaslı olan', efsaneDescribed), 'HİFAİİ');
  assert.equal(pickDescribedOption('köfteli yoğurtlu olan', efsaneDescribed), 'Anadolu');
  assert.equal(pickDescribedOption('the one with meatballs', efsaneDescribed), 'Anadolu');
});

test('described pick: two options or none fit → null (ask, never guess); no cue → null', () => {
  // füme: High Five Özel AND High Five Cheddar
  assert.equal(pickDescribedOption('the smoked one', efsaneDescribed), null);
  assert.equal(pickDescribedOption('the one with tuna', efsaneDescribed), null);
  assert.equal(pickDescribedOption('pineapple', efsaneDescribed), null);
  assert.ok(!hasDescriptorCue('how spicy is it'));
  const calzone = [
    { name: 'HighFive Calzone', description: 'Domates Sos, Mozzarella, Füme Et, Biber' },
    { name: 'Peynirli Calzone', description: 'Mozzarella, Cheddar. Parmesan' },
    { name: 'HighFive Calzone Cheddar', description: 'Domates Sos, Mozzarella, Cheddar, Füme Et, Biber' },
  ];
  assert.equal(pickDescribedOption('the one with cheddar and smoked meat', calzone), 'HighFive Calzone Cheddar');
});

// ---------------------------------------------------------------- flow: OPTION_SELECTION

type Sent = { method: string; body: string };

function setupPack(menuItem: any, extraHandlers: (f: FakePrisma) => void = () => undefined) {
  const sent: Sent[] = [];
  const conv: Record<string, any> = {
    id: 'c1', tenantId: 't1', phase: 'ORDER_COLLECTING', status: 'OPEN', customerPhone: '905551112233',
    kvkkConsentAt: new Date(), activeOrderId: 'o1', flowSubState: 'OPTION_SELECTION', flowMetadata: null,
  };
  const line: Record<string, any> = { id: 'li1', orderId: 'o1', menuItemId: menuItem.id, menuItemName: menuItem.name, qty: 1, unitPrice: 1199, optionsJson: [], notes: null, createdAt: new Date() };
  const order: Record<string, any> = { id: 'o1', tenantId: 't1', conversationId: 'c1', status: 'DRAFT', totalPrice: 1199, notes: null, items: [line], createdAt: new Date() };
  stub(inboxService, 'getConversationRaw', async () => conv);
  stub(inboxService, 'updateConversationPhase', async (_t: string, _c: string, p: string) => {
    conv.phase = p;
  });
  stub(inboxService, 'getConversationGeoCheck', async () => null);
  stub(billingService, 'isSubscriptionActive', async () => ({ active: true }));
  stub(storeService, 'areAllStoresClosed', async () => false);
  stub(orderService, 'findActiveOrderForConversation', async () => null);
  stub(orderService, 'getOrder', async () => order);
  stub(savedAddressService, 'getByCustomerPhone', async () => []);
  for (const m of ['sendText', 'sendInteractiveButtons', 'sendListMessage', 'sendLocationRequest']) {
    stub(whatsappService, m, async (_t: string, _c: string, body: string) => {
      sent.push({ method: m, body });
    });
  }
  fake.__handlers.conversationLock = { findUnique: async () => null };
  fake.__handlers.conversation = {
    update: async (a: any) => Object.assign(conv, a.data),
    updateMany: async (a: any) => (Object.assign(conv, a.data), { count: 1 }),
    findUnique: async () => ({ flowMetadata: conv.flowMetadata }),
  };
  fake.__handlers.orderItem = {
    findFirst: async () => line,
    findMany: async () => [line],
    update: async (a: any) => Object.assign(line, a.data),
  };
  fake.__handlers.menuItem = {
    findUnique: async () => menuItem,
    findMany: async (a: any) =>
      a?.select?.description
        ? EFSANE.filter((o) => (a.where?.name?.in ?? []).includes(o.name)).map((o) => ({ name: o.name, description: EFSANE_DESC[o.name] }))
        : [],
  };
  fake.__handlers.order = {
    findFirst: async () => order,
    findUnique: async () => order,
    update: async (a: any) => Object.assign(order, a.data),
    updateMany: async (a: any) => (Object.assign(order, a.data), { count: 1 }),
  };
  fake.__handlers.orderIntent = { findFirst: async () => null };
  extraHandlers(fake);
  return { sent, conv, line, order };
}

let seq = 0;
function send(text: string) {
  const message = { id: `bb${++seq}`, kind: 'TEXT', text, direction: 'IN' } as unknown as MessageDto;
  return conversationFlowService.handleIncomingMessage('t1', 'c1', message, { from: 'x', type: 'text', text: { body: text } } as WhatsAppWebhookPayload);
}

const EFSANE_PACK = {
  id: 'mi-2e',
  name: "2'li Efsane Pizza + İçecek + Tatlı",
  versionId: 'v1',
  optionGroups: [
    { group: { name: 'Efsane Pizza Seçimi (2x)', required: true, minSelect: 2, maxSelect: 2, options: EFSANE.map((o) => ({ ...o, priceDelta: 0 })) } },
    { group: { name: 'İçecek Seçimi (2x)', required: true, minSelect: 2, maxSelect: 2, options: ICECEK.map((o) => ({ ...o, priceDelta: 0 })) } },
  ],
};

test('flow: "meat five" then "the pineapple one" fills both pizza steps (HİFAİİ by its description)', async () => {
  const f = setupPack(EFSANE_PACK);
  await send('meat five');
  await send('the pineapple one');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Meat Five', 'HİFAİİ']);
  const out = f.sent.map((m) => m.body).join('\n');
  assert.ok(!/anlayamadım|did not understand/i.test(out), out);
});

test('flow: English drinks in the drink step («7up», «water»)', async () => {
  const f = setupPack(EFSANE_PACK);
  await send('meat five');
  await send('anatolian');
  await send('7up');
  await send('water');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Meat Five', 'Anadolu', 'Seven Up', 'Su']);
});

test('flow: an ambiguous description stores nothing (no guess)', async () => {
  const f = setupPack(EFSANE_PACK);
  await send('the smoked one');
  assert.deepEqual(f.line.optionsJson, []);
});

for (const phrase of ['iptal et bırak', 'iptal ya fazla oldu', 'cancel this', 'wait i ordered the wrong thing, cancel it', 'iptal ediyorum ya sonra yazarım']) {
  test(`flow: whole cancel with a reason in the pack step — «${phrase}»`, async () => {
    const f = setupPack(EFSANE_PACK);
    await send('meat five');
    await send(phrase);
    const out = f.sent.map((m) => m.body).join('\n');
    assert.ok(out.includes(TEMPLATES.orderCancelled.split('\n')[0]) || /cancel/i.test(out), out);
    assert.equal(f.conv.flowSubState, null);
    assert.ok(fake.__calls.some((c) => c.model === 'order' && c.method === 'updateMany' && c.args?.data?.status === 'CANCELLED'));
  });
}

test('flow: cancelling ONE pick is not a whole cancel («akdenizi iptal edin onun yerine karışık» style)', async () => {
  const f = setupPack(EFSANE_PACK);
  await send('meat five');
  await send('meat five iptal anadolu olsun');
  assert.ok(!fake.__calls.some((c) => c.model === 'order' && c.method === 'updateMany' && c.args?.data?.status === 'CANCELLED'));
  assert.notEqual(f.conv.flowSubState, null);
});

// ---------------------------------------------------------------- upsell language

test('upsell: an English customer never gets the model\'s Turkish text', async () => {
  stub(haikuGatewayService, 'isEnabled', () => true);
  stub(haikuGatewayService, 'structured', async () => ({ data: { message: "Pepperoni'nin yanina soguk bir Ayran ne gider be! Sadece 45 TL" } }));
  const msg: string = await (upsellService as any).generateMessage(
    { itemId: 'i-ayran', itemName: 'Ayran', price: 45, source: 'rule' },
    ['Pepperoni'], null, '905550000000', 't1', true,
  );
  assert.ok(!/yanina|gider be|Sadece/.test(msg), msg);
  assert.match(msg, /Ayran/);
});

test('upsell: English model text is kept for an English customer; Turkish customer unchanged', async () => {
  stub(haikuGatewayService, 'isEnabled', () => true);
  stub(haikuGatewayService, 'structured', async () => ({ data: { message: 'How about adding a cold Ayran with your Pepperoni? It is only 45 TL!' } }));
  const en: string = await (upsellService as any).generateMessage(
    { itemId: 'i-ayran', itemName: 'Ayran', price: 45, source: 'rule' }, ['Pepperoni'], null, '905550000000', 't1', true,
  );
  assert.match(en, /How about adding/);
  restores.pop()!();
  stub(haikuGatewayService, 'structured', async () => ({ data: { message: 'Pepperoni yanına bir Ayran ne gider be! 45 TL' } }));
  const tr: string = await (upsellService as any).generateMessage(
    { itemId: 'i-ayran', itemName: 'Ayran', price: 45, source: 'rule' }, ['Pepperoni'], null, '905550000000', 't1', false,
  );
  assert.match(tr, /ne gider be/);
});

// ---------------------------------------------------------------- pack size / opening message

import { requestedShape } from '../nlu/pack-switch';
import { nluOrchestratorService } from '../nlu/orchestrator.service';

test('pack size: "2 is enough", "just 2", "2 si yeter" resize; "2 ayran" does not', () => {
  const cur = { n: 4, base: 'eko pizza', drink: false, dessert: false };
  assert.equal(requestedShape('oh wait thats too much, 2 is enough', cur)?.n, 2);
  assert.equal(requestedShape('just 2', cur)?.n, 2);
  assert.equal(requestedShape('2 si yeter', cur)?.n, 2);
  assert.equal(requestedShape('2 ayran', cur), null);
  assert.equal(requestedShape('salamanca', cur), null);
});

const GURME_PACK = {
  id: 'mi-2g',
  name: "2'li Gurme Pizza + Tatlı",
  versionId: 'v1',
  optionGroups: [
    { group: { name: 'Gurme Pizza Seçimi (2x)', required: true, minSelect: 2, maxSelect: 2, options: GURME.map((o) => ({ ...o, priceDelta: 0 })) } },
  ],
};

function openingSetup() {
  const f = setupPack(GURME_PACK);
  f.conv.flowSubState = null;
  stub(nluOrchestratorService, 'processMessage', async () => ({
    draftOrderId: 'o1',
    clarificationQuestion: '1. Gurme Pizza Seçimi seçin:',
    pendingOptionSelection: {
      itemName: GURME_PACK.name,
      groupName: 'Gurme Pizza Seçimi',
      stepNumber: 1,
      options: GURME.map((o, i) => ({ id: `opt_${i}`, name: o.name, priceDelta: 0 })),
    },
  }));
  return f;
}

test('flow: the message that opens a pack also names a pick → stored, next step asked (HEN-110)', async () => {
  const f = openingSetup();
  await send('four cheese');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Dört Peynirli']);
  assert.equal(f.conv.flowSubState, 'OPTION_SELECTION');
  assert.ok(f.sent.some((m) => /2\./.test(m.body)), f.sent.map((m) => m.body).join('\n'));
});

test('flow: an opening message with no option name keeps step 1 (no guess)', async () => {
  const f = openingSetup();
  await send('2 gourmet + dessert pls');
  assert.deepEqual(f.line.optionsJson, []);
});
