/**
 * What reaches the POS (28.11.2026): the push read `opt.name` while the bot
 * stores `optionName`, so `modifiers` was always [] — no package choice and no
 * paid extra ever reached the kitchen.
 * Run: node scripts/test-api.mjs pos-order-payload
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { buildPosOrderPayload, onlinePaidNote, optionIdKey, posPaymentMethod, readChoices, type PosPayloadOrder } from '../pos-order-payload';
import { posIntegrationService } from '../pos-integration.service';

const fake = prismaClient as unknown as FakePrisma;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  fake.__reset();
});

const opt = (groupName: string, optionName: string, priceDelta = 0) => ({ groupName, optionName, priceDelta });
const order = (over: Partial<PosPayloadOrder> = {}): PosPayloadOrder => ({
  id: 'o1', deliveryType: 'DELIVERY', customerName: 'A', customerPhone: '90', deliveryAddress: 'adres', notes: null,
  totalPrice: 1859, discountAmount: null,
  items: [
    { menuItemId: 'pack', menuItemName: "3'lü Eko Pizza + İçecek", qty: 1, unitPrice: 1249, notes: null,
      optionsJson: [opt('Eko (3x)', 'Margherita'), opt('Eko (3x)', 'Salamanca'), opt('Eko (3x)', 'Margherita'), opt('İçecek (3x)', 'Pepsi'), opt('İçecek (3x)', 'Pepsi'), opt('İçecek (3x)', 'Ayran')] },
    { menuItemId: 'pm', menuItemName: 'Peynir Mantarlı', qty: 1, unitPrice: 610, notes: 'Mantarsız', optionsJson: [opt('Peynir Mantarlı Seçenekleri', 'ekstra cheddar', 60)] },
  ],
  ...over,
});
const IDS = new Map([['pack', 'P-pack'], ['pm', 'P-pm']]);

test('every stored choice reaches modifiers, repeats kept, in order', () => {
  const { payload } = buildPosOrderPayload(order(), IDS);
  assert.deepEqual(payload.items[0].modifiers, ['Margherita', 'Salamanca', 'Margherita', 'Pepsi', 'Pepsi', 'Ayran']);
  assert.deepEqual(payload.items[1].modifiers, ['ekstra cheddar']);
  assert.equal(payload.items[1].notes, 'Mantarsız');
});

test('options: counted, with price, group and the POS id when known', () => {
  const ids = new Map([[optionIdKey('pm', 'Peynir Mantarlı Seçenekleri', 'ekstra cheddar'), 'M-ched']]);
  const { payload } = buildPosOrderPayload(order(), IDS, ids);
  assert.deepEqual(payload.items[0].options, [
    { group: 'Eko (3x)', name: 'Margherita', quantity: 2, price: 0 },
    { group: 'Eko (3x)', name: 'Salamanca', quantity: 1, price: 0 },
    { group: 'İçecek (3x)', name: 'Pepsi', quantity: 2, price: 0 },
    { group: 'İçecek (3x)', name: 'Ayran', quantity: 1, price: 0 },
  ]);
  assert.deepEqual(payload.items[1].options, [{ id: 'M-ched', group: 'Peynir Mantarlı Seçenekleri', name: 'ekstra cheddar', quantity: 1, price: 60 }]);
});

test('the same option id of another product is not used', () => {
  const ids = new Map([[optionIdKey('other', 'Peynir Mantarlı Seçenekleri', 'ekstra cheddar'), 'M-x']]);
  assert.equal(buildPosOrderPayload(order(), IDS, ids).payload.items[1].options![0].id, undefined);
});

test('quoted prices are what the customer was told', () => {
  const { payload } = buildPosOrderPayload(order(), IDS);
  assert.equal(payload.items[1].quotedUnitPrice, 610);
  assert.equal(payload.quotedTotal, 1859);
  assert.equal(payload.quotedTotal, payload.items.reduce((t, i) => t + i.quotedUnitPrice * i.quantity, 0) - (payload.discount ?? 0));
});

test('no choices: modifiers [] and no options field; old body fields unchanged', () => {
  const { payload } = buildPosOrderPayload(
    order({ deliveryType: 'PICKUP', discountAmount: 4.5, totalPrice: 40.5, notes: '[VOICE] not', items: [{ menuItemId: 'pm', menuItemName: 'Ayran', qty: 1, unitPrice: 45, notes: null, optionsJson: null }] }),
    IDS,
  );
  assert.deepEqual(payload.items, [{ menuItemId: 'P-pm', quantity: 1, modifiers: [], notes: undefined, quotedUnitPrice: 45 }]);
  assert.equal(payload.type, 'TAKEAWAY');
  assert.equal(payload.source, 'VOICE');
  assert.equal(payload.discount, 4.5);
  assert.equal(payload.externalOrderId, 'o1');
});

test('older stored shapes still read; empty ones are dropped', () => {
  assert.deepEqual(readChoices(['Ayran', { name: 'Pepsi' }, { optionName: '  ' }, {}, null]).map((c) => c.name), ['Ayran', 'Pepsi']);
  assert.deepEqual(readChoices('x'), []);
});

test('a product with no POS id is written into the order note, after [VOICE]', () => {
  const { payload, skipped } = buildPosOrderPayload(order({ notes: '[VOICE] zili çalma' }), new Map([['pm', 'P-pm']]));
  assert.equal(skipped.length, 1);
  assert.equal(payload.items.length, 1);
  assert.ok(payload.notes!.startsWith('[VOICE] zili çalma\n'));
  assert.ok(payload.notes!.includes("1x 3'lü Eko Pizza + İçecek (Margherita, Salamanca, Margherita, Pepsi, Pepsi, Ayran)"));
  assert.equal(payload.source, 'VOICE');
});

test('pushOrder really sends the choices (tenant-scoped reads)', async () => {
  const wheres: any[] = [];
  fake.__handlers.tenant = { findUnique: async () => ({ posApiUrl: 'http://pos.invalid/', posApiKey: 'k' }) };
  fake.__handlers.order = { findFirst: async () => ({ ...order(), externalOrderId: null }), update: async () => ({}) };
  fake.__handlers.menuItem = {
    findMany: async (a: any) => {
      wheres.push(a.where);
      return [
        { id: 'pack', externalItemId: 'P-pack', optionGroups: [{ group: { name: 'İçecek (3x)', options: [{ name: 'Pepsi', externalOptionId: 'I-pepsi' }, { name: 'Ayran', externalOptionId: null }] } }] },
        { id: 'pm', externalItemId: 'P-pm', optionGroups: [] },
      ];
    },
  };
  let body: any;
  globalThis.fetch = (async (_u: string, o: any) => {
    body = JSON.parse(o.body);
    return { ok: true, json: async () => ({ orderId: 'pos1', orderNumber: 1 }) };
  }) as any;
  await posIntegrationService.pushOrder('t1', 'o1');
  assert.equal(wheres[0].tenantId, 't1');
  assert.deepEqual(body.items[0].modifiers, ['Margherita', 'Salamanca', 'Margherita', 'Pepsi', 'Pepsi', 'Ayran']);
  assert.deepEqual(body.items[0].options.find((o: any) => o.name === 'Pepsi'), { id: 'I-pepsi', group: 'İçecek (3x)', name: 'Pepsi', quantity: 2, price: 0 });
  assert.deepEqual(body.items[1].modifiers, ['ekstra cheddar']);
});

test('payment method (review 29.11): cash → CASH, card at the door → CREDIT_CARD, paid online → NO field + a note at the END; never ONLINE', () => {
  assert.equal(posPaymentMethod('CASH', false), 'CASH');
  assert.equal(posPaymentMethod('CREDIT_CARD', false), 'CREDIT_CARD');
  assert.equal(posPaymentMethod('CREDIT_CARD', true), undefined);
  assert.equal(posPaymentMethod(null, false), undefined);

  const cash = buildPosOrderPayload(order({ paymentMethod: 'CASH' }), IDS).payload;
  assert.equal(cash.paymentMethod, 'CASH');
  assert.equal(cash.notes, undefined);
  assert.equal(buildPosOrderPayload(order({ paymentMethod: 'CREDIT_CARD' }), IDS).payload.paymentMethod, 'CREDIT_CARD');

  const paid = buildPosOrderPayload(order({ paymentMethod: 'CREDIT_CARD', deliveryType: 'PICKUP', notes: '[VOICE] zili çalma' }), IDS, new Map(), { amount: 1859 }).payload;
  assert.equal('paymentMethod' in paid, false, 'paid online: paymentMethod is not sent');
  assert.ok(!JSON.stringify(paid).includes('ONLINE"'), 'the value ONLINE is never sent');
  assert.ok(paid.notes!.startsWith('[VOICE] zili çalma\n'), `[VOICE] stays first: ${paid.notes}`);
  assert.ok(paid.notes!.endsWith('\nONLINE ÖDENDİ (1859.00 TL) — ürün bedelini TAHSİL ETMEYİN'), paid.notes);
  assert.equal(paid.source, 'VOICE');
  assert.equal(onlinePaidNote(610), 'ONLINE ÖDENDİ (610.00 TL) — ürün bedelini TAHSİL ETMEYİN');

  // a missing product line and the paid line: the paid line is the last one
  const both = buildPosOrderPayload(order({ deliveryType: 'PICKUP' }), new Map([['pm', 'P-pm']]), new Map(), { amount: 610 }).payload;
  const lines = both.notes!.split('\n');
  assert.match(lines[0], /^POS'ta karşılığı olmayan ürün/);
  assert.match(lines[lines.length - 1], /^ONLINE ÖDENDİ \(610\.00 TL\)/);
  assert.equal('paymentMethod' in buildPosOrderPayload(order(), IDS).payload, false, 'unknown → not sent (old body)');
});

test('pushOrder of an order paid online: no paymentMethod, the note with what iyzico charged; a door card stays CREDIT_CARD', async () => {
  for (const [payments, method] of [[[{ amount: 1859 }], undefined], [[], 'CREDIT_CARD']] as const) {
    const wheres: any[] = [];
    fake.__handlers.tenant = { findUnique: async () => ({ posApiUrl: 'http://pos.invalid/', posApiKey: 'k' }) };
    fake.__handlers.order = {
      findFirst: async () => ({ ...order({ paymentMethod: 'CREDIT_CARD', deliveryType: 'PICKUP' }), externalOrderId: null }),
      update: async () => ({}),
    };
    fake.__handlers.menuItem = { findMany: async () => [{ id: 'pack', externalItemId: 'P-pack', optionGroups: [] }, { id: 'pm', externalItemId: 'P-pm', optionGroups: [] }] };
    fake.__handlers.orderPayment = {
      findMany: async (a: any) => {
        wheres.push(a.where);
        return payments;
      },
    };
    let body: any;
    globalThis.fetch = (async (_u: string, o: any) => {
      body = JSON.parse(o.body);
      return { ok: true, status: 201, json: async () => ({ orderId: 'pos1', orderNumber: 1 }) };
    }) as any;
    await posIntegrationService.pushOrder('t1', 'o1');
    assert.deepEqual(wheres[0], { orderId: 'o1', tenantId: 't1', method: 'CREDIT_CARD', status: 'SUCCESS' });
    assert.equal(body.paymentMethod, method);
    if (method) assert.equal(body.notes, undefined);
    else assert.equal(body.notes, 'ONLINE ÖDENDİ (1859.00 TL) — ürün bedelini TAHSİL ETMEYİN');
    fake.__reset();
  }
});

test('courier fee: the fee the customer was told goes to the POS on delivery; never on pickup; not told → not sent', () => {
  assert.equal(buildPosOrderPayload(order({ deliveryFee: 25 }), IDS).payload.deliveryFee, 25);
  assert.equal(buildPosOrderPayload(order({ deliveryFee: 0 }), IDS).payload.deliveryFee, 0);
  assert.equal('deliveryFee' in buildPosOrderPayload(order({ deliveryFee: 25, deliveryType: 'PICKUP' }), IDS).payload, false);
  assert.equal('deliveryFee' in buildPosOrderPayload(order(), IDS).payload, false);
});

test('paid online + a courier fee (review 29.11): the fee still goes to the POS, the note says it is NOT included in the online amount', () => {
  const paid = { amount: 1859 };
  const withFee = buildPosOrderPayload(order({ paymentMethod: 'CREDIT_CARD', deliveryFee: 25 }), IDS, new Map(), paid).payload;
  assert.equal(withFee.deliveryFee, 25, 'deliveryFee still sent');
  assert.equal('paymentMethod' in withFee, false);
  assert.equal(withFee.notes, 'ONLINE ÖDENDİ (1859.00 TL, kurye ücreti dahil değil) — ürün bedelini TAHSİL ETMEYİN');
  // delivery, fee never told (OtOrder applies its default): not included either
  assert.match(buildPosOrderPayload(order({ deliveryFee: null }), IDS, new Map(), paid).payload.notes!, /kurye ücreti dahil değil/);
  // told fee 0 / pickup: the plain line
  for (const over of [{ deliveryFee: 0 }, { deliveryType: 'PICKUP', deliveryFee: 25 }]) {
    assert.equal(buildPosOrderPayload(order(over), IDS, new Map(), paid).payload.notes, 'ONLINE ÖDENDİ (1859.00 TL) — ürün bedelini TAHSİL ETMEYİN', JSON.stringify(over));
  }
  // cash with a fee: no online line at all
  assert.equal(buildPosOrderPayload(order({ paymentMethod: 'CASH', deliveryFee: 25 }), IDS).payload.notes, undefined);
  assert.equal(onlinePaidNote(100, true), 'ONLINE ÖDENDİ (100.00 TL, kurye ücreti dahil değil) — ürün bedelini TAHSİL ETMEYİN');
});
