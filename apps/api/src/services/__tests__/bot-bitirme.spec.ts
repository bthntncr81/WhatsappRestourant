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

for (const phrase of ['iptal et bırak', 'wait i ordered the wrong thing, cancel it', 'iptal ediyorum ya sonra yazarım', 'cancel it, sorry. let me start over']) {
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


// ---------------------------------------------------------------- review 30.11 (opus xhigh) negatives

const MIXED = names(['Margherita', 'Margherita Mantarlı', 'Acılı', 'Karışık', 'Pepperoni']);
const PIDE = names(['Kaşarlı Pide', 'Sucuklu Pide', 'Sucuklu Kaşarlı Pide', 'Kıymalı', 'Kaşarlı', 'Peynirli']);

test('review 1: a negated / softened taste word never adds the taste option', () => {
  assert.deepEqual(parseOptionPicks('margherita, not too spicy', MIXED), ['Margherita']);
  assert.deepEqual(parseOptionPicks('karisik but not too hot', MIXED), ['Karışık']);
  assert.deepEqual(parseOptionPicks('nothing spicy please', MIXED), []);
  assert.deepEqual(parseOptionPicks('less spicy', MIXED), []);
  assert.deepEqual(parseOptionPicks('the spicy one', MIXED), ['Acılı']);
});

test('review 6: a taste word next to a named pick is not a second pick', () => {
  assert.deepEqual(parseOptionPicks('kiymali with cheese', PIDE), ['Kıymalı']);
  assert.deepEqual(parseOptionPicks('kıymalı with cheese on top', PIDE), ['Kıymalı']);
  assert.deepEqual(parseOptionPicks('mushroom margherita', MIXED), ['Margherita Mantarlı']);
});

test('review 4: two Turkish picks never merge into a third product', () => {
  assert.deepEqual(parseOptionPicks('kaşarlı pide sucuklu pide', PIDE), ['Kaşarlı Pide', 'Sucuklu Pide']);
  assert.deepEqual(parseOptionPicks('kaşarlı pide, sucuklu pide', PIDE), ['Kaşarlı Pide', 'Sucuklu Pide']);
  assert.notDeepEqual(parseOptionPicks('kaşarlı, sucuklu', PIDE), ['Sucuklu Kaşarlı Pide']);
  assert.notDeepEqual(parseOptionPicks('mantarlı, margherita', MIXED), ['Margherita Mantarlı']);
});

test('review 9: thinking out loud with a taste word keeps only the real pick', () => {
  assert.deepEqual(parseOptionEdit('arabiatta too spicy. ok kori', MAKARNA).add, ['Köri']);
});

test('review 2+5: negated or weak descriptions never pick', () => {
  const mantar = [
    { name: 'Margherita Mantarlı', description: 'Domates, mozzarella, mantar' },
    { name: 'Pepperoni', description: 'Domates sosu, mozarella, sucuk' },
  ];
  assert.equal(pickDescribedOption('mantarsız olan', mantar), null);
  assert.equal(pickDescribedOption('sucuksuz olan', mantar), null);
  assert.equal(pickDescribedOption('the one without mushrooms', mantar), null);
  const fish = [
    { name: 'Ton Balıklı', description: 'Ton balığı, mısır' },
    { name: 'Margherita', description: 'Domates, zeytinyağı, fesleğen' },
  ];
  assert.equal(pickDescribedOption('the honey one', fish), null);
  assert.equal(pickDescribedOption('the one with olives', fish), null);
  const drinks = [
    { name: 'Ayran', description: 'yoğurt, su, tuz' },
    { name: 'Kola', description: '' },
  ];
  assert.equal(pickDescribedOption('i want one water', drinks), null);
  assert.equal(pickDescribedOption('the water one', drinks), null);
  const both = [
    { name: 'Chicken Burger', description: '' },
    { name: 'Tavuklu Wrap', description: '' },
  ];
  assert.equal(pickDescribedOption('the chicken one', both), null);
});

for (const phrase of ['yanlış seçtim iptal', 'oops wrong, cancel that', 'i made a mistake, cancel this', 'pardon yanlış oldu iptal', 'cancel this', 'iptal ya fazla oldu']) {
  test(`review 3: «${phrase}» in the pack step is not a whole-order cancel`, async () => {
    setupPack(EFSANE_PACK);
    await send('meat five');
    await send(phrase);
    assert.ok(!fake.__calls.some((c) => c.model === 'order' && c.method === 'updateMany' && c.args?.data?.status === 'CANCELLED'), phrase);
  });
}

test('review 8: "make the drinks ayran" at the summary still changes every drink slot', () => {
  const lines = [
    {
      options: [
        { groupName: 'İçecek Seçimi (2x)', optionName: 'Pepsi' },
        { groupName: 'İçecek Seçimi (2x)', optionName: 'Su' },
      ],
      groups: [{ name: 'İçecek Seçimi (2x)', options: ICECEK.map((o) => ({ ...o, priceDelta: 0 })) }],
    },
  ];
  const r = parseConfiguredOptionSwap('make the drinks ayran', lines);
  assert.ok(r && r.length === 2, JSON.stringify(r));
  assert.ok(r!.every((x) => x.to.name === 'Ayran'));
});

test('review 10: "sadece eko", "just gurme", "kola, sadece 2" do not switch the pack', () => {
  const cur = { n: 4, base: 'eko pizza', drink: false, dessert: false };
  assert.equal(requestedShape('just gurme', cur), null);
  assert.equal(requestedShape('sadece eko', cur), null);
  assert.equal(requestedShape('kola, sadece 2', cur), null);
  assert.equal(requestedShape('make it 2', cur)?.n, 2);
});

test('review 7: an opening message that completes the pack leaves ORDER_REVIEW', async () => {
  const f = openingSetup();
  f.conv.phase = 'IDLE';
  await send('four cheese and pepperoni');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Dört Peynirli', 'Pepperoni']);
  assert.equal(f.conv.phase, 'ORDER_REVIEW');
});

test('review 7: a pick name that is also its own cart line from this message stays a separate product', async () => {
  const f = openingSetup();
  const single = { id: 'li0', orderId: 'o1', menuItemId: 'mi-dp', menuItemName: 'Dört Peynirli', qty: 1, unitPrice: 500, optionsJson: [], notes: null, createdAt: new Date() };
  fake.__handlers.orderItem.findMany = async () => [single, f.line];
  const findMany = fake.__handlers.menuItem.findMany;
  fake.__handlers.menuItem = { findMany, findUnique: async (a: any) => (a?.where?.id === 'mi-dp' ? { id: 'mi-dp', name: 'Dört Peynirli', optionGroups: [] } : GURME_PACK) };
  await send("1 dört peynirli ve 1 tane 2'li gurme pizza");
  assert.deepEqual(f.line.optionsJson, []);
});

// ---------------------------------------------------------------- second review 30.11

test('review2 #2: Turkish two-word picks keep their order («ayran büyük kola»)', () => {
  const d = names(['Ayran', 'Büyük Ayran', 'Kola', 'Büyük Kola']);
  assert.deepEqual(parseOptionPicks('ayran büyük kola', d), ['Ayran', 'Büyük Kola']);
  assert.deepEqual(parseOptionPicks('ayran buyuk kola lutfen', d), ['Ayran', 'Büyük Kola']);
  assert.deepEqual(parseOptionPicks('mushroom margherita', MIXED), ['Margherita Mantarlı']);
});

for (const phrase of ['sorry, cancel that', 'cancel that, sorry', 'let me cancel that', 'cancel it again', 'iptal sonra', 'no sorry cancel']) {
  test(`review2 #1: «${phrase}» is not a whole-order cancel`, async () => {
    setupPack(EFSANE_PACK);
    await send('meat five');
    await send(phrase);
    assert.ok(!fake.__calls.some((c) => c.model === 'order' && c.method === 'updateMany' && c.args?.data?.status === 'CANCELLED'), phrase);
  });
}

test('review2 #6: «kola 2 si yeter» never resizes the pack; «2 si yeter» alone does', () => {
  const cur = { n: 4, base: 'eko pizza', drink: true, dessert: false };
  assert.equal(requestedShape('kola 2 si yeter', cur), null);
  assert.equal(requestedShape('ayran 2 tane yeter', cur), null);
  assert.equal(requestedShape('2 si yeter', cur)?.n, 2);
  assert.equal(requestedShape('oh wait thats too much, 2 is enough', cur)?.n, 2);
});

test('review2 #3: a separate «Dört Peynirli Pizza» line keeps the pack at step 1', async () => {
  const f = openingSetup();
  const single = { id: 'li0', orderId: 'o1', menuItemId: 'mi-dp', menuItemName: 'Dört Peynirli Pizza', qty: 1, unitPrice: 500, optionsJson: [], notes: null, createdAt: new Date() };
  fake.__handlers.orderItem.findMany = async () => [single, f.line];
  const findMany = fake.__handlers.menuItem.findMany;
  fake.__handlers.menuItem = { findMany, findUnique: async (a: any) => (a?.where?.id === 'mi-dp' ? { id: 'mi-dp', name: 'Dört Peynirli Pizza', optionGroups: [] } : GURME_PACK) };
  await send("1 dört peynirli pizza ve 1 tane 2'li gurme pizza");
  assert.deepEqual(f.line.optionsJson, []);
});

// ---------------------------------------------------------------- ikinci ücretsiz tur 30.11 — 1) paket adımı kilidi

import { menuCandidateService } from '../nlu/menu-candidate.service';

const outOf = (f: { sent: Sent[] }) => f.sent.map((m) => m.body).join('\n');

test('pack step: two unread answers in a row → numbered options + «0. Paketi sepetten çıkar»; «2» picks the 2nd', async () => {
  const f = setupPack(EFSANE_PACK);
  await send('asdf qwer');
  assert.ok(!/0\. Paketi sepetten/.test(outOf(f)), 'not on the first miss');
  await send('zzz yyy');
  assert.match(outOf(f), /1\. High Five Özel\n2\. Anadolu/);
  assert.match(outOf(f), /0\. Paketi sepetten çıkar/);
  await send('2');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Anadolu']);
});

test('pack step: next-step words twice («confirm», «cash») → numbered offer, never a lock on one line', async () => {
  const f = setupPack(EFSANE_PACK);
  await send('confirm');
  await send('cash');
  assert.match(outOf(f), /Önce paketteki seçimi tamamlayalım\. Numarasını/);
  assert.deepEqual(f.line.optionsJson, []);
});

test('pack step: a bare number with no numbered offer is not a pick', async () => {
  const f = setupPack(EFSANE_PACK);
  await send('2');
  assert.deepEqual(f.line.optionsJson, []);
});

test('pack step: a pick resets the miss count (miss, pick, miss → no numbered offer)', async () => {
  const f = setupPack(EFSANE_PACK);
  await send('asdf qwer');
  await send('meat five');
  await send('zzz yyy');
  assert.ok(!/0\. Paketi sepetten/.test(outOf(f)), outOf(f));
});

test('pack step: «0» after the numbered offer removes the pack; empty cart → order cancelled', async () => {
  const f = setupPack(EFSANE_PACK);
  await send('asdf qwer');
  await send('zzz yyy');
  await send('0');
  assert.ok(fake.__calls.some((c) => c.model === 'orderItem' && c.method === 'delete' && c.args?.where?.id === 'li1'));
  assert.ok(fake.__calls.some((c) => c.model === 'order' && c.method === 'updateMany' && c.args?.data?.status === 'CANCELLED'));
  assert.match(outOf(f), /Paketi sepetten çıkardım/);
  assert.equal(f.conv.flowSubState, null);
});

test('pack step: «paketi çıkar» with another line in the cart keeps that line and shows the summary', async () => {
  const f = setupPack(EFSANE_PACK);
  const other = { id: 'li9', orderId: 'o1', menuItemId: 'mi-a', menuItemName: 'Ayran', qty: 2, unitPrice: 45, optionsJson: [], notes: null, createdAt: new Date() };
  const deleted = new Set<string>();
  fake.__handlers.orderItem.findMany = async () => [f.line, other].filter((l) => !deleted.has(l.id));
  fake.__handlers.orderItem.delete = async (a: any) => (deleted.add(a.where.id), null);
  const fu = fake.__handlers.menuItem.findUnique;
  fake.__handlers.menuItem.findUnique = async (a: any) => (a?.where?.id === 'mi-a' ? { id: 'mi-a', name: 'Ayran', optionGroups: [] } : fu(a));
  await send('asdf qwer');
  await send('zzz yyy');
  await send('paketi çıkar');
  assert.ok(!fake.__calls.some((c) => c.model === 'order' && c.method === 'updateMany' && c.args?.data?.status === 'CANCELLED'));
  assert.ok(fake.__calls.some((c) => c.model === 'order' && c.method === 'update' && c.args?.data?.totalPrice === 90));
  assert.equal(f.conv.phase, 'ORDER_REVIEW');
});

test('pack step: another menu product mid-step goes the normal way, the step comes back', async () => {
  const f = setupPack(EFSANE_PACK);
  stub(menuCandidateService, 'findCandidates', async () => [{ menuItemId: 'mi-c', name: 'Calzomix', score: 0.95, synonymsMatched: [] }]);
  let nlu = 0;
  stub(nluOrchestratorService, 'processMessage', async () => {
    nlu++;
    return { draftOrderId: 'o1', confirmationMessage: null };
  });
  await send('and 2 calzomix please');
  assert.equal(nlu, 1, outOf(f) + ' | ' + JSON.stringify(fake.__calls.map((c) => c.model + '.' + c.method)));
  assert.equal(f.conv.flowSubState, 'OPTION_SELECTION');
  assert.ok(f.sent.some((m) => m.method === 'sendListMessage'), outOf(f));
});

test('pack step: an open option is never treated as «another product»', async () => {
  const f = setupPack(EFSANE_PACK);
  stub(menuCandidateService, 'findCandidates', async () => [{ menuItemId: 'mi-x', name: 'Anadolu', score: 0.95, synonymsMatched: [] }]);
  let nlu = 0;
  stub(nluOrchestratorService, 'processMessage', async () => {
    nlu++;
    return {};
  });
  await send('anadolu');
  assert.equal(nlu, 0);
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Anadolu']);
});

test('confirm guard: «onaylıyorum» at the summary with a pack missing picks → the step comes back, no confirm', async () => {
  const f = setupPack(EFSANE_PACK);
  f.conv.flowSubState = null;
  f.conv.phase = 'ORDER_REVIEW';
  stub(orderService, 'getOrder', async () => f.order);
  await send('evet onaylıyorum');
  assert.equal(f.conv.flowSubState, 'OPTION_SELECTION');
  assert.match(outOf(f), /Önce paketteki seçimi tamamlayalım/);
  assert.ok(!/Nasıl almak|How would you like/i.test(outOf(f)), outOf(f));
});

// ---------------------------------------------------------------- 2) kalem çıkarma TR = EN, nota dönmez

import { parseCartRemoval } from '../nlu/cart-removal';

const CART = [
  { id: 'a', name: 'Salamanca', qty: 1 },
  { id: 'b', name: 'İceTea Mango', qty: 1 },
  { id: 'c', name: 'Tropicana (M. Suyu)', qty: 1 },
  { id: 'd', name: 'Yedigün', qty: 1 },
  { id: 'e', name: 'Pepsi', qty: 2 },
  { id: 'f', name: 'Su', qty: 1 },
  { id: 'g', name: 'Calzomix', qty: 1 },
];
const removed = (t: string) => {
  const r = parseCartRemoval(t, CART);
  return r && r.kind === 'remove' ? r.items.map((i) => `${i.name}:${i.qty}`) : r;
};

test('cart removal: the same reading in English and Turkish', () => {
  assert.deepEqual(removed('cancel the yedigun, only tropicana please'), ['Yedigün:1']);
  assert.deepEqual(removed('yedigünü çıkarın'), ['Yedigün:1']);
  assert.deepEqual(removed('yedigün olmasın'), ['Yedigün:1']);
  assert.deepEqual(removed('take out the water'), ['Su:1']);
  assert.deepEqual(removed('can you take out the calzomix?'), ['Calzomix:1']);
  assert.deepEqual(parseCartRemoval('pepsi istemiyorum', CART), { kind: 'ask', names: ['Pepsi'], reason: 'howMany' });
  assert.deepEqual(removed('pepsileri istemiyorum'), ['Pepsi:2']);
  assert.deepEqual(removed('pepsilerden birini çıkar'), ['Pepsi:1']);
  assert.deepEqual(removed('remove one pepsi'), ['Pepsi:1']);
  assert.deepEqual(removed('sadece tropicana kalsın, yedigünü çıkar'), ['Yedigün:1']);
});

test('cart removal: unclear wording is left to the NLU (null), never guessed', () => {
  for (const t of [
    'pizzadan soğanı çıkarın',
    'remove the onions from the salamanca',
    'pepsi yerine kola',
    'kolayı çıkar ayran ekle',
    'remove the pepsi and add a water',
    'pepsiyi çıkarabilir miyim?',
    'pizzada soğan olmasın',
    'salamanca soğansız olsun',
    'cancel',
  ]) {
    assert.equal(parseCartRemoval(t, CART), null, t);
  }
});

test('cart removal: two lines with the same name → ask which one', () => {
  const two = [
    { id: 'x', name: "2'li Gurme Pizza", qty: 1 },
    { id: 'y', name: "2'li Gurme Pizza", qty: 1 },
  ];
  assert.deepEqual(parseCartRemoval("2'li gurme pizzayı çıkar", two), { kind: 'ask', names: ["2'li Gurme Pizza"], reason: 'which' });
});

test('flow: «cancel the yedigun, only tropicana please» removes Yedigün, writes no note, shows the summary', async () => {
  const f = setupPack(EFSANE_PACK);
  f.conv.flowSubState = null;
  const mk = (id: string, name: string, price: number) => ({ id, orderId: 'o1', menuItemId: `mi-${id}`, menuItemName: name, qty: 1, unitPrice: price, optionsJson: [], notes: null, createdAt: new Date() });
  f.order.items = [mk('l1', 'Salamanca', 400), mk('l2', 'Tropicana (M. Suyu)', 130), mk('l3', 'Yedigün', 130)];
  let nlu = 0;
  stub(nluOrchestratorService, 'processMessage', async () => {
    nlu++;
    return {};
  });
  await send('cancel the yedigun, only tropicana please');
  assert.equal(nlu, 0);
  assert.ok(fake.__calls.some((c) => c.model === 'orderItem' && c.method === 'delete' && c.args?.where?.id === 'l3'));
  assert.ok(!fake.__calls.some((c) => c.model === 'orderItem' && c.method === 'update' && /notes/.test(JSON.stringify(c.args?.data))));
  assert.ok(fake.__calls.some((c) => c.model === 'order' && c.method === 'update' && c.args?.data?.totalPrice === 530));
  assert.match(outOf(f), /\*Yedigün\* sepetten çıkarıldı/);
  assert.equal(f.conv.phase, 'ORDER_REVIEW');
});

// ---------------------------------------------------------------- review 30.11 (2. tur, opus xhigh) olumsuzları

const CART2 = [
  { id: 'm', name: 'Margherita', qty: 1 },
  { id: 'k', name: 'Kola', qty: 3 },
  { id: 'h', name: 'Hamburger', qty: 1 },
  { id: 'kp', name: 'Karışık Pizza', qty: 1 },
  { id: 'mp', name: 'Mantarlı Pizza', qty: 1 },
  { id: 'g', name: "2'li Gurme Pizza", qty: 1 },
];
const rm2 = (t: string) => {
  const r = parseCartRemoval(t, CART2);
  return r && r.kind === 'remove' ? r.items.map((i) => `${i.name}:${i.qty}`) : r;
};

test('review3 #1/#2: ingredient, preparation, negation, take-away, except → never a removal', () => {
  for (const t of [
    'margheritada soğan olmasın', 'kola soğuk olmasın', 'hamburgerin soğanını çıkarın', "I don't want ice in my kola",
    'kolayı iptal etmeyin', "don't remove the kola", "don't forget the ketchup for the hamburger", 'margherita to take away please',
    'drop the margherita at room 204', 'remove everything except the margherita', 'margherita hariç hepsini çıkar',
    'margheritaları yukarı çıkarır mısınız', 'karışık pizzada mantar olmasın', 'mantar olmasın', 'remove the onions on the hamburger',
    'cancel the cheese on my hamburger', 'get rid of the onions on the margherita', 'kolayı çıkarabilir miyim?',
  ]) {
    assert.equal(parseCartRemoval(t, CART2), null, t);
  }
});

test('review3 #3: counts — said before / after the name; unclear with qty > 1 → ask', () => {
  assert.deepEqual(rm2('bir kolayı çıkarın'), ['Kola:1']);
  assert.deepEqual(rm2('remove one kola'), ['Kola:1']);
  assert.deepEqual(rm2('kolaların 2 tanesini çıkarın'), ['Kola:2']);
  assert.deepEqual(rm2('kolaları çıkarın'), ['Kola:3']);
  assert.deepEqual(parseCartRemoval('kolayı çıkarın', CART2), { kind: 'ask', names: ['Kola'], reason: 'howMany' });
  assert.deepEqual(rm2("2'li gurme pizzayı iptal edin"), ["2'li Gurme Pizza:1"]);
  assert.deepEqual(rm2('hamburgeri ve margheritayı çıkarın'), ['Hamburger:1', 'Margherita:1']);
});

test('review3 #4: «paketi çıkarmayın» / «silme» after the numbered offer never remove the pack', async () => {
  for (const t of ['paketi çıkarmayın', 'silme', 'kaldırma']) {
    const f = setupPack(EFSANE_PACK);
    await send('asdf qwer');
    await send('zzz yyy');
    await send(t);
    assert.ok(!fake.__calls.some((c) => c.model === 'orderItem' && c.method === 'delete'), t);
    assert.ok(!fake.__calls.some((c) => c.model === 'order' && c.method === 'updateMany' && c.args?.data?.status === 'CANCELLED'), t);
    assert.notEqual(f.conv.flowSubState, null, t);
    fake.__reset();
    while (restores.length) restores.pop()!();
  }
});

test('review3 #6: «0» with a second incomplete pack → its step, no summary with Onayla', async () => {
  const f = setupPack(EFSANE_PACK);
  const second = { ...f.line, id: 'li2', optionsJson: [] as any[] };
  const deleted = new Set<string>();
  fake.__handlers.orderItem.findMany = async () => [f.line, second].filter((l) => !deleted.has(l.id));
  fake.__handlers.orderItem.delete = async (a: any) => (deleted.add(a.where.id), null);
  await send('asdf qwer');
  await send('zzz yyy');
  await send('0');
  assert.ok(deleted.has('li1'));
  assert.equal(f.conv.flowSubState, 'OPTION_SELECTION');
  assert.ok(!f.sent.some((m) => m.method === 'sendInteractiveButtons' && /Onayla|confirm/i.test(JSON.stringify(m))), outOf(f));
});

test('review3 #5: a bare name near an open option («kola» for «Kutu Kola») never adds a separate product', async () => {
  const pack = {
    id: 'mi-k', name: "2'li Menü", versionId: 'v1',
    optionGroups: [{ group: { name: 'İçecek Seçimi (2x)', required: true, minSelect: 2, maxSelect: 2, options: names(['Kutu Kola', 'Kutu Fanta', 'Ayran']).map((o) => ({ ...o, priceDelta: 0 })) } }],
  };
  setupPack(pack);
  stub(menuCandidateService, 'findCandidates', async () => [{ menuItemId: 'mi-kola', name: 'Kola', score: 0.95, synonymsMatched: [] }]);
  let nlu = 0;
  stub(nluOrchestratorService, 'processMessage', async () => {
    nlu++;
    return {};
  });
  await send('kola');
  await send('and a kola');
  assert.equal(nlu, 0);
});

// ---------------------------------------------------------------- review 30.11 (3. tur yeniden denetim)

test('review4: a removal with a swap / add in another clause goes whole to the NLU', () => {
  const cart = [
    { id: 'p', name: 'Pepsi', qty: 1 }, { id: 'a', name: 'Ayran', qty: 1 }, { id: 'k', name: 'Kola', qty: 2 },
    { id: 'h', name: 'Hamburger', qty: 1 }, { id: 'y', name: 'Yedigün', qty: 1 }, { id: 'c', name: 'Coke', qty: 1 },
  ];
  for (const t of [
    'pepsi iptal, onun yerine fanta', 'remove the coke, add a sprite', 'ayran olmasın, kola olsun', 'hamburger olmasın, ayran olsun',
    'pepsiyi iptal et. 2 ayran ekle', 'cancel the yedigun, tropicana instead', 'yedigünü çıkarın, yerine tropicana',
    'remove the pepsi. and a water please', 'iki kola olmasın, bir kola olsun', 'cancel the pepsi, i want a fanta',
  ]) {
    assert.equal(parseCartRemoval(t, cart), null, t);
  }
  // a keep / thanks clause still lets the removal through
  assert.deepEqual((parseCartRemoval('cancel the yedigun, only ayran please', cart) as any)?.items?.map((i: any) => i.name), ['Yedigün']);
  assert.deepEqual((parseCartRemoval('yedigünü çıkarın teşekkürler', cart) as any)?.items?.map((i: any) => i.name), ['Yedigün']);
});

test('review4: the answer to «Kaç tanesini çıkaralım?» («2», «hepsi») removes that many', async () => {
  const f = setupPack(EFSANE_PACK);
  f.conv.flowSubState = null;
  f.conv.phase = 'ORDER_REVIEW';
  const kola = { id: 'lk', orderId: 'o1', menuItemId: 'mi-k', menuItemName: 'Kola', qty: 3, unitPrice: 50, optionsJson: [], notes: null, createdAt: new Date() };
  const burger = { id: 'lb', orderId: 'o1', menuItemId: 'mi-b', menuItemName: 'Hamburger', qty: 1, unitPrice: 300, optionsJson: [], notes: null, createdAt: new Date() };
  f.order.items = [burger, kola];
  stub(nluOrchestratorService, 'processMessage', async () => ({}));
  await send('kolayı çıkarın');
  assert.match(outOf(f), /Kaç tanesini çıkaralım/);
  await send('2');
  assert.ok(fake.__calls.some((c) => c.model === 'orderItem' && c.method === 'update' && c.args?.where?.id === 'lk' && c.args?.data?.qty === 1), JSON.stringify(fake.__calls.filter((c) => c.model === 'orderItem')));
});
