/**
 * 28.11 copy-env run findings:
 *  - OPTION_SELECTION stuck on "Seçiminizi anlayamadım" when the answer was
 *    several picks in one message, the option inside a sentence or a typo;
 *  - English confirm / delivery / payment words were never read as the step.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { parseOptionPicks } from '../nlu/option-answer';
import { hasNegation, isPlainConfirmReply, textAfterNegation, paymentChoiceText } from '../nlu/flow-text-signals';
import { conversationFlowService } from '../conversation-flow.service';
import { inboxService } from '../inbox.service';
import { whatsappService } from '../whatsapp.service';
import { billingService } from '../billing.service';
import { storeService } from '../store.service';
import { orderService } from '../order.service';
import { savedAddressService } from '../saved-address.service';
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

const MAKARNA = ['Napolitan', 'Arabiatta', 'Köri', 'Pesto', 'Kremalı Mantarlı'].map((name) => ({ name }));
const ICECEK = ['Su', 'Damla Su', 'Ayran', 'Büyük Ayran', 'Pepsi'].map((name) => ({ name }));
const GURME = ['Margherita Mantarlı', 'Pepperoni', 'Dört Peynirli', 'Acılı', 'Karışık'].map((name) => ({ name }));

// ---------------------------------------------------------------- parser

test('parseOptionPicks: three picks in one message, repeats kept, text order', () => {
  assert.deepEqual(parseOptionPicks('ilk menüde pesto pesto köri', MAKARNA), ['Pesto', 'Pesto', 'Köri']);
  assert.deepEqual(parseOptionPicks('napolitan ve 2 arabiatta', MAKARNA), ['Napolitan', 'Arabiatta', 'Arabiatta']);
  assert.deepEqual(parseOptionPicks('iki pesto', MAKARNA), ['Pesto', 'Pesto']);
  assert.deepEqual(parseOptionPicks('2x pesto', MAKARNA), ['Pesto', 'Pesto']);
});

test('parseOptionPicks: option inside a sentence, Turkish suffix, typo', () => {
  assert.deepEqual(parseOptionPicks('evet o işte kremalı mantarlı', MAKARNA), ['Kremalı Mantarlı']);
  assert.deepEqual(parseOptionPicks('pestoyu alayım', MAKARNA), ['Pesto']);
  assert.deepEqual(parseOptionPicks('pepironi', GURME), ['Pepperoni']);
  assert.deepEqual(parseOptionPicks('dort peyniirli', GURME), ['Dört Peynirli']);
});

test('parseOptionPicks: longest name wins (Büyük Ayran ≠ Ayran, Damla Su ≠ Su, Margherita Mantarlı)', () => {
  assert.deepEqual(parseOptionPicks('büyük ayran', ICECEK), ['Büyük Ayran']);
  assert.deepEqual(parseOptionPicks('damla su ve ayran', ICECEK), ['Damla Su', 'Ayran']);
  assert.deepEqual(parseOptionPicks('margherita mantarlı', GURME), ['Margherita Mantarlı']);
});

test('parseOptionPicks: nothing named → [] (no guessing); short names only as whole words', () => {
  assert.deepEqual(parseOptionPicks('fark etmez sen seç', MAKARNA), []);
  assert.deepEqual(parseOptionPicks('toplam kaç tl oldu', MAKARNA), []);
  assert.deepEqual(parseOptionPicks('sucuklu olsun', ICECEK), [], 'su must not match inside sucuklu');
  assert.deepEqual(parseOptionPicks('su', ICECEK), ['Su']);
});

// ---------------------------------------------------------------- English step words

test('English plain confirm replies are a yes; a no is not', () => {
  for (const t of ['yes', 'yes confirm', 'Yes please', 'confirm', 'ok go ahead', 'yep thats fine', 'looks good, confirm']) {
    assert.ok(isPlainConfirmReply(t), t);
  }
  assert.ok(!isPlainConfirmReply('yes but remove the cola'));
  assert.ok(hasNegation('no'));
  // "not" is a Turkish word too ("not: kapıcıya") — not a refusal (review 28.11)
  assert.ok(!hasNegation('evet doğru, not kapıcıya'));
  for (const t of ['süre', 'yeşil', 'okul']) assert.ok(!isPlainConfirmReply(t), t);
  assert.ok(hasNegation("don't want it"));
});

test('"No 5" in an address is not a refusal', () => {
  assert.ok(!hasNegation('Gül Sokak No 5 Daire 3'));
  assert.ok(!hasNegation('Hürriyet Cad. no:12'));
  assert.equal(textAfterNegation('Gül Sokak No 5'), null);
  assert.equal(textAfterNegation('no delivery, pick up'), 'delivery pick up');
});

test('payment choice: "card at the door" keeps the place (English "no X, Y" order is a known limit)', () => {
  assert.match(paymentChoiceText('card at the door'), /door/);
});

// ---------------------------------------------------------------- flow: OPTION_SELECTION

type Sent = { method: string; body: string };
const MENU_ITEM = {
  id: 'mi-3m',
  name: "3'lü Makarna + İçecek",
  optionGroups: [
    { group: { name: 'Makarna Seçimi (3x)', required: true, minSelect: 3, maxSelect: 3, options: MAKARNA.map((o) => ({ ...o, priceDelta: 0 })) } },
    { group: { name: 'İçecek Seçimi (3x)', required: true, minSelect: 3, maxSelect: 3, options: ICECEK.map((o) => ({ ...o, priceDelta: 0 })) } },
  ],
};

function setupOptionFlow() {
  const sent: Sent[] = [];
  const conv: Record<string, any> = {
    id: 'c1', tenantId: 't1', phase: 'ORDER_COLLECTING', status: 'OPEN', customerPhone: '905551112233',
    kvkkConsentAt: new Date(), activeOrderId: 'o1', flowSubState: 'OPTION_SELECTION', flowMetadata: null,
  };
  const line: Record<string, any> = { id: 'li1', orderId: 'o1', menuItemId: 'mi-3m', menuItemName: MENU_ITEM.name, qty: 1, unitPrice: 1199, optionsJson: [], notes: null, createdAt: new Date() };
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
  fake.__handlers.menuItem = { findUnique: async () => MENU_ITEM };
  fake.__handlers.order = { findFirst: async () => order, findUnique: async () => order, update: async (a: any) => Object.assign(order, a.data) };
  fake.__handlers.orderIntent = { findFirst: async () => null };
  return { sent, conv, line };
}

let seq = 0;
function send(text: string) {
  const message = { id: `m${++seq}`, kind: 'TEXT', text, direction: 'IN' } as unknown as MessageDto;
  return conversationFlowService.handleIncomingMessage('t1', 'c1', message, { from: 'x', type: 'text', text: { body: text } } as WhatsAppWebhookPayload);
}

test('flow OPTION_SELECTION: "pesto pesto köri" fills three pasta steps at once; next step is the drinks', async () => {
  const f = setupOptionFlow();
  await send('ilk menüde pesto pesto köri');
  const text = f.sent.map((m) => m.body).join('\n');
  assert.ok(!/anlayamadım/.test(text), text);
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Pesto', 'Pesto', 'Köri']);
  assert.equal(f.conv.flowSubState, 'OPTION_SELECTION');
  assert.ok(f.sent.some((m) => m.method === 'sendListMessage' || /İçecek/.test(m.body)), text);
});

test('flow OPTION_SELECTION: pasta + drinks in two messages completes the bundle and shows the summary', async () => {
  const f = setupOptionFlow();
  await send('napolitan arabiatta arabiatta');
  await send('içecekleri pepsi pepsi su');
  assert.deepEqual(
    f.line.optionsJson.map((o: any) => o.optionName),
    ['Napolitan', 'Arabiatta', 'Arabiatta', 'Pepsi', 'Pepsi', 'Su'],
  );
  assert.equal(f.conv.flowSubState, null);
  assert.equal(f.conv.phase, 'ORDER_REVIEW');
});

test('flow OPTION_SELECTION: extra picks beyond the open slots are not stored', async () => {
  const f = setupOptionFlow();
  await send('pesto pesto pesto pesto');
  assert.equal(f.line.optionsJson.filter((o: any) => o.groupName.startsWith('Makarna')).length, 3);
});

test('flow OPTION_SELECTION: "fark etmez sen seç" stores nothing and asks the step again (no guessing)', async () => {
  const f = setupOptionFlow();
  await send('fark etmez sen seç');
  assert.deepEqual(f.line.optionsJson, []);
  const out = f.sent.map((m) => m.body).join('\n');
  assert.match(out, /Seçimi size bırakıyoruz/);
  assert.ok(!/anlayamadım/.test(out), out);
});

test('flow OPTION_SELECTION: "o zaman pesto olmasın napolitan yazın" takes Pesto back and adds Napolitan', async () => {
  const f = setupOptionFlow();
  await send('pesto pesto');
  await send('o zaman pesto olmasın napolitan yazın');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Pesto', 'Napolitan']);
});

test('flow OPTION_SELECTION: a question about an option is not stored as the pick', async () => {
  const f = setupOptionFlow();
  await send('arabiatta çok acı mıdır');
  assert.deepEqual(f.line.optionsJson, []);
});

test('flow OPTION_SELECTION: "onaylıyorum" / "nakit" while a pick is open → "önce seçimi tamamlayalım", nothing stored', async () => {
  const f = setupOptionFlow();
  await send('onaylıyorum');
  await send('nakit');
  assert.deepEqual(f.line.optionsJson, []);
  const out = f.sent.map((m) => m.body).join('\n');
  assert.match(out, /Önce paketteki seçimi tamamlayalım/);
  assert.ok(!/anlayamadım/.test(out), out);
});

test('option text helpers: take-backs, questions, you-choose', async () => {
  const { parseOptionEdit, isQuestionNotPick, isYouChooseAnswer } = await import('../nlu/option-answer');
  assert.deepEqual(parseOptionEdit('pesto yerine köri', MAKARNA), { add: ['Köri'], remove: ['Pesto'] });
  assert.deepEqual(parseOptionEdit('no pesto, napolitan instead', MAKARNA), { add: ['Napolitan'], remove: ['Pesto'] });
  assert.ok(isQuestionNotPick('arabiatta çok acı mıdır'));
  assert.ok(isQuestionNotPick("what's in the pesto?"));
  assert.ok(!isQuestionNotPick('pesto olsun mu? evet pesto olsun'));
  assert.ok(!isQuestionNotPick('pesto'));
  assert.ok(isYouChooseAnswer('fark etmez sen seç'));
  assert.ok(isYouChooseAnswer('whatever you choose'));
});

// ---------------------------------------------------------------- candidate ranking

test('nameFullyInText: the whole product name in the text (suffixes, 3lü / 3\'lü) — distinctive word missing → 0', async () => {
  const { menuCandidateService } = await import('../nlu/menu-candidate.service');
  const f = (n: string, t: string) => menuCandidateService.nameFullyInText(n, t);
  assert.ok(f("3'lü Gurme Pizza + İçecek", "hello! 3'lü Gurme Pizza + İçecek please") > f("3'lü Gurme Pizza", "hello! 3'lü Gurme Pizza + İçecek please"));
  assert.ok(f("3'lü Gurme Pizza + İçecek", '3lü gurme pizza içecekli') > 0);
  assert.equal(f("2'li Efsane Pizza", "3'lü Gurme Pizza + İçecek"), 0);
  assert.equal(f('Pepperoni', '2 pepperoni bir ayran'), 1);
  assert.equal(f('Büyük Ayran', '2 pepperoni bir ayran'), 0);
});

test('English food words expand to the Turkish menu words (water → su, half → yarım; "pasta" is a Turkish cake, not makarna)', async () => {
  const { turkishNlpService } = await import('../nlu/turkish-nlp.service');
  const has = (t: string, w: string) => turkishNlpService.expandSlang(t).some((x) => x.split(' ').includes(w));
  assert.ok(has('add a water', 'su'));
  assert.ok(!has('bir dilim pasta', 'makarna'));
  assert.ok(has('half sandwich', 'yarim') && has('half sandwich', 'sandvic'));
  assert.ok(turkishNlpService.expandSlang('add a water').includes('add a water'), 'original text kept');
});

// ---------------------------------------------------------------- two packs of the same bundle

test('flow OPTION_SELECTION: two packs are two lines — the first is filled, then the second is asked and filled', async () => {
  const f = setupOptionFlow();
  const line2: Record<string, any> = { ...f.line, id: 'li2', optionsJson: [], createdAt: new Date(Date.now() + 1) };
  const lines = [f.line, line2];
  fake.__handlers.orderItem = {
    findFirst: async () => line2,
    findMany: async () => lines,
    update: async (a: any) => Object.assign(lines.find((l) => l.id === a.where.id)!, a.data),
  };
  await send('pesto pesto köri');
  await send('ayran ayran ayran');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Pesto', 'Pesto', 'Köri', 'Ayran', 'Ayran', 'Ayran']);
  assert.deepEqual(line2.optionsJson, [], 'second pack untouched until the first is complete');
  assert.equal(f.conv.flowSubState, 'OPTION_SELECTION', 'still choosing: the second pack is open');
  assert.ok(f.sent.some((m) => /2\. ürün/.test(m.body)), f.sent.map((m) => m.body).join('\n'));
  await send('napolitan arabiatta arabiatta');
  await send('pepsi pepsi su');
  assert.deepEqual(line2.optionsJson.map((o: any) => o.optionName), ['Napolitan', 'Arabiatta', 'Arabiatta', 'Pepsi', 'Pepsi', 'Su']);
  assert.equal(f.conv.phase, 'ORDER_REVIEW');
});

test('createDraftOrder: a bundle with required steps ordered twice and not configured becomes two lines of 1', async () => {
  const { nluOrchestratorService } = await import('../nlu/orchestrator.service');
  let created: any = null;
  fake.__handlers.order = { create: async (a: any) => (created = a.data, { id: 'o9', ...a.data, items: a.data.items.create }) };
  const groups = new Map<string, any>([['b3', [{ id: 'g', name: 'Makarna Seçimi (3x)', type: 'MULTI', required: true, options: [] }]]]);
  await nluOrchestratorService.createDraftOrder(
    't1', 'c1',
    { items: [{ menuItemId: 'b3', qty: 2, action: 'add', optionSelections: [], extras: [], notes: null, itemConfidence: 0.9 }], missingFields: [], clarificationQuestion: null, confidence: 0.9, orderNotes: null },
    [{ menuItemId: 'b3', name: "3'lü Makarna + İçecek", basePrice: 1199 }],
    groups as any,
  );
  assert.equal(created.items.create.length, 2);
  assert.deepEqual(created.items.create.map((i: any) => i.qty), [1, 1]);
  assert.equal(Number(created.totalPrice), 2398);
});

test('English "that\'s it / thats all / nothing else" end the ordering like "bu kadar"', async () => {
  const { isOrderDonePhrase } = await import('../nlu/flow-text-signals');
  for (const t of ['THATS IT', "that's all thanks", 'nothing else', 'ok thats it', 'bu kadar']) assert.ok(isOrderDonePhrase(t), t);
  assert.ok(!isOrderDonePhrase('thats it for the pizza, now drinks'));
});

test('flow OPTION_SELECTION: "eşim aynısından olsun diyor" repeats the previous pick of the open step', async () => {
  const f = setupOptionFlow();
  await send('kremalı mantarlı');
  await send('eşim aynısından olsun diyor');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Kremalı Mantarlı', 'Kremalı Mantarlı']);
});

test('createDraftOrder: never more picks than the group allows (2\'li got 4 pizzas)', async () => {
  const { nluOrchestratorService } = await import('../nlu/orchestrator.service');
  let created: any = null;
  fake.__handlers.order = { create: async (a: any) => (created = a.data, { id: 'o9', ...a.data, items: a.data.items.create }) };
  const groups = new Map<string, any>([['b2', [{ id: 'g', name: 'Gurme Pizza Seçimi (2x)', type: 'MULTI', required: true, minSelect: 2, maxSelect: 2, options: [
    { id: 'p', name: 'Pepperoni', priceDelta: 0, isDefault: false }, { id: 'a', name: 'Akdeniz', priceDelta: 0, isDefault: false }] }]]]);
  const sel = ['Pepperoni', 'Akdeniz', 'Pepperoni', 'Akdeniz'].map((optionName) => ({ groupName: 'Gurme Pizza Seçimi (2x)', optionName }));
  await nluOrchestratorService.createDraftOrder(
    't1', 'c1',
    { items: [{ menuItemId: 'b2', qty: 1, action: 'add', optionSelections: sel, extras: [], notes: null, itemConfidence: 0.9 }], missingFields: [], clarificationQuestion: null, confidence: 0.9, orderNotes: null },
    [{ menuItemId: 'b2', name: "2'li Gurme Pizza", basePrice: 949 }],
    groups as any,
  );
  assert.deepEqual(created.items.create[0].optionsJson.map((o: any) => o.optionName), ['Pepperoni', 'Akdeniz']);
});

test('createDraftOrder: action "set" is the new TOTAL quantity (2 → "3 yapın" = 3, not 5)', async () => {
  const { nluOrchestratorService } = await import('../nlu/orchestrator.service');
  const existing = { id: 'o1', notes: null, items: [{ menuItemId: 'pep', menuItemName: 'Pepperoni', qty: 2, unitPrice: 500, optionsJson: null, extrasJson: null, notes: null }] };
  let updated: any = null;
  fake.__handlers.orderItem = { deleteMany: async () => ({ count: 1 }) };
  fake.__handlers.order = { update: async (a: any) => (updated = a.data, {}), findUnique: async () => ({ id: 'o1', items: updated.items.create }) };
  await nluOrchestratorService.createDraftOrder(
    't1', 'c1',
    { items: [{ menuItemId: 'pep', qty: 3, action: 'set', optionSelections: [], extras: [], notes: null, itemConfidence: 0.9 }], missingFields: [], clarificationQuestion: null, confidence: 0.9, orderNotes: null },
    [{ menuItemId: 'pep', name: 'Pepperoni', basePrice: 500 }],
    new Map() as any,
    existing,
  );
  assert.equal(updated.items.create[0].qty, 3);
  assert.equal(Number(updated.totalPrice), 1500);
});

test('createDraftOrder: an option named with its price ("ekstra cheddar +60TL") is found and priced', async () => {
  const { nluOrchestratorService } = await import('../nlu/orchestrator.service');
  let created: any = null;
  fake.__handlers.order = { create: async (a: any) => (created = a.data, { id: 'o9', ...a.data, items: a.data.items.create }) };
  const groups = new Map<string, any>([['marg', [{ id: 'g', name: 'Margherita Seçenekleri', type: 'MULTI', required: false, minSelect: 0, maxSelect: 1,
    options: [{ id: 'x', name: 'ekstra cheddar', priceDelta: 60, isDefault: false }] }]]]);
  await nluOrchestratorService.createDraftOrder(
    't1', 'c1',
    { items: [{ menuItemId: 'marg', qty: 1, action: 'add', optionSelections: [{ groupName: 'Margherita Seçenekleri', optionName: 'ekstra cheddar +60TL' }], extras: [], notes: null, itemConfidence: 0.9 }], missingFields: [], clarificationQuestion: null, confidence: 0.9, orderNotes: null },
    [{ menuItemId: 'marg', name: 'Margherita', basePrice: 450 }],
    groups as any,
  );
  assert.equal(created.items.create[0].optionsJson[0].optionName, 'ekstra cheddar');
  assert.equal(Number(created.items.create[0].unitPrice), 510);
});

test('EN run fixes: English pack names match, questions/complaints are not orders, change X to Y takes X back', async () => {
  const { menuCandidateService } = await import('../nlu/menu-candidate.service');
  const { isInformationalQuestion } = await import('../nlu/orchestrator.service');
  const { parseOptionEdit } = await import('../nlu/option-answer');
  const f = (n: string, t: string) => menuCandidateService.nameFullyInText(n, t);
  assert.ok(f("4'lü Gurme Pizza + İçecek + Tatlı", '4 gurme pizzas package with drinks and dessert') > 0);
  assert.ok(f("4'lü Tam Sandviç + İçecek", '4 FULL SANDWICH DEAL WITH DRINKS') > 0);
  assert.equal(f("4'lü Yarım Sandviç + İçecek", '4 FULL SANDWICH DEAL WITH DRINKS'), 0);
  assert.equal(f("2'li Efsane Pizza", '3 eko pizza + dessert deal'), 0);
  assert.ok(isInformationalQuestion("how much is the 4'lü Efsane Pizza + İçecek?"));
  assert.ok(isInformationalQuestion('my pizza arrived cold and 1 hour late'));
  assert.ok(!isInformationalQuestion('can i get 2 pepperoni?'));
  assert.ok(!isInformationalQuestion('one chocolate dessert please, i want choco five'));
  assert.deepEqual(parseOptionEdit('change the kori to arabiatta', MAKARNA), { add: ['Arabiatta'], remove: ['Köri'] });
});


test('review 28.11: "mantarsız / peynirsiz" never pick the -lı option; claims guard keeps explanatory answers; questions with a quantity keep the order', async () => {
  const { parseOptionPicks } = await import('../nlu/option-answer');
  const { claimsOrderAction } = await import('../nlu/conversation-answer.service');
  const opts = ['Margherita Mantarlı', 'Peynir Mantarlı', 'Karışık'].map((name) => ({ name }));
  assert.deepEqual(parseOptionPicks('mantarsız olsun', [{ name: 'Mantarlı' }]), []);
  assert.deepEqual(parseOptionPicks('karışık, peynirsiz', opts), ['Karışık']);
  assert.ok(!claimsOrderAction('Siparişiniz alındıktan sonra 30-40 dakikada gelir.'));
  assert.ok(!claimsOrderAction('Once your order is confirmed, it takes 30 minutes.'));
  assert.ok(claimsOrderAction('Siparişinizi aldım, teşekkürler!'));
});

// ---------------------------------------------------------------- G2 28.11: pick-step parser (40 failed scenarios)

const EFSANE = ['High Five Özel', 'Anadolu', 'HİFAİİ', 'High Five Cheddar', 'Meat Five'].map((name) => ({ name, group: 'Efsane Pizza Seçimi (2x)' }));
const EKO = ['Cazip Pizza', 'Mısır Sosis', 'Salamanca', 'Margherita'].map((name) => ({ name, group: 'Eko Pizza Seçimi (3x)' }));
const YARIM = ['İtaliano Yarım', 'Salamanca Yarım', 'Füme Cheddar Yarım'].map((name) => ({ name, group: 'Yarım Sandviç Seçimi (3x)' }));
const TAM = ['İtaliano Tam', 'Salamanca Tam', 'Füme Cheddar Tam'].map((name) => ({ name }));
const GURME7 = ['Akdeniz', 'Dört Peynirli', 'Margherita Mantarlı', 'Pepperoni', 'Acılı', 'Karışık', 'Peynir Mantarlı'].map((name) => ({ name, group: 'Gurme Pizza Seçimi (2x)' }));
const DRINKS = ['Su', 'Pepsi', 'Damla Su', 'İceTea Mango', 'İceTea Limon', 'İceTea Şeftali', 'Seven Up', 'Tropicana (M. Suyu)', 'Ayran', 'Yedigün', 'Büyük Ayran']
  .map((name) => ({ name, group: 'İçecek Seçimi (2x)' }));

test('G2 cause 1: "change that to X instead" / "undo that, X instead" / "yok yok X olsun" replace the LAST pick of that group', async () => {
  const { parseOptionEdit } = await import('../nlu/option-answer');
  // OT-EN-001: anadolu, then "oh wait, change that to hifaii instead"
  assert.deepEqual(
    parseOptionEdit('oh wait, change that to hifaii instead', [...EFSANE, ...DRINKS], [{ name: 'Anadolu', group: 'Efsane Pizza Seçimi (2x)' }]),
    { add: ['HİFAİİ'], remove: ['Anadolu'] },
  );
  // OT-EN-083: kori, then "oh wait, undo that, arabiatta instead"
  assert.deepEqual(parseOptionEdit('oh wait, undo that, arabiatta instead', MAKARNA, [{ name: 'Köri' }]), { add: ['Arabiatta'], remove: ['Köri'] });
  // OT-EN-102: at the DRINK step the last pizza is the one replaced, not a drink
  const prev102 = [{ name: 'Acılı', group: 'Gurme Pizza Seçimi (2x)' }, { name: 'Dört Peynirli', group: 'Gurme Pizza Seçimi (2x)' }, { name: 'Pepsi', group: 'İçecek Seçimi (2x)' }];
  assert.deepEqual(parseOptionEdit('wait, change that to the pepperoni instead', [...GURME7, ...DRINKS], prev102), { add: ['Pepperoni'], remove: ['Dört Peynirli'] });
  // OT-EN-360: napolitan, then "yok yok pesto olsun"
  assert.deepEqual(parseOptionEdit('yok yok pesto olsun', MAKARNA, [{ name: 'Napolitan' }]), { add: ['Pesto'], remove: ['Napolitan'] });
  // without the line's picks the caller is told to drop the last one
  assert.deepEqual(parseOptionEdit('oh wait, change that to hifaii instead', EFSANE), { add: ['HİFAİİ'], remove: [], replaceLast: true });
  // "undo that" alone drops the last pick
  assert.deepEqual(parseOptionEdit('undo that', MAKARNA, [{ name: 'Pesto' }, { name: 'Köri' }]), { add: [], remove: ['Köri'] });
});

test('G2 cause 1: take-back by pronoun, old name named, keeps and self-corrections', async () => {
  const { parseOptionEdit, isQuestionNotPick } = await import('../nlu/option-answer');
  // OT-TR-083: "hifaii ananaslı mıymış yok onu geri alın" — HİFAİİ goes, not a 2nd HİFAİİ
  assert.ok(!isQuestionNotPick('hifaii ananaslı mıymış yok onu geri alın'));
  assert.deepEqual(parseOptionEdit('hifaii ananaslı mıymış yok onu geri alın', EFSANE), { add: [], remove: ['HİFAİİ'] });
  // OT-EN-428: the old name is given ("instead of salamanca"), short names without "Yarım"
  assert.deepEqual(
    parseOptionEdit('hold on, go back. change my first one, I want fume cheddar instead of salamanca', YARIM),
    { add: ['Füme Cheddar Yarım'], remove: ['Salamanca Yarım'] },
  );
  // OT-TR-141: "köri kalsın" keeps the 1st, "ikincisi napolitan" is the pick
  assert.deepEqual(parseOptionEdit('tamam köri kalsın ikincisi napolitan', MAKARNA), { add: ['Napolitan'], remove: [], keep: ['Köri'] });
  assert.deepEqual(parseOptionEdit('tamam köri kalsın ikincisi napolitan', MAKARNA, [{ name: 'Köri' }]), { add: ['Napolitan'], remove: [], keep: ['Köri'] });
  // OT-TR-380 / TR-383 / TR-384: the customer takes the change back himself — nothing changes, not a pick
  for (const t of [
    'pardon icetea limon yerine mango olsun bi dk yok yok limon kalsın',
    'yok yok akdeniz doğru',
    'na na yanlış söyledim napolitan değil o yok yok napolitan doğru habibi',
  ]) assert.ok(isQuestionNotPick(t), t);
  assert.deepEqual(parseOptionEdit('yok yok akdeniz doğru', GURME7, [{ name: 'Akdeniz', group: 'Gurme Pizza Seçimi (2x)' }]), { add: [], remove: [], keep: ['Akdeniz'] });
  // OT-TR-383: the past ("geçen hafta ... almıştım") is not an order change
  assert.ok(isQuestionNotPick('aslında geçen hafta akdeniz yerine karışık almıştım galiba'));
  assert.deepEqual(parseOptionEdit('aslında geçen hafta akdeniz yerine karışık almıştım galiba', GURME7), { add: [], remove: [] });
  // false positives guarded: a plain second pick is never a replace; "X kalsın" alone is a pick
  assert.deepEqual(parseOptionEdit('and for the second one meat five please', EFSANE, [{ name: 'HİFAİİ', group: 'Efsane Pizza Seçimi (2x)' }]), { add: ['Meat Five'], remove: [] });
  assert.deepEqual(parseOptionEdit('margherita kalsın', EKO), { add: ['Margherita'], remove: [] });
  assert.deepEqual(parseOptionEdit("I'd rather have pesto", MAKARNA, [{ name: 'Köri' }]), { add: ['Pesto'], remove: [] });
  // OT-TR-324: "biber olmasın" negates the pepper, not the pizza
  assert.deepEqual(parseOptionEdit('high five özel biber olmasın', EFSANE), { add: ['High Five Özel'], remove: [] });
  assert.ok(!isQuestionNotPick('high five özel biber olmasın'));
  assert.deepEqual(parseOptionEdit('pesto da olmasın', MAKARNA), { add: [], remove: ['Pesto'] });
});

test('G2 cause 2: a number after set / selection or before ":" "." is a position, not a multiplier', () => {
  // OT-EN-106, OT-EN-402, OT-EN-452
  assert.deepEqual(parseOptionPicks('set two: hifaii', EFSANE), ['HİFAİİ']);
  assert.deepEqual(parseOptionPicks('Selection 2: Arabiatta.', MAKARNA), ['Arabiatta']);
  assert.deepEqual(parseOptionPicks('Selection 2: meat five', EFSANE), ['Meat Five']);
  assert.deepEqual(parseOptionPicks('2. pizza karışık olsun', GURME7), ['Karışık']);
  assert.deepEqual(parseOptionPicks('2. pesto', MAKARNA), ['Pesto']);
  assert.deepEqual(parseOptionPicks('second one: cazip, misir sosis, cazip', EKO), ['Cazip Pizza', 'Mısır Sosis', 'Cazip Pizza']);
  // a real multiplier still counts, before or after the name (OT-TR-151 / TR-152)
  assert.deepEqual(parseOptionPicks('2 pesto', MAKARNA), ['Pesto', 'Pesto']);
  assert.deepEqual(parseOptionPicks('two hifaii', EFSANE), ['HİFAİİ', 'HİFAİİ']);
  assert.deepEqual(parseOptionPicks('ikincide füme cheddar yarım iki tane', YARIM), ['Füme Cheddar Yarım', 'Füme Cheddar Yarım']);
  assert.deepEqual(parseOptionPicks('çocuklarınkinde salamanca tam iki tane', TAM), ['Salamanca Tam', 'Salamanca Tam']);
  assert.deepEqual(parseOptionPicks('pesto x2', MAKARNA), ['Pesto', 'Pesto']);
});

test('G2 short names and English drink words: "cazip" = Cazip Pizza, "italiano" = İtaliano Yarım, "big ayran" = Büyük Ayran', () => {
  // OT-EN-355, OT-TR-153, OT-TR-061, OT-EN-281
  assert.deepEqual(parseOptionPicks('first: cazip, salamanca', EKO), ['Cazip Pizza', 'Salamanca']);
  assert.deepEqual(parseOptionPicks('ilkinde cazip ve mısır sosis', EKO), ['Cazip Pizza', 'Mısır Sosis']);
  assert.deepEqual(parseOptionPicks('3lü olsun cazip salamanca margherita', EKO), ['Cazip Pizza', 'Salamanca', 'Margherita']);
  assert.deepEqual(parseOptionPicks('ok. italiano', YARIM), ['İtaliano Yarım']);
  // OT-EN-277 / OT-EN-451
  assert.deepEqual(parseOptionPicks('big ayran', DRINKS), ['Büyük Ayran']);
  assert.deepEqual(parseOptionPicks('ice tea lemon', DRINKS), ['İceTea Limon']);
  assert.deepEqual(parseOptionPicks('ayran', DRINKS), ['Ayran']);
  // never a guess from a generic or shared word
  assert.deepEqual(parseOptionPicks('pizza', EKO), []);
  assert.deepEqual(parseOptionPicks('high five', EFSANE), [], '"high five" alone is two options (and the restaurant)');
  assert.deepEqual(parseOptionPicks('yarım', YARIM), []);
  assert.deepEqual(parseOptionPicks('how big is a half?', YARIM), []);
});

test('G2 cause 3: an information question is not a pick, even with take / have / pick / choose in it', async () => {
  const { isQuestionNotPick } = await import('../nlu/option-answer');
  for (const t of [
    "what's on the karisik exactly? does it have mushrooms?", // OT-EN-304
    'wait, can I pick the same drink 3 times?', // OT-EN-353
    'before I choose, whats in the pesto and the kori?', // OT-EN-454
    'cazip pizzada ne var', // OT-TR-054
    'anadolunun içinde ne var', // OT-TR-079
    'pepperoninin içinde ne var', // OT-TR-104
    'meat five içinde ne var', // OT-TR-271
    'hâlâ aynı fiyat mı', // OT-TR-493
    'Query: is Kori vegan? Data needed before selection 3.', // OT-EN-402
    'can I get half hifaii half anadolu on one pizza?', // OT-EN-105 turn 1
    'hepsi aynı pizza olabilir mi',
    'do you have pesto?',
    'is the kori spicy? i dont like very spicy',
  ]) assert.ok(isQuestionNotPick(t), t);
  // with the open options: a question followed by a sentence without a name stays a question
  assert.ok(isQuestionNotPick("what's in the pesto? ok let me think", { options: MAKARNA }));
  assert.ok(!isQuestionNotPick("what's in the pesto? ok kori", { options: MAKARNA }));
});

test('G2 cause 3: "the same" — "can I take the same one again?" asks FOR the same one; "same price" / "same drink 3 times" do not', async () => {
  const { isSameAgainAnswer, isQuestionNotPick, sameAgainOrdinal } = await import('../nlu/option-answer');
  // OT-EN-142: a request in question form — the caller may repeat the last pick
  assert.ok(isSameAgainAnswer('can I take the same one again?'));
  assert.ok(!isQuestionNotPick('can I take the same one again?'));
  // OT-EN-353: a question about the rules — the caller answers it (flow: same-again only when !typedQuestion)
  assert.ok(isQuestionNotPick('wait, can I pick the same drink 3 times?'));
  // OT-TR-493: the price, not the pick
  assert.ok(!isSameAgainAnswer('hâlâ aynı fiyat mı'));
  assert.ok(!isSameAgainAnswer('is it the same price?'));
  assert.ok(isSameAgainAnswer('eşim aynısından olsun diyor'));
  // OT-EN-454: "same as the first one" points at the first pick, not the last
  assert.equal(sameAgainOrdinal('third, same as the first one'), 1);
  assert.equal(sameAgainOrdinal('ilkinin aynısı olsun'), 1);
  assert.equal(sameAgainOrdinal('the same again'), null);
});

test('G2 cause 4: a pick in question form or after a short "no? ok." is a pick', async () => {
  const { isQuestionNotPick, parseOptionEdit } = await import('../nlu/option-answer');
  // OT-TR-266
  assert.ok(!isQuestionNotPick("Birinci seçim olarak Anadolu'yu alabilir miyim?"));
  assert.deepEqual(parseOptionEdit("Birinci seçim olarak Anadolu'yu alabilir miyim?", EFSANE), { add: ['Anadolu'], remove: [] });
  assert.ok(!isQuestionNotPick('anadolu olur mu?'));
  assert.ok(!isQuestionNotPick('can I get the pepperoni?'));
  // OT-EN-105
  assert.ok(!isQuestionNotPick('no? ok. high five ozel'));
  assert.deepEqual(parseOptionEdit('no? ok. high five ozel', EFSANE), { add: ['High Five Özel'], remove: [] });
  // OT-EN-104: thinking out loud about Arabiatta, then the pick
  assert.ok(!isQuestionNotPick('hmm then arabiatta is spicy too probably. ok kori'));
  assert.deepEqual(parseOptionEdit('hmm then arabiatta is spicy too probably. ok kori', MAKARNA), { add: ['Köri'], remove: [] });
  // false positives guarded: a list keeps every name; an info question with a name stays a question
  assert.deepEqual(parseOptionEdit('pesto. ok and napolitan', MAKARNA), { add: ['Pesto', 'Napolitan'], remove: [] });
  assert.deepEqual(parseOptionEdit('first one: margherita, margherita, salamanca', EKO), { add: ['Margherita', 'Margherita', 'Salamanca'], remove: [] });
  assert.ok(isQuestionNotPick("Affedersiniz, HİFAİİ'nin üzerinde ananas mı var, bir öğrencim sorarsa bilmem gerek?"));
  assert.ok(!isQuestionNotPick('pesto olsun mu? evet pesto olsun'));
});

test('flow OPTION_SELECTION: "Selection 2: Arabiatta." fills ONE step; "napolitanın içinde ne var" stores nothing', async () => {
  const f = setupOptionFlow();
  await send('Selection 1: Napolitan.');
  await send('Selection 2: Arabiatta.');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Napolitan', 'Arabiatta']);
  await send('pestonun içinde ne var');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Napolitan', 'Arabiatta']);
});

test('flow OPTION_SELECTION: "hifaii ananaslı mıymış yok onu geri alın"-style take-back by pronoun removes the pick', async () => {
  const f = setupOptionFlow();
  await send('köri');
  await send('köri acı mıymış yok onu geri alın');
  assert.deepEqual(f.line.optionsJson, []);
  await send('pesto olsun');
  assert.deepEqual(f.line.optionsJson.map((o: any) => o.optionName), ['Pesto']);
});
