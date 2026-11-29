/**
 * Online payment AFTER the order reached the POS (review 29.11): the order
 * went to the POS as cash / card at the door, then the customer paid online
 * (payment change). The POS is not updated, so staff get ONE notice "paid
 * online — do not collect". No customer data in it.
 * Run: node scripts/test-api.mjs payment-after-pos
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { conversationFlowService } from '../conversation-flow.service';
import { inboxService } from '../inbox.service';
import { orderService } from '../order.service';
import { whatsappService } from '../whatsapp.service';
import { whatsappProviderService } from '../whatsapp-provider.service';
import { whatsappConfigService } from '../whatsapp-config.service';
import { TEMPLATES } from '../message-templates';

const fake = prismaClient as unknown as FakePrisma;
const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length) restores.pop()!();
  fake.__reset();
});
function patch(target: any, name: string, fn: (...a: any[]) => any) {
  const orig = target[name];
  target[name] = fn;
  restores.push(() => (target[name] = orig));
}

const STAFF = '905000000001';
const CUSTOMER_PHONE = '905551112233';
const CUSTOMER_NAME = 'Deneme Müşteri';

function setup(order: Record<string, any>, onlinePayments: number) {
  const staff: string[] = [];
  const customer: string[] = [];
  const conv = { id: 'c1', tenantId: 't1', customerPhone: CUSTOMER_PHONE, customerName: CUSTOMER_NAME, phase: 'ORDER_CONFIRMED' };
  patch(inboxService, 'getConversationRaw', async () => conv);
  patch(inboxService, 'updateConversationPhase', async () => undefined);
  const submitted: any[] = [];
  patch(orderService, 'setPendingConfirmation', async (...a: any[]) => (submitted.push(a), { orderNumber: 9, totalPrice: 610 }));
  patch(whatsappService, 'sendText', async (_t: string, _c: string, text: string) => customer.push(text));
  patch(whatsappConfigService, 'getDecryptedConfig', async () => ({ phoneNumberId: 'pn', accessToken: 'tok' }));
  patch(whatsappProviderService, 'sendTextWithConfig', async (phone: string, text: string) => {
    assert.equal(phone, STAFF);
    staff.push(text);
    return { messageId: 's' };
  });
  patch(whatsappProviderService, 'sendTemplateWithConfig', async () => (staff.push('[template]'), { messageId: 's' }));
  const countWheres: any[] = [];
  fake.__handlers.tenant = { findUnique: async () => ({ orderNotifyPhones: [STAFF] }) };
  fake.__handlers.order = {
    findFirst: async (a: any) => (a.where.id === 'o1' && a.where.tenantId === 't1' ? { ...order } : null),
    update: async (a: any) => Object.assign(order, a.data),
  };
  fake.__handlers.orderPayment = { count: async (a: any) => (countWheres.push(a.where), onlinePayments) };
  fake.__handlers.conversation = { update: async () => ({}) };
  return { staff, customer, countWheres, submitted };
}

const confirmed = (over: Record<string, any> = {}) => ({
  status: 'CONFIRMED', orderNumber: 42, paymentMethod: 'CASH', externalOrderId: 'pos-77', posPushFailedAt: null, ...over,
});

test('in the POS as cash, then paid online: ONE staff notice "Sipariş #N ONLINE ÖDENDİ — POS\'ta tahsil etmeyin", no customer data', async () => {
  const s = setup(confirmed(), 1);
  await conversationFlowService.handlePaymentCompleted('t1', 'c1', 'o1', true);
  assert.deepEqual(s.customer, [TEMPLATES.paymentChangeSuccess(42)]);
  assert.equal(s.staff.length, 1, JSON.stringify(s.staff));
  assert.ok(s.staff[0].startsWith("*Sipariş #42 ONLINE ÖDENDİ — POS'ta tahsil etmeyin*"), s.staff[0]);
  assert.ok(!s.staff[0].includes(CUSTOMER_PHONE) && !s.staff[0].includes(CUSTOMER_NAME), 'no customer data');
  assert.deepEqual(s.countWheres[0], { orderId: 'o1', tenantId: 't1', method: 'CREDIT_CARD', status: 'SUCCESS' });
});

test('given up and entered by hand (posPushFailedAt): the notice too', async () => {
  const s = setup(confirmed({ externalOrderId: null, posPushFailedAt: new Date() }), 1);
  await conversationFlowService.handlePaymentCompleted('t1', 'c1', 'o1', true);
  assert.equal(s.staff.length, 1);
});

test('not in the POS yet (being sent / retrying): no notice — the next push carries the paid-online note', async () => {
  const s = setup(confirmed({ externalOrderId: null, posPushFailedAt: null }), 1);
  await conversationFlowService.handlePaymentCompleted('t1', 'c1', 'o1', true);
  assert.equal(s.staff.length, 0);
  assert.deepEqual(s.customer, [TEMPLATES.paymentChangeSuccess(42)]);
});

test('an order already paid online (a 2nd successful online payment = an addition): no notice', async () => {
  const s = setup(confirmed({ paymentMethod: 'CREDIT_CARD' }), 2);
  await conversationFlowService.handlePaymentCompleted('t1', 'c1', 'o1', true);
  assert.equal(s.staff.length, 0);
});

test('a failed payment change and the normal (DRAFT) online payment: no notice', async () => {
  const s = setup(confirmed(), 1);
  await conversationFlowService.handlePaymentCompleted('t1', 'c1', 'o1', false);
  assert.equal(s.staff.length, 0);
  restores.splice(0).reverse().forEach((r) => r());
  fake.__reset();
  const s2 = setup({ status: 'DRAFT', orderNumber: null, externalOrderId: null, posPushFailedAt: null }, 1);
  await conversationFlowService.handlePaymentCompleted('t1', 'c1', 'o1', true);
  assert.equal(s2.submitted.length, 1);
  assert.equal(s2.staff.length, 0);
});

test('review 29.11 third DÜŞÜK-11: a courier fee told on the delivery → the staff notice says it is NOT in the online amount; the customer text is unchanged', async () => {
  const s = setup(confirmed({ deliveryType: 'DELIVERY', deliveryFee: 25 }), 1);
  const selects: any[] = [];
  const find = fake.__handlers.order.findFirst;
  fake.__handlers.order.findFirst = async (a: any) => (selects.push(a.select), find(a));
  await conversationFlowService.handlePaymentCompleted('t1', 'c1', 'o1', true);
  assert.equal(s.staff.length, 1, JSON.stringify(s.staff));
  assert.ok(s.staff[0].endsWith('\nKurye ücreti (25.00 TL) online ödemeye dahil değil.'), s.staff[0]);
  assert.deepEqual(s.customer, [TEMPLATES.paymentChangeSuccess(42)]);
  assert.equal(selects[0].deliveryType, true);
  assert.equal(selects[0].deliveryFee, true);
  for (const over of [{ deliveryType: 'DELIVERY', deliveryFee: null }, { deliveryType: 'DELIVERY', deliveryFee: 0 }, { deliveryType: 'PICKUP', deliveryFee: 25 }, {}]) {
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
    const t = setup(confirmed(over), 1);
    await conversationFlowService.handlePaymentCompleted('t1', 'c1', 'o1', true);
    assert.equal(t.staff.length, 1, JSON.stringify(over));
    assert.ok(!t.staff[0].includes('Kurye ücreti'), `${JSON.stringify(over)}: ${t.staff[0]}`);
  }
});
