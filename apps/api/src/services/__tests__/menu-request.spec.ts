/**
 * Menu request in every conversation state (menu contract, 27.09).
 *
 * Live evidence (SuperPersonel, 22–24.09): 9 of 13 real menu requests got no
 * menu. The phase handlers took "menüyü görebilir miyim" as the answer to their
 * own question: a survey complaint comment, "Tamam, ekleme kaydedildi!", a
 * saved address name, a written delivery address, a campaign consent. OtOrder
 * had the same holes, plus the opposite bug: "2'li pizza menü" dumped the menu
 * instead of reaching the cart.
 *
 * The rule under test: a plain menu request gets the menu in ANY state. A step
 * that waits for an answer keeps its phase / sub-state / flowMetadata, gets
 * the menu without the general footer, then its own question again with its
 * buttons; nothing is written. Survey / consent questions are closed.
 *
 * Real flow code, in-memory Prisma fake, stubbed WhatsApp/LLM (same pattern as
 * transcripts.spec.ts). Run: node scripts/test-api.mjs
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import prismaClient from '../../db/prisma';
import type { FakePrisma } from './fakes/prisma';
import { conversationFlowService } from '../conversation-flow.service';
import { nluOrchestratorService } from '../nlu/orchestrator.service';
import { inboxService } from '../inbox.service';
import { whatsappService } from '../whatsapp.service';
import { billingService } from '../billing.service';
import { storeService } from '../store.service';
import { orderService } from '../order.service';
import { orderPaymentService } from '../order-payment.service';
import { savedAddressService } from '../saved-address.service';
import { surveyService } from '../survey.service';
import { broadcastService } from '../broadcast.service';
import { upsellService } from '../upsell.service';
import { menuMediaService } from '../menu-media.service';
import { geoService } from '../geo.service';
import { menuCandidateService } from '../nlu/menu-candidate.service';
import { whatsappProviderService } from '../whatsapp-provider.service';
import { chatbotService } from '../chatbot.service';
import { whisperService } from '../nlu/whisper.service';
import { TEMPLATES } from '../message-templates';
import { humanHandoffService, HUMAN_FORWARDED_REPLY, HUMAN_FORWARDED_SHORT, HUMAN_CLOSED_REPLY, HUMAN_BUSY_NOTICE } from '../human-handoff.service';
import type { GeoCheckResult, MessageDto, WhatsAppWebhookPayload } from '@whatres/shared';

const fake = prismaClient as unknown as FakePrisma;

// ---------------------------------------------------------------- helpers (as in transcripts.spec.ts)

const restores: Array<() => void> = [];
function stub(obj: object, key: string, impl: (...args: any[]) => unknown): Array<any[]> {
  const target = obj as Record<string, unknown>;
  if (typeof target[key] !== 'function') throw new Error(`cannot stub ${key}`);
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
  fake.__reset();
});

const TWO_PIZZA = {
  menuItemId: 'mi-2li',
  menuItemName: "2'li Pizza Menü",
  qty: 1,
  unitPrice: 1060,
  optionsJson: [{ groupName: '1. Pizza', optionName: 'Margarita', priceDelta: 0 }],
  extrasJson: null,
  notes: null,
};

const MENU_MEDIA = [
  { id: 'mm1', type: 'IMAGE', url: 'https://cdn.test/menu-1.jpg', filename: 'menu-1.jpg', caption: null },
  { id: 'mm2', type: 'IMAGE', url: 'https://cdn.test/menu-2.jpg', filename: 'menu-2.jpg', caption: 'Pizzalar' },
];

type Sent = { method: string; body: string; buttons?: Array<{ id: string; title: string }> };

interface FlowSetup {
  phase: string;
  order?: any | null;
  conv?: Record<string, unknown>;
  geoCheck?: GeoCheckResult | null;
  candidates?: Array<{ menuItemId: string; name: string; score: number }>;
  messageFindFirst?: (args: any) => unknown;
  messageFindMany?: (args: any) => unknown;
  media?: unknown[];
  pendingPayment?: unknown;
}

function draftOrder(extra: Record<string, unknown> = {}) {
  return {
    id: 'o1',
    tenantId: 't1',
    conversationId: 'c1',
    status: 'DRAFT',
    createdAt: new Date(Date.now() - 20 * 60 * 1000),
    deliveryType: 'DELIVERY',
    deliveryAddress: null,
    discountPercent: null,
    discountAmount: null,
    totalPrice: 1060,
    notes: null,
    items: [{ ...TWO_PIZZA }],
    ...extra,
  };
}

function setupFlow(s: FlowSetup) {
  const sent: Sent[] = [];
  const order = s.order === undefined ? draftOrder() : s.order;
  const conv: Record<string, any> = {
    id: 'c1',
    tenantId: 't1',
    phase: s.phase,
    status: 'OPEN',
    customerPhone: '905551112233',
    kvkkConsentAt: new Date(),
    activeOrderId: order ? order.id : null,
    flowSubState: null,
    flowMetadata: null,
    ...s.conv,
  };

  stub(inboxService, 'getConversationRaw', async () => conv);
  const phaseUpdates = stub(
    inboxService,
    'updateConversationPhase',
    async (_t: string, _c: string, phase: string, orderId?: string | null) => {
      conv.phase = phase;
      if (orderId !== undefined) conv.activeOrderId = orderId;
    }
  );
  stub(inboxService, 'getConversationGeoCheck', async () => s.geoCheck ?? null);
  stub(inboxService, 'updateConversationGeoCheck', async () => undefined);
  stub(billingService, 'isSubscriptionActive', async () => ({ active: true }));
  stub(storeService, 'areAllStoresClosed', async () => false);
  stub(orderService, 'findActiveOrderForConversation', async () => null);
  const statusChanges = stub(orderService, 'setPendingConfirmation', async () => ({ orderNumber: 1 }));
  stub(savedAddressService, 'getByCustomerPhone', async () => []);
  const savedAddresses = stub(savedAddressService, 'create', async () => ({ id: 'sa1' }));
  stub(menuCandidateService, 'findCandidates', async () =>
    (s.candidates ?? []).map((c) => ({ category: 'x', basePrice: 50, synonymsMatched: [], ...c }))
  );
  stub(menuMediaService, 'getMediaForTenant', async () => s.media ?? MENU_MEDIA);
  stub(orderPaymentService, 'getPendingPayment', async () => s.pendingPayment ?? null);
  const cashPayments = stub(orderPaymentService, 'recordCashPayment', async () => undefined);
  const cardPayments = stub(orderPaymentService, 'initiateCardPayment', async () => ({
    checkoutFormUrl: 'https://pay.test/new',
  }));
  const surveys = stub(surveyService, 'createSurvey', async () => ({ id: 'sv-new' }));
  const comments = stub(surveyService, 'addComment', async () => undefined);
  const optIns = stub(broadcastService, 'handleOptInResponse', async () => undefined);
  stub(broadcastService, 'askOptIn', async () => false);
  const upsellEvents = stub(upsellService, 'logEvent', async () => undefined);
  stub(geoService, 'getTypedAddressTerms', async () => ({
    store: { id: 's1', name: 'High Five', phone: '03745550000' },
    deliveryFee: 0,
    minBasket: 100,
    maxRadiusKm: 3,
  }));

  stub(whatsappService, 'sendText', async (_t: string, _c: string, body: string) => {
    sent.push({ method: 'sendText', body });
  });
  stub(whatsappService, 'sendLocationRequest', async (_t: string, _c: string, body: string) => {
    sent.push({ method: 'sendLocationRequest', body });
  });
  stub(
    whatsappService,
    'sendInteractiveButtons',
    async (_t: string, _c: string, body: string, buttons: any) => {
      sent.push({ method: 'sendInteractiveButtons', body, buttons });
    }
  );
  stub(whatsappService, 'sendListMessage', async (_t: string, _c: string, body: string) => {
    sent.push({ method: 'sendListMessage', body });
  });
  stub(whatsappService, 'sendImage', async (_t: string, _c: string, url: string) => {
    sent.push({ method: 'sendImage', body: url });
  });
  stub(whatsappService, 'sendDocument', async (_t: string, _c: string, url: string) => {
    sent.push({ method: 'sendDocument', body: url });
  });

  const nluCalls = stub(nluOrchestratorService, 'processMessage', async () => {
    if (order) {
      order.items.push({ ...TWO_PIZZA });
      order.totalPrice += 1060;
    }
    return {
      success: true,
      draftOrderId: order?.id,
      itemsExtracted: true,
      confirmationMessage: "Siparişiniz:\n\n  2x 2'li Pizza Menü",
    };
  });

  fake.__handlers.conversationLock = { findUnique: async () => null };
  fake.__handlers.conversationAssignment = { findUnique: async () => null };
  fake.__handlers.tenant = { findUnique: async () => null };
  fake.__handlers.message = {
    findFirst: async (a: any) => (s.messageFindFirst ? s.messageFindFirst(a) : null),
    findMany: async (a: any) => (s.messageFindMany ? s.messageFindMany(a) : []),
  };
  fake.__handlers.order = {
    findFirst: async (a: any) => {
      const st = a?.where?.status;
      if (!order || (st && typeof st === 'object')) return null;
      if (a?.where?.id && a.where.id !== order.id) return null;
      return !st || st === order.status ? order : null;
    },
    update: async (a: any) => {
      const { items, ...rest } = a.data;
      Object.assign(order, rest);
      if (items?.create) order.items = items.create.map((i: any) => ({ ...i }));
      return order;
    },
    findFirstOrThrow: async () => {
      if (!order) throw new Error('not found');
      return order;
    },
    updateMany: async (a: any) => {
      if (!order || (a.where.status && a.where.status !== order.status) || (a.where.externalOrderId === null && order.externalOrderId)) {
        return { count: 0 };
      }
      Object.assign(order, a.data);
      return { count: 1 };
    },
  };
  fake.__handlers.conversation = {
    update: async (a: any) => Object.assign(conv, a.data),
    updateMany: async (a: any) => {
      if (a.where?.status && a.where.status !== conv.status) return { count: 0 };
      Object.assign(conv, a.data);
      return { count: 1 };
    },
    findUnique: async () => ({ flowMetadata: conv.flowMetadata }),
  };

  const before = {
    phase: conv.phase,
    flowSubState: conv.flowSubState,
    flowMetadata: conv.flowMetadata,
    order: order ? JSON.stringify(order) : null,
  };
  return {
    sent,
    conv,
    order,
    before,
    nluCalls,
    phaseUpdates,
    statusChanges,
    savedAddresses,
    cashPayments,
    cardPayments,
    surveys,
    comments,
    optIns,
    upsellEvents,
  };
}
type Flow = ReturnType<typeof setupFlow>;

let msgSeq = 0;
function send(text: string, payload: Partial<WhatsAppWebhookPayload> = {}, kind = 'TEXT') {
  const message = { id: `m${++msgSeq}`, kind, text, direction: 'IN' } as unknown as MessageDto;
  return conversationFlowService.handleIncomingMessage(
    't1',
    'c1',
    message,
    payload as WhatsAppWebhookPayload
  );
}
/** A voice note the (stubbed) Whisper transcribes as `transcript`. */
function sendVoice(transcript: string) {
  stub(whisperService, 'isAvailable', () => true);
  stub(whisperService, 'transcribeVoiceMessage', async () => transcript);
  const message = {
    id: `m${++msgSeq}`,
    kind: 'VOICE',
    text: null,
    direction: 'IN',
    payloadJson: { voiceId: 'v1' },
  } as unknown as MessageDto;
  return conversationFlowService.handleIncomingMessage('t1', 'c1', message, {} as WhatsAppWebhookPayload);
}
/** A tenant whose working hours say "closed today" (every day is closed). */
function closedToday() {
  const closed = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  fake.__handlers.tenant = {
    findUnique: async () => ({ isBusy: false, busyEstimateMinutes: null, busyMessage: null, workingHours: { closed } }),
  };
}
const said = (sent: Sent[], re: RegExp) => sent.some((m) => re.test(m.body));
const bodies = (sent: Sent[]) => JSON.stringify(sent.map((m) => `${m.method}: ${m.body}`));
const writes = (model: string, method: string) =>
  fake.__calls.filter((c) => c.model === model && c.method === method);
const hasButton = (id: string) => (m: Sent) => !!m.buttons?.some((b) => b.id === id);

const FOOTER = TEMPLATES.menuMediaFooter;
const BRIDGE = TEMPLATES.menuResumeBridge;

/** Menu images, no general footer, the bridge, then the step's own question; nothing changed or written. */
function expectMenuThenSameStep(s: Flow, isQuestion: (m: Sent) => boolean) {
  const iImage = s.sent.findIndex((m) => m.method === 'sendImage');
  assert.ok(iImage >= 0, `menu not sent: ${bodies(s.sent)}`);
  assert.equal(s.sent.filter((m) => m.method === 'sendImage').length, MENU_MEDIA.length);
  assert.ok(!s.sent.some((m) => m.body === FOOTER), `general footer sent while a step is open: ${bodies(s.sent)}`);
  const iBridge = s.sent.findIndex((m) => m.body === BRIDGE);
  assert.ok(iBridge > iImage, `bridge must follow the menu: ${bodies(s.sent)}`);
  assert.ok(
    s.sent.some((m, i) => i > iBridge && isQuestion(m)),
    `the step question was not asked again: ${bodies(s.sent)}`
  );
  assert.equal(s.conv.phase, s.before.phase, 'phase unchanged');
  assert.equal(s.conv.flowSubState, s.before.flowSubState, 'sub-state unchanged');
  assert.equal(s.conv.flowMetadata, s.before.flowMetadata, 'flowMetadata unchanged');
  assert.equal(s.phaseUpdates.length, 0, 'phase never written');
  assert.equal(writes('conversation', 'update').length, 0, 'conversation never written');
  assert.equal(s.nluCalls.length, 0, 'never reaches the NLU');
  assert.equal(s.order ? JSON.stringify(s.order) : null, s.before.order, 'order untouched');
  for (const model of ['order', 'orderItem']) {
    for (const method of ['create', 'update', 'updateMany', 'delete', 'deleteMany']) {
      assert.equal(writes(model, method).length, 0, `${model}.${method} must not run`);
    }
  }
  assert.equal(s.statusChanges.length + s.cashPayments.length + s.cardPayments.length, 0, 'no order submitted');
  assert.equal(s.savedAddresses.length, 0, 'no address saved');
}

/** Free state: menu + the usual footer, never the bridge. */
function expectMenuWithFooter(s: Flow) {
  const iImage = s.sent.findIndex((m) => m.method === 'sendImage');
  assert.ok(iImage >= 0, `menu not sent: ${bodies(s.sent)}`);
  assert.ok(s.sent.findIndex((m) => m.body === FOOTER) > iImage, `footer missing: ${bodies(s.sent)}`);
  assert.ok(!s.sent.some((m) => m.body === BRIDGE));
  assert.equal(s.nluCalls.length, 0, 'never reaches the NLU');
}

// ---------------------------------------------------------------- free states

test('IDLE: "menüyü görebilir miyim" gets the menu (media + footer), stays IDLE', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null });
  await send('menüyü görebilir miyim');
  expectMenuWithFooter(s);
  assert.ok(said(s.sent, /^Menümüze göz atın/));
  assert.equal(s.conv.phase, 'IDLE');
});

test('IDLE: forms the old ≤3-word check missed ("merhaba menü", "menüyü görmek istiyorum", 4+ words)', async () => {
  for (const text of ['merhaba menü', 'menüyü görmek istiyorum', 'menüyü görebilir miyim acaba']) {
    const s = setupFlow({ phase: 'IDLE', order: null });
    await send(text);
    expectMenuWithFooter(s);
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
});

test('IDLE: no menu media uploaded → the existing menuNotAvailable note', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null, media: [] });
  await send('menü');
  assert.ok(said(s.sent, /Menü görseli henüz yüklenmemiş/), bodies(s.sent));
  assert.equal(s.nluCalls.length, 0);
});

test('IDLE + REORDER_LIST_SHOWN: the stale favourites sub-state is dropped, menu sent', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null, conv: { flowSubState: 'REORDER_LIST_SHOWN' } });
  await send('menü');
  expectMenuWithFooter(s);
  assert.equal(s.conv.flowSubState, null);
});

test('AGENT_HANDOFF: menu sent, phase back to IDLE', async () => {
  const s = setupFlow({ phase: 'AGENT_HANDOFF', order: null });
  await send('menünüz var mı');
  expectMenuWithFooter(s);
  assert.equal(s.conv.phase, 'IDLE');
});

test('ORDER_COLLECTING: menu with footer, phase kept, open special-request question asked again', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING' });
  const question = 'Hangisini istersiniz: İtaliano Yarım (300.00 TL), İtaliano Tam (500.00 TL)?';
  stub(nluOrchestratorService, 'getOpenSpecialRequestQuestion', async () => question);
  await send('menüyü göster');
  expectMenuWithFooter(s);
  const iFooter = s.sent.findIndex((m) => m.body === FOOTER);
  assert.ok(s.sent.findIndex((m) => m.body === question) > iFooter, bodies(s.sent));
  assert.equal(s.conv.phase, 'ORDER_COLLECTING');
  assert.equal(s.order.items.length, 1);
  assert.equal(s.phaseUpdates.length, 0);
});

test('ORDER_COLLECTING: "2\'li Pizza Menü" is an order — it reaches the NLU/cart, never the menu dump', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING' });
  await send("2'li Pizza Menü");
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
  assert.equal(s.order.items.length, 2);
  assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
  assert.ok(!said(s.sent, /^Menümüze göz atın/));
});

test('ORDER_REVIEW: "pizza menü" is an order too — NLU, not the menu dump', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW' });
  await send('pizza menü');
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
  assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
});

// ---------------------------------------------------------------- steps waiting for an answer

test('OPTION_SELECTION: menu, then the option list again; no option chosen', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING', conv: { flowSubState: 'OPTION_SELECTION' } });
  fake.__handlers.orderItem = {
    findFirst: async () => ({ id: 'oi1', menuItemId: 'mi-2li', optionsJson: [], unitPrice: 1060 }),
  };
  fake.__handlers.menuItem = {
    findUnique: async () => ({
      id: 'mi-2li',
      name: "2'li Pizza Menü",
      optionGroups: [
        {
          group: {
            name: '1. Pizza',
            required: true,
            minSelect: 1,
            maxSelect: 1,
            options: [{ name: 'Margarita', priceDelta: 0 }],
          },
        },
      ],
    }),
  };
  await send('menüyü görebilir miyim');
  expectMenuThenSameStep(s, (m) => m.method === 'sendListMessage' && /1\. Pizza seçiminiz/.test(m.body));
  assert.ok(!said(s.sent, /Seçiminizi anlayamadım/));
});

test('SEAMLESS_ADDITION: "tamam menüyü atar mısın" is not "ekleme kaydedildi" — menu, then the open question', async () => {
  const clarification = 'Hangi boy olsun: Kucuk mu, Buyuk mu?';
  const s = setupFlow({
    phase: 'ORDER_COLLECTING',
    conv: { flowSubState: 'SEAMLESS_ADDITION', flowMetadata: JSON.stringify({ parentOrderId: 'o0' }) },
    // newest first; menu messages of this turn are skipped
    messageFindMany: () => [
      { kind: 'TEXT', text: TEMPLATES.menuResumeBridge, payloadJson: { isSystemMessage: true } },
      { kind: 'IMAGE', text: 'Menu', payloadJson: { isSystemMessage: true, imageUrl: 'https://cdn.test/menu-1.jpg' } },
      { kind: 'TEXT', text: TEMPLATES.menuMediaIntro, payloadJson: { isSystemMessage: true } },
      { kind: 'TEXT', text: clarification, payloadJson: { isSystemMessage: true } },
    ],
  });
  await send('tamam menüyü atar mısın');
  expectMenuThenSameStep(s, (m) => m.method === 'sendText' && m.body === clarification);
  assert.ok(!said(s.sent, /ekleme kaydedildi/), bodies(s.sent));
});

test('ORDER_REVIEW: menu, then the cart summary with Onayla/Iptal again', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW' });
  await send('menünüz var mı');
  expectMenuThenSameStep(s, (m) => hasButton('confirm_order')(m) && /2'li Pizza Menü/.test(m.body));
});

test('UPSELL_OFFERED: "tamam menüyü göster" adds NOTHING — menu, then the offer with its buttons', async () => {
  const s = setupFlow({
    phase: 'ORDER_REVIEW',
    conv: {
      flowSubState: 'UPSELL_OFFERED',
      flowMetadata: JSON.stringify({
        upsellItemId: 'mi-kola',
        upsellItemName: 'Kola',
        upsellPrice: 50,
        upsellSource: 'rule',
      }),
    },
  });
  await send('tamam menüyü göster');
  expectMenuThenSameStep(s, (m) => hasButton('upsell_accept')(m) && /Kola/.test(m.body));
  assert.equal(s.order.items.length, 1, 'no upsell item added');
  assert.equal(s.upsellEvents.length, 0, 'offer neither accepted nor rejected');
  assert.ok(!said(s.sent, /sepete eklendi/));
});

test('ORDER_REVIEW: "Onaylıyorum." (punctuation) and "onay" confirm the order', async () => {
  for (const t of ['Onaylıyorum.', 'onay', 'onaylıyoruz abi', 'yes', 'yes ✅', 'confirm']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW' });
    stub(upsellService, 'getSuggestion', async () => null);
    await send(t);
    assert.ok(s.sent.some(hasButton('delivery_type_pickup')), `${t}: ${bodies(s.sent)}`);
    restores.pop()!();
    while (restores.length) restores.pop()!();
    fake.__reset();
  }
});

test('ORDER_REVIEW: "evet iptal" / "yok iptal et" / "siparişi iptal edin" cancel the order, never confirm it', async () => {
  for (const t of ['evet iptal', 'yok iptal et', 'tamam siparişi iptal edin lütfen', 'ugh my call got moved, forget the order, cancel it', 'yes cancel it all, sorry']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW' });
    await send(t);
    assert.ok(said(s.sent, /iptal edildi/), `${t}: ${bodies(s.sent)}`);
    assert.ok(!s.sent.some(hasButton('delivery_type_pickup')));
    while (restores.length) restores.pop()!();
    fake.__reset();
  }
});

test('ORDER_REVIEW: "gel al" at the summary confirms and chooses Gel Al at once', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW' });
  stub(upsellService, 'getSuggestion', async () => null);
  await send('gel al');
  assert.equal(s.order.deliveryType, 'PICKUP', bodies(s.sent));
});

test('ORDER_CONFIRMED (owner decision 28.11): a placed order not yet at the POS is cancelled through the reject path (refund + notice), even with activeOrderId cleared', async () => {
  const s = setupFlow({ phase: 'ORDER_CONFIRMED', order: null, conv: { activeOrderId: null } });
  const placed: any = { id: 'o7', tenantId: 't1', conversationId: 'c1', orderNumber: 7, status: 'PENDING_CONFIRMATION', externalOrderId: null,
    items: [], orderPayments: [{ id: 'p1', method: 'CREDIT_CARD', status: 'SUCCESS' }], conversation: {} };
  fake.__handlers.order = {
    findFirst: async () => placed,
    findFirstOrThrow: async () => placed,
    update: async (a: any) => Object.assign(placed, a.data),
    updateMany: async (a: any) => {
      // atomic claim: status + not at the POS (review 28.11)
      if (placed.status !== a.where.status || (a.where.externalOrderId === null && placed.externalOrderId)) return { count: 0 };
      Object.assign(placed, a.data);
      return { count: 1 };
    },
  };
  const staff = stub(orderService, 'notifyStaff', async () => 1);
  const refunds = stub(orderPaymentService, 'initiateRefund', async () => undefined);
  await send('Siparişim iptal mi oldu?');
  assert.equal(placed.status, 'PENDING_CONFIRMATION', 'a status question never cancels');
  s.conv.phase = 'ORDER_CONFIRMED';
  await send('siparişi iptal etmeyin lütfen');
  assert.equal(placed.status, 'PENDING_CONFIRMATION', 'a refusal never cancels');
  s.conv.phase = 'ORDER_CONFIRMED';
  await send('abi maç ertelendi siparişi iptal et');
  assert.equal(staff.length, 1, 'the restaurant is told the customer cancelled');
  assert.equal(placed.status, 'CANCELLED', bodies(s.sent));
  assert.equal(refunds.length, 1, 'card payment refunded');
  assert.ok(said(s.sent, /Siparişiniz iptal edildi/), bodies(s.sent));
});

test('ORDER_CONFIRMED: an order already sent to the POS is NOT cancelled from chat — call the restaurant', async () => {
  const s = setupFlow({ phase: 'ORDER_CONFIRMED', order: null, conv: { activeOrderId: null } });
  const placed: any = { id: 'o8', status: 'PENDING_CONFIRMATION', externalOrderId: 'pos-123', items: [] };
  fake.__handlers.order = {
    findFirst: async () => placed,
    update: async (a: any) => Object.assign(placed, a.data),
  };
  await send('siparişi iptal et');
  assert.equal(placed.status, 'PENDING_CONFIRMATION');
  assert.ok(said(s.sent, /restoranımızı arayın/), bodies(s.sent));
});

test('ORDER_REVIEW (review 28.11): a note or one-item removal never cancels the whole order', async () => {
  for (const t of ['siparişte soğan istemiyorum', 'soğanı iptal edin', 'hepsi acısız olsun acı sos istemiyorum', 'siparişime peçete istemiyorum']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW' });
    await send(t);
    assert.ok(!said(s.sent, /iptal edildi/), `${t}: ${bodies(s.sent)}`);
    while (restores.length) restores.pop()!();
    fake.__reset();
  }
});

test('ORDER_REVIEW (review 28.11): a question or a typo is never an implicit confirm ("paket servis mi gel al mı", "evett", "Süre?")', async () => {
  for (const t of ['paket servis mi gel al mı', 'eve gelir mi', 'Süre?']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW' });
    stub(upsellService, 'getSuggestion', async () => null);
    await send(t);
    assert.ok(!s.sent.some(hasButton('delivery_type_pickup')), `${t}: ${bodies(s.sent)}`);
    assert.equal(s.conv.phase, 'ORDER_REVIEW', t);
    while (restores.length) restores.pop()!();
    fake.__reset();
  }
});

test('human request (owner decision 28.11): staff-visible note, the bot answers and keeps the order going (never silenced)', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW' });
  const created: any[] = [];
  fake.__handlers.message = { ...(fake.__handlers.message || {}), findFirst: async () => null, create: async (a: any) => (created.push(a.data), { id: 'm-sys' }) };
  await send('yetkili biriyle görüşmek istiyorum');
  assert.ok(created.some((d) => d.kind === 'SYSTEM' && String(d.text).startsWith('[insan-istegi]')), JSON.stringify(created));
  assert.ok(said(s.sent, /Talebinizi restoran ekibimize ilettim/), bodies(s.sent));
  assert.equal(s.conv.status, 'OPEN', 'the bot is not silenced');
  assert.equal(s.conv.phase, 'ORDER_REVIEW', 'the order step stays');
});

test('review 29.11 third DÜŞÜK-6: ORDER_REVIEW «evet, yetkiliyle görüşmek istiyorum» — the request is recorded AND the «evet» confirms the order (like «onayla, …»), never dropped', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW' });
  const created: any[] = [];
  fake.__handlers.message = { ...(fake.__handlers.message || {}), findFirst: async () => null, create: async (a: any) => (created.push(a.data), { id: 'm-sys' }) };
  await send('evet, yetkiliyle görüşmek istiyorum');
  assert.ok(created.some((d) => d.kind === 'SYSTEM' && String(d.text).startsWith('[insan-istegi]')), JSON.stringify(created));
  assert.ok(said(s.sent, /^Talebinizi restoran ekibimize ilettim\.$/), bodies(s.sent));
  assert.notEqual(s.conv.phase, 'ORDER_REVIEW', `the yes confirmed the order: ${bodies(s.sent)}`);
});

test('isHumanRequest: requests for a person, not other uses of the words', async () => {
  const { isHumanRequest } = await import('../nlu/flow-text-signals');
  for (const t of ['yetkili biriyle görüşmek istiyorum', 'bot değil insan olsun lütfen', 'canlı destek', 'destek', 'müdürle görüşebilir miyim', 'can I speak to a manager?', 'I want a real person', 'please call me back'])
    assert.ok(isHumanRequest(t), t);
  for (const t of ['2 pepperoni', 'personel indirimi var mı arkadaşlar için büyük sipariş vereceğiz', 'yetkili servis gibi hızlı olsun',
    // review 28.11
    'kapıya gelince beni arayın', 'Kurye gelmeden önce beni arasın lütfen', 'Please call me when you arrive', 'Kola soğuk mudur?',
    'doğru mudur', 'personel kaç kişi', 'personeliniz çok ilgili', 'personel çok kabaydı arayan da olmadı', 'arada bir de kola ekle'])
    assert.ok(!isHumanRequest(t), t);
  for (const t of ['müdürünüzle görüşmek istiyorum', 'personelle konuşabilir miyim', 'yetkili var mı', 'merhaba yetkiliyle görüşmek istiyorum', 'temsilciyle konuşmak istiyorum', 'bir yetkiliye bağlar mısınız', 'operatöre bağlayın'])
    assert.ok(isHumanRequest(t), t);
});

const UPSELL_CONV = {
  flowSubState: 'UPSELL_OFFERED',
  flowMetadata: JSON.stringify({ upsellItemId: 'mi-kola', upsellItemName: 'Kola', upsellPrice: 50, upsellSource: 'rule' }),
};

test('UPSELL_OFFERED: "hayır" declines and the delivery type is asked next (Gel Al / Paket Servis)', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
  await send('hayır teşekkürler');
  assert.equal(s.upsellEvents.length, 1);
  assert.ok(s.sent.some(hasButton('delivery_type_pickup')), bodies(s.sent));
  assert.equal(s.conv.phase, 'DELIVERY_TYPE_SELECTION');
});

test('UPSELL_OFFERED: English "no thanks" declines', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
  await send('no thanks');
  assert.ok(!said(s.sent, /butonlardan/), bodies(s.sent));
  assert.ok(!said(s.sent, /sepete eklendi/));
  assert.equal(s.upsellEvents.length, 1);
});

test('UPSELL_OFFERED: English "yes add it" accepts', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
  await send('yes add it');
  assert.ok(said(s.sent, /Kola sepete eklendi/), bodies(s.sent));
});

test('UPSELL_OFFERED: "YES CONFIRM" confirms the order, it does not add the offered item', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
  await send('YES CONFIRM');
  assert.ok(!said(s.sent, /sepete eklendi/), bodies(s.sent));
  assert.ok(s.sent.some(hasButton('delivery_type_pickup')), bodies(s.sent));
});

test('UPSELL_OFFERED: an answer that is neither yes nor no never locks the order — "pick up" goes on to Gel Al', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
  await send('pick up');
  assert.ok(!said(s.sent, /butonlardan/), bodies(s.sent));
  assert.ok(!said(s.sent, /sepete eklendi/));
  assert.equal(s.conv.flowSubState, null);
  assert.notEqual(s.conv.phase, 'ORDER_REVIEW');
});

test('DELIVERY_TYPE_SELECTION: menu, then Gel Al / Paket Servis again; no delivery type set', async () => {
  const s = setupFlow({ phase: 'DELIVERY_TYPE_SELECTION', order: draftOrder({ deliveryType: null }) });
  await send('menüyü görebilir miyim');
  expectMenuThenSameStep(s, hasButton('delivery_type_pickup'));
  assert.equal(s.order.deliveryType, null);
});

test('LOCATION_REQUEST: "menü" / "menüyü görebilir miyim" are never parked or accepted as the address', async () => {
  for (const text of ['menü', 'menüyü görebilir miyim']) {
    const s = setupFlow({ phase: 'LOCATION_REQUEST', conv: { customerLat: 41.08, customerLng: 31.12 } });
    await send(text);
    expectMenuThenSameStep(s, (m) => m.method === 'sendLocationRequest' && m.body === TEMPLATES.locationRequest);
    assert.equal(s.order.deliveryAddress, null, `${text} parked as the address`);
    assert.equal(s.order.notes, null, `${text}: no written-address flag`);
    assert.equal(s.conv.customerLat, 41.08, `${text}: the pin is kept`);
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
});

test('LOCATION_REQUEST with a parked address: menu, then that address + "Bu adresle devam" again', async () => {
  const s = setupFlow({ phase: 'LOCATION_REQUEST', order: draftOrder({ deliveryAddress: 'Kepez merkez' }) });
  await send('menü');
  expectMenuThenSameStep(s, hasButton('use_typed_address'));
  assert.ok(s.sent.some((m) => m.method === 'sendLocationRequest' && /Kepez merkez/.test(m.body)), bodies(s.sent));
  assert.equal(s.order.deliveryAddress, 'Kepez merkez');
});

test('LOCATION_REQUEST after an out-of-area pin: menu, then the three ways forward again', async () => {
  const OUT_OF_AREA = {
    isWithinServiceArea: false,
    nearestStore: { id: 's1', name: 'High Five', phone: '03745550000' },
    distance: 4.2,
    deliveryRule: null,
    alternativeStores: [],
    message: 'Maalesef bu bölgeye hizmet veremiyoruz.',
    reason: 'OUT_OF_RADIUS',
    maxRadiusKm: 3,
  } as unknown as GeoCheckResult;
  const s = setupFlow({
    phase: 'LOCATION_REQUEST',
    geoCheck: OUT_OF_AREA,
    messageFindFirst: (a: any) => (a?.where?.kind === 'LOCATION' ? { createdAt: new Date() } : null),
  });
  await send('menüyü görebilir miyim');
  expectMenuThenSameStep(s, hasButton('oos_pickup'));
});

test('LOCATION_REQUEST with an open "X eklensin mi?": menu, then that question again', async () => {
  const s = setupFlow({
    phase: 'LOCATION_REQUEST',
    candidates: [{ menuItemId: 'mi-marg', name: 'Margarita', score: 0.8 }],
    conv: {
      flowMetadata: JSON.stringify({
        pendingMidFlowAdd: { text: 'o margarita çok güzel görünüyor', phase: 'LOCATION_REQUEST', at: new Date().toISOString() },
      }),
    },
  });
  await send('menü');
  expectMenuThenSameStep(s, (m) => hasButton('mid_add_yes')(m) && /Margarita/.test(m.body));
});

test('ADDRESS_SELECTION: menu, then the saved-address list again; nothing selected', async () => {
  const s = setupFlow({ phase: 'ADDRESS_SELECTION' });
  stub(savedAddressService, 'getByCustomerPhone', async () => [
    { id: 'sa1', name: 'Ev', address: 'Gül sokak no 5', lat: 41.08, lng: 31.12, storeId: 's1' },
  ]);
  await send('menüyü görebilir miyim');
  expectMenuThenSameStep(s, (m) => m.method === 'sendListMessage' && m.body === TEMPLATES.savedAddressListHeader);
  assert.equal(s.order.deliveryAddress, null);
});

test('ADDRESS_COLLECTION waiting for the address: "menü" is not stored as the address', async () => {
  const s = setupFlow({ phase: 'ADDRESS_COLLECTION' });
  await send('menü');
  expectMenuThenSameStep(s, (m) => m.body === TEMPLATES.addressRequest);
  assert.equal(s.order.deliveryAddress, null);
});

test('ADDRESS_COLLECTION confirming: "menüyü görebilir miyim" is not appended to the address', async () => {
  const s = setupFlow({ phase: 'ADDRESS_COLLECTION', order: draftOrder({ deliveryAddress: 'Gül sokak no 5' }) });
  await send('menüyü görebilir miyim');
  expectMenuThenSameStep(s, hasButton('address_confirm'));
  assert.ok(said(s.sent, /Teslimat adresiniz:\n\n\*Gül sokak no 5\*/), bodies(s.sent));
  assert.equal(s.order.deliveryAddress, 'Gül sokak no 5');
});

test('ADDRESS_SAVE_PROMPT (every sub-state): no SavedAddress, no name, the same question again', async () => {
  const cases: Array<[string | null, string, (m: Sent) => boolean]> = [
    [null, 'tamam menüyü göster', hasButton('save_address_yes')],
    ['WAITING_SAVE_CONFIRM', 'tamam menüyü göster', hasButton('save_address_yes')],
    ['WAITING_ADDRESS_NAME', 'menü', hasButton('addr_name_ev')],
    ['WAITING_ADDRESS_NAME_CUSTOM', 'menüyü görebilir miyim', (m) => /adres için bir isim yazın/.test(m.body)],
  ];
  for (const [sub, text, isQuestion] of cases) {
    const s = setupFlow({
      phase: 'ADDRESS_SAVE_PROMPT',
      order: draftOrder({ deliveryAddress: 'Gül sokak no 5' }),
      conv: { flowSubState: sub, customerLat: 41.08, customerLng: 31.12, nearestStoreId: 's1' },
    });
    await send(text);
    expectMenuThenSameStep(s, isQuestion);
    assert.equal(s.savedAddresses.length, 0, `${sub}: address saved`);
    assert.ok(!said(s.sent, /olarak kaydedildi/), `${sub}: ${bodies(s.sent)}`);
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
});

test('PAYMENT_METHOD_SELECTION: menu, then the payment buttons; no order submitted, no card flow', async () => {
  const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION' });
  await send('menüyü göster');
  expectMenuThenSameStep(s, hasButton('pay_cash'));
  assert.equal(s.order.status, 'DRAFT');
});

test('PAYMENT_METHOD_SELECTION without menu media: the no-media note, then the payment buttons', async () => {
  const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION', media: [] });
  await send('menü');
  const iNote = s.sent.findIndex((m) => m.body === TEMPLATES.menuNotAvailable);
  const iBridge = s.sent.findIndex((m) => m.body === BRIDGE);
  assert.ok(iNote >= 0 && iBridge > iNote, bodies(s.sent));
  assert.ok(s.sent.some((m, i) => i > iBridge && hasButton('pay_cash')(m)), bodies(s.sent));
  assert.equal(s.conv.phase, 'PAYMENT_METHOD_SELECTION');
  assert.equal(s.cashPayments.length + s.cardPayments.length + s.statusChanges.length, 0);
});

test('PAYMENT_PENDING: menu, then the payment-link reminder again', async () => {
  const s = setupFlow({
    phase: 'PAYMENT_PENDING',
    pendingPayment: { checkoutFormUrl: 'https://pay.test/abc', createdAt: new Date().toISOString() },
  });
  await send('menüyü görebilir miyim');
  expectMenuThenSameStep(s, (m) => m.body.includes('https://pay.test/abc'));
});

test('ORDER_CONFIRMED + PAYMENT_CHANGE_PENDING: menu, then the link reminder; sub-state kept', async () => {
  const s = setupFlow({
    phase: 'ORDER_CONFIRMED',
    order: null,
    conv: { flowSubState: 'PAYMENT_CHANGE_PENDING', activeOrderId: 'o7' },
    pendingPayment: { checkoutFormUrl: 'https://pay.test/change', createdAt: new Date().toISOString() },
  });
  await send('menü');
  expectMenuThenSameStep(s, (m) => m.body.includes('https://pay.test/change'));
});

// ---------------------------------------------------------------- survey / consent: closed, nothing written

test('SURVEY_RATING / SURVEY_COMMENT / BROADCAST_OPT_IN_ASKED: menu, survey closed, nothing recorded', async () => {
  const cases: Array<[string, string, string | null]> = [
    ['SURVEY_RATING', 'menüyü görebilir miyim', JSON.stringify({ surveyOrderId: 'o9', surveyOrderNumber: 12 })],
    ['SURVEY_COMMENT', 'menüyü görebilir miyim', JSON.stringify({ surveyOrderId: 'o9', surveyId: 'sv1' })],
    ['BROADCAST_OPT_IN_ASKED', 'tamam menüyü göster', null],
  ];
  for (const [sub, text, meta] of cases) {
    const s = setupFlow({ phase: 'ORDER_CONFIRMED', order: null, conv: { flowSubState: sub, flowMetadata: meta } });
    await send(text);
    expectMenuWithFooter(s);
    assert.equal(s.surveys.length, 0, `${sub}: rating written`);
    assert.equal(s.comments.length, 0, `${sub}: comment written`);
    assert.equal(s.optIns.length, 0, `${sub}: campaign consent written`);
    assert.ok(!said(s.sent, /1-5 arası|butonlardan birini/), `${sub}: ${bodies(s.sent)}`);
    assert.equal(s.conv.flowSubState, null, `${sub}: sub-state cleared`);
    assert.equal(s.conv.flowMetadata, null, `${sub}: metadata cleared`);
    assert.equal(s.conv.phase, 'IDLE', `${sub}: phase`);
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
});

test('SURVEY_RATING left over in another phase is closed too; that step is then asked again', async () => {
  const s = setupFlow({
    phase: 'PAYMENT_METHOD_SELECTION',
    conv: { flowSubState: 'SURVEY_RATING', flowMetadata: JSON.stringify({ surveyOrderId: 'o9', surveyOrderNumber: 12 }) },
  });
  await send('menü');
  assert.equal(s.surveys.length, 0);
  assert.equal(s.conv.flowSubState, null);
  assert.equal(s.conv.phase, 'PAYMENT_METHOD_SELECTION');
  const iBridge = s.sent.findIndex((m) => m.body === BRIDGE);
  assert.ok(iBridge >= 0 && s.sent.some((m, i) => i > iBridge && hasButton('pay_cash')(m)), bodies(s.sent));
});

// ---------------------------------------------------------------- KVKK / buttons

test('KVKK first contact: the notice first, then the menu; consent stays open', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null, conv: { kvkkConsentAt: null } });
  await send('menüyü görebilir miyim');
  assert.match(s.sent[0]?.body ?? '', /kişisel verileriniz işlenmektedir/);
  expectMenuWithFooter(s);
  assert.ok(s.sent.findIndex((m) => m.method === 'sendImage') > 0);
  assert.equal(s.conv.kvkkConsentAt, null, 'consent not recorded by the menu request');
  assert.ok(!writes('conversation', 'update').some((c) => 'kvkkConsentAt' in (c.args?.data ?? {})));
});

test('KVKK first contact: a bare greeting gets only the notice', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null, conv: { kvkkConsentAt: null } });
  const nlu: any[] = [];
  stub(nluOrchestratorService, 'processMessage', async (...a: any[]) => (nlu.push(a), { success: true, itemsExtracted: false }));
  await send('merhaba iyi akşamlar');
  assert.equal(s.sent.length, 1, bodies(s.sent));
  assert.match(s.sent[0].body, /kişisel verileriniz işlenmektedir/);
  assert.equal(nlu.length, 0);
});

test('KVKK first contact: an order in the first message is not swallowed — notice, then the order is read', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null, conv: { kvkkConsentAt: null } });
  const nlu: any[] = [];
  stub(nluOrchestratorService, 'processMessage', async (...a: any[]) => (nlu.push(a), { success: true, itemsExtracted: false, clarificationQuestion: 'Hangi pizza?', weakClarification: false }));
  await send('2li gurme pizza menü istiyorum');
  assert.match(s.sent[0]?.body ?? '', /kişisel verileriniz işlenmektedir/);
  assert.equal(nlu.length, 1, 'the first message reached the NLU');
  assert.equal(nlu[0][3], '2li gurme pizza menü istiyorum');
  assert.ok(s.sent.length >= 2, bodies(s.sent));
});

test('a list reply titled "Menü" is NOT intercepted: it selects the option', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING', conv: { flowSubState: 'OPTION_SELECTION' } });
  const updates: any[] = [];
  fake.__handlers.orderItem = {
    findFirst: async () => ({ id: 'oi1', menuItemId: 'mi-2li', optionsJson: [], unitPrice: 1060 }),
    update: async (a: any) => {
      updates.push(a);
      return { id: 'oi1' };
    },
    findMany: async () => [{ unitPrice: 1060, qty: 1 }],
  };
  fake.__handlers.menuItem = {
    findUnique: async () => ({
      id: 'mi-2li',
      name: "2'li Pizza Menü",
      optionGroups: [
        {
          group: {
            name: 'Boy',
            required: true,
            minSelect: 1,
            maxSelect: 1,
            options: [
              { name: 'Menü', priceDelta: 0 },
              { name: 'Tek', priceDelta: 0 },
            ],
          },
        },
        {
          group: {
            name: '1. Pizza',
            required: true,
            minSelect: 1,
            maxSelect: 1,
            options: [{ name: 'Margarita', priceDelta: 0 }],
          },
        },
      ],
    }),
  };
  await send('Menü', { type: 'interactive', interactive: { type: 'list_reply', listReply: { id: 'opt_Menü', title: 'Menü' } } } as any);
  assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
  assert.ok(!said(s.sent, /^Menümüze göz atın/));
  assert.equal(updates[0]?.data?.optionsJson?.[0]?.optionName, 'Menü', 'the option was selected');
  assert.ok(s.sent.some((m) => m.method === 'sendListMessage' && /1\. Pizza/.test(m.body)), bodies(s.sent));
});

test('a button reply titled "Menü" at a step is handled by that step, not by the menu', async () => {
  const s = setupFlow({ phase: 'DELIVERY_TYPE_SELECTION', order: draftOrder({ deliveryType: null }) });
  await send('Menü', { type: 'interactive', interactive: { type: 'button_reply', buttonReply: { id: 'delivery_type_pickup', title: 'Menü' } } } as any);
  assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
  assert.equal(s.order.deliveryType, 'PICKUP');
});

// ---------------------------------------------------------------- panel test console (contract §4)

test('test console: a chatbot-* recipient never reaches the Meta HTTP API', async () => {
  const origFetch = globalThis.fetch;
  const fetchCalls: unknown[] = [];
  globalThis.fetch = (async (...args: unknown[]) => {
    fetchCalls.push(args);
    throw new Error('network must not be used');
  }) as typeof fetch;
  try {
    const cfg = { phoneNumberId: 'pn1', accessToken: 'tok' };
    const results = [
      await whatsappProviderService.sendTextWithConfig('chatbot-u1', 'Menumuze goz atin:', cfg),
      await whatsappProviderService.sendImageWithConfig('chatbot-u1', 'https://cdn.test/menu-1.jpg', cfg),
      await whatsappProviderService.sendInteractiveButtonsWithConfig('chatbot-u1', 'Odeme?', [{ id: 'pay_cash', title: 'Nakit' }], cfg),
      await whatsappProviderService.sendText('chatbot-u1', 'x'),
    ];
    for (const r of results) assert.match(r.messageId, /^chatbot_\d+$/);
    assert.equal(fetchCalls.length, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('test console: menu images come back as media, not as "Menu" lines in the reply', async () => {
  stub(inboxService, 'getOrCreateConversation', async () => ({ id: 'c1' }));
  stub(inboxService, 'createMessage', async () => ({ id: 'in1', createdAt: new Date().toISOString() }));
  const flow = stub(conversationFlowService, 'handleIncomingMessage', async () => undefined);
  fake.__handlers.message = {
    findMany: async () => [
      { kind: 'TEXT', text: TEMPLATES.menuMediaIntro, payloadJson: { isSystemMessage: true } },
      { kind: 'IMAGE', text: 'Menu', payloadJson: { isSystemMessage: true, imageUrl: 'https://cdn.test/menu-1.jpg' } },
      { kind: 'IMAGE', text: 'Pizzalar', payloadJson: { isSystemMessage: true, imageUrl: 'https://cdn.test/menu-2.jpg' } },
      { kind: 'TEXT', text: TEMPLATES.menuMediaFooter, payloadJson: { isSystemMessage: true } },
    ],
  };
  const r = await chatbotService.processMessage('t1', 'u1', 'Menüyü göster');
  assert.equal(flow.length, 1);
  assert.deepEqual(r.media, [
    { type: 'IMAGE', url: 'https://cdn.test/menu-1.jpg' },
    { type: 'IMAGE', url: 'https://cdn.test/menu-2.jpg', caption: 'Pizzalar' },
  ]);
  assert.equal(r.reply, `${TEMPLATES.menuMediaIntro}\n\n${TEMPLATES.menuMediaFooter}`);
});

// ---------------------------------------------------------------- review 27.09 (regressions found on the branch)

/** OPTION_SELECTION for a burger whose first group is Servis [Tek, Menü]; returns the orderItem updates. */
function burgerOptionStep() {
  const updates: any[] = [];
  fake.__handlers.orderItem = {
    findFirst: async () => ({ id: 'oi1', menuItemId: 'mi-burger', optionsJson: [], unitPrice: 300 }),
    update: async (a: any) => {
      updates.push(a);
      return { id: 'oi1' };
    },
    findMany: async () => [{ unitPrice: 300, qty: 1 }],
  };
  fake.__handlers.menuItem = {
    findUnique: async () => ({
      id: 'mi-burger',
      name: 'Hamburger',
      optionGroups: [
        {
          group: {
            name: 'Servis',
            required: true,
            minSelect: 1,
            maxSelect: 1,
            options: [
              { name: 'Tek', priceDelta: 0 },
              { name: 'Menü', priceDelta: 80 },
            ],
          },
        },
        {
          group: {
            name: 'İçecek',
            required: true,
            minSelect: 1,
            maxSelect: 1,
            options: [{ name: 'Kola', priceDelta: 0 }],
          },
        },
      ],
    }),
  };
  return updates;
}

test('OPTION_SELECTION: a TYPED "Menü" that names an open option selects it (not a menu dump)', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING', conv: { flowSubState: 'OPTION_SELECTION' } });
  const updates = burgerOptionStep();
  await send('Menü');
  assert.equal(updates[0]?.data?.optionsJson?.[0]?.groupName, 'Servis', `option not selected: ${bodies(s.sent)}`);
  assert.equal(updates[0]?.data?.optionsJson?.[0]?.priceDelta, 80);
  assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
  assert.ok(s.sent.some((m) => m.method === 'sendListMessage' && /İçecek/.test(m.body)), bodies(s.sent));
});

test('OPTION_SELECTION: "menüyü göster" is still a menu request there (no option is called that)', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING', conv: { flowSubState: 'OPTION_SELECTION' } });
  const updates = burgerOptionStep();
  await send('menüyü göster');
  expectMenuThenSameStep(s, (m) => m.method === 'sendListMessage' && /Servis/.test(m.body));
  assert.equal(updates.length, 0);
});

const MENU_CHOICE = 'Tavuk Doner olarak hangisini istersiniz: Durum mu, Menu mu?';

test('clarification offering "... Menü": a bare "menü" is the answer — it reaches the NLU (SEAMLESS_ADDITION)', async () => {
  const s = setupFlow({
    phase: 'ORDER_COLLECTING',
    conv: { flowSubState: 'SEAMLESS_ADDITION', flowMetadata: JSON.stringify({ parentOrderId: 'o0' }) },
    messageFindMany: () => [{ kind: 'TEXT', text: MENU_CHOICE, payloadJson: { isSystemMessage: true } }],
  });
  stub(orderService, 'getOrder', async () => null);
  await send('menü');
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
  assert.equal(s.nluCalls[0][3], 'menü');
  assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
});

test('clarification offering "... Menü": a bare "menü" reaches the NLU in ORDER_COLLECTING too', async () => {
  const s = setupFlow({
    phase: 'ORDER_COLLECTING',
    messageFindMany: () => [{ kind: 'TEXT', text: MENU_CHOICE, payloadJson: { isSystemMessage: true } }],
  });
  await send('menü');
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
  assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
});

test('clarification offering "... Menü": an explicit "menüyü göster" still gets the menu, then the question again', async () => {
  const s = setupFlow({
    phase: 'ORDER_COLLECTING',
    conv: { flowSubState: 'SEAMLESS_ADDITION', flowMetadata: JSON.stringify({ parentOrderId: 'o0' }) },
    messageFindMany: () => [{ kind: 'TEXT', text: MENU_CHOICE, payloadJson: { isSystemMessage: true } }],
  });
  await send('menüyü göster');
  expectMenuThenSameStep(s, (m) => m.body === MENU_CHOICE);
});

test('a cart summary naming "2\'li Pizza Menü" is no clarification: a bare "menü" gets the menu', async () => {
  const s = setupFlow({
    phase: 'ORDER_COLLECTING',
    messageFindMany: () => [
      {
        kind: 'TEXT',
        text: "Siparişiniz:\n\n  1x 2'li Pizza Menü\n\nOnayliyor musunuz?",
        payloadJson: { isSystemMessage: true, interactive: { buttons: [{ id: 'confirm_order', title: 'Onayla' }] } },
      },
    ],
  });
  await send('menü');
  expectMenuWithFooter(s);
  assert.equal(s.conv.phase, 'ORDER_COLLECTING');
});

test('voice note transcribed as "menü" gets the menu in ORDER_COLLECTING / ORDER_REVIEW / LOCATION_REQUEST', async () => {
  const cases: Array<[string, (m: Sent) => boolean]> = [
    ['ORDER_COLLECTING', () => true],
    ['ORDER_REVIEW', hasButton('confirm_order')],
    ['LOCATION_REQUEST', (m) => m.method === 'sendLocationRequest'],
  ];
  for (const [phase, isQuestion] of cases) {
    const s = setupFlow({ phase });
    await sendVoice('menü');
    assert.ok(s.sent.some((m) => m.method === 'sendImage'), `${phase}: menu not sent: ${bodies(s.sent)}`);
    assert.equal(s.nluCalls.length, 0, `${phase}: reached the NLU`);
    assert.equal(s.conv.phase, phase);
    if (phase !== 'ORDER_COLLECTING') expectMenuThenSameStep(s, isQuestion);
    else assert.equal(s.order.items.length, 1);
    assert.equal(s.order.deliveryAddress, null, `${phase}: "menü" stored as the address`);
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
});

test('ORDER_COLLECTING: "tavuk menü olsun" / "2\'li menü olsun" are orders — NLU, never the confirm shortcut', async () => {
  for (const text of ['tavuk menü olsun', "2'li menü olsun", 'çocuk menüsü olsun']) {
    const s = setupFlow({ phase: 'ORDER_COLLECTING' });
    await send(text);
    assert.equal(s.nluCalls.length, 1, `${text}: ${bodies(s.sent)}`);
    assert.equal(s.order.items.length, 2, `${text}: item dropped`);
    assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
});

test('ORDER_COLLECTING: "kola olsun" names a product (menu match) — NLU; a lone "tamam" still shows the cart', async () => {
  let s = setupFlow({ phase: 'ORDER_COLLECTING', candidates: [{ menuItemId: 'mi-kola', name: 'Kola', score: 0.9 }] });
  await send('kola olsun');
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
  restores.splice(0).reverse().forEach((r) => r());
  fake.__reset();

  s = setupFlow({ phase: 'ORDER_COLLECTING' });
  await send('tamam');
  assert.equal(s.nluCalls.length, 0);
  assert.ok(s.sent.some(hasButton('confirm_order')), bodies(s.sent));
  assert.equal(s.conv.phase, 'ORDER_REVIEW');
});

test('ORDER_COLLECTING: "Tamam,menüyü görebilir miyim" is a menu request, not "tamam" (no jump to review)', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING' });
  await send('Tamam,menüyü görebilir miyim');
  expectMenuWithFooter(s);
  assert.equal(s.conv.phase, 'ORDER_COLLECTING');
  assert.ok(!s.sent.some(hasButton('confirm_order')), bodies(s.sent));
});

test('outside working hours: a menu request in a free state gets the hours text, as before (closed unchanged)', async () => {
  for (const phase of ['IDLE', 'ORDER_CONFIRMED', 'AGENT_HANDOFF']) {
    const s = setupFlow({ phase, order: null });
    closedToday();
    await send('menü');
    assert.ok(said(s.sent, /Bugün kapalı günümüz/), `${phase}: ${bodies(s.sent)}`);
    assert.ok(!s.sent.some((m) => m.method === 'sendImage'), `${phase}: menu sent while closed`);
    assert.ok(!s.sent.some((m) => m.body === FOOTER), `${phase}: order-inviting footer sent while closed`);
    assert.equal(s.conv.phase, 'IDLE');
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
});

test('outside working hours: KVKK first contact + "menü" → the notice, then the hours text, no menu', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null, conv: { kvkkConsentAt: null } });
  closedToday();
  await send('menüyü görebilir miyim');
  assert.match(s.sent[0]?.body ?? '', /kişisel verileriniz işlenmektedir/);
  assert.ok(said(s.sent, /Bugün kapalı günümüz/), bodies(s.sent));
  assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
});

test('SEAMLESS_ADDITION: an order-status notice sent after the clarification is skipped — the question comes back', async () => {
  const clarification = 'Kola kutu mu sise mi olsun?';
  const s = setupFlow({
    phase: 'ORDER_COLLECTING',
    conv: { flowSubState: 'SEAMLESS_ADDITION', flowMetadata: JSON.stringify({ parentOrderId: 'o0' }) },
    messageFindMany: () => [
      { kind: 'SYSTEM', text: 'Siparisiniz #12 onaylandi! Hazirlaniyor...', payloadJson: null },
      { kind: 'TEXT', text: TEMPLATES.restaurantApproved(12), payloadJson: { isSystemMessage: true } },
      { kind: 'TEXT', text: TEMPLATES.orderPreparing(12), payloadJson: { isSystemMessage: true } },
      { kind: 'TEXT', text: clarification, payloadJson: { isSystemMessage: true } },
    ],
  });
  await send('menü');
  expectMenuThenSameStep(s, (m) => m.body === clarification);
  assert.ok(!said(s.sent, /onayland[ıi]|haz[ıi]rlan[ıi]yor/i), `a status notice was re-sent: ${bodies(s.sent)}`);
});

test('ORDER_REVIEW with no draft left: menu + footer, phase IDLE — never a dangling bridge', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', order: null, conv: { activeOrderId: 'gone' } });
  await send('menü');
  expectMenuWithFooter(s);
  assert.equal(s.conv.phase, 'IDLE');
  assert.equal(s.conv.activeOrderId, null);
});

test('PAYMENT_PENDING with an expired link: the menu, then the payment choice — the old link is never re-sent', async () => {
  const s = setupFlow({
    phase: 'PAYMENT_PENDING',
    pendingPayment: {
      checkoutFormUrl: 'https://pay.test/old',
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    },
  });
  await send('menü');
  assert.ok(s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
  assert.ok(!said(s.sent, /pay\.test\/old/), `expired link re-sent: ${bodies(s.sent)}`);
  const iBridge = s.sent.findIndex((m) => m.body === BRIDGE);
  assert.ok(iBridge >= 0 && s.sent.some((m, i) => i > iBridge && m.body === TEMPLATES.paymentLinkExpired), bodies(s.sent));
  assert.ok(s.sent.some((m, i) => i > iBridge && hasButton('pay_cash')(m)), bodies(s.sent));
  assert.equal(s.conv.phase, 'PAYMENT_METHOD_SELECTION');
  assert.equal(s.cashPayments.length + s.cardPayments.length + s.statusChanges.length, 0);
});

test('survey / consent: a comment that mentions the menu is still a comment; a greeting + request still closes consent', async () => {
  let s = setupFlow({
    phase: 'ORDER_CONFIRMED',
    order: null,
    conv: { flowSubState: 'SURVEY_COMMENT', flowMetadata: JSON.stringify({ surveyOrderId: 'o9', surveyId: 'sv1' }) },
  });
  await send('menü iyi');
  assert.equal(s.comments.length, 1, bodies(s.sent));
  assert.ok(!s.sent.some((m) => m.method === 'sendImage'), bodies(s.sent));
  restores.splice(0).reverse().forEach((r) => r());
  fake.__reset();

  for (const text of ['İyi akşamlar,menüyü atar mısınız', 'İyi günler kolay gelsin menüyü atar mısınız']) {
    s = setupFlow({ phase: 'ORDER_CONFIRMED', order: null, conv: { flowSubState: 'BROADCAST_OPT_IN_ASKED' } });
    await send(text);
    expectMenuWithFooter(s);
    assert.equal(s.optIns.length, 0, `${text}: campaign consent recorded`);
    assert.equal(s.conv.flowSubState, null);
    restores.splice(0).reverse().forEach((r) => r());
    fake.__reset();
  }
});

// ---------------------------------------------------------------- a "no" stays a no (shared rule set B1–B6, L1–L3, 27.09)
// The same rules as SuperPersonel (its b2e0783 + this set). matchesKeyword folds
// Turkish letters and matches at a word start, so CONFIRM 'dogru' / 'super' /
// 'guzel' matched inside refusals, compliments and names, and CANCEL 'sil'
// matched "Şile": a no became a yes (address, save, CAMPAIGN CONSENT) and a
// typed address cancelled the order.

function resetAll() {
  restores.splice(0).reverse().forEach((r) => r());
  fake.__reset();
}
const cancelledNow = (s: Flow) =>
  s.sent.some((m) => m.body === TEMPLATES.orderCancelled) || writes('order', 'updateMany').length > 0;
const EDIT_PROMPT = /siparişinizde neyi değiştirelim/;

test('B1 ADDRESS_COLLECTION confirm: "hayır doğru değil" / "doğru değil" / "yanlış adres" re-open the address; no save question', async () => {
  for (const text of ['hayır doğru değil', 'doğru değil', 'yanlış adres', 'hayir dogru degil', 'dogru degil']) {
    const s = setupFlow({ phase: 'ADDRESS_COLLECTION', order: draftOrder({ deliveryAddress: 'Ataturk Mah. 5' }) });
    await send(text);
    assert.ok(!s.sent.some(hasButton('save_address_yes')), `${text}: address confirmed: ${bodies(s.sent)}`);
    assert.equal(s.order.deliveryAddress, null, `${text}: address kept`);
    assert.ok(s.sent.some((m) => m.body === TEMPLATES.addressRetry), `${text}: ${bodies(s.sent)}`);
    assert.equal(s.conv.flowSubState, null, text);
    resetAll();
  }
});

test('B1 ADDRESS_COLLECTION confirm: a short yes still confirms ("tamam doğru", "Evet.", "adres doğru", "Tamamdır", "iyi")', async () => {
  for (const text of ['tamam doğru', 'Evet.', 'adres doğru', 'Tamamdır', 'iyi', 'evet', 'sorun yok']) {
    const s = setupFlow({ phase: 'ADDRESS_COLLECTION', order: draftOrder({ deliveryAddress: 'Ataturk Mah. 5' }) });
    await send(text);
    assert.ok(s.sent.some(hasButton('save_address_yes')), `${text}: not confirmed: ${bodies(s.sent)}`);
    assert.equal(s.conv.flowSubState, 'WAITING_SAVE_CONFIRM', text);
    assert.equal(s.order.deliveryAddress, 'Ataturk Mah. 5', text);
    resetAll();
  }
});

test('B1 ADDRESS_COLLECTION confirm: a new address starting Güzel- / Doğru- / Süper- never confirms the OLD one', async () => {
  for (const text of ['Güzelyalı mah 12. sok no 5', 'Güzelbahçe Atatürk caddesi', 'Doğrular sok no 4', 'Süperkent sitesi A blok']) {
    const s = setupFlow({ phase: 'ADDRESS_COLLECTION', order: draftOrder({ deliveryAddress: 'Eski adres 1' }) });
    await send(text);
    assert.ok(!s.sent.some(hasButton('save_address_yes')), `${text}: old address confirmed: ${bodies(s.sent)}`);
    assert.ok(s.sent.some(hasButton('address_confirm')), `${text}: ${bodies(s.sent)}`);
    assert.equal(s.conv.phase, 'ADDRESS_COLLECTION', text);
    assert.equal(s.conv.flowSubState, null, text);
    resetAll();
  }
});

test('B5 + L1: a typed address in Şile / Silivri / "Vazgeçmez Sok." never cancels the order at the address steps', async () => {
  const cases: Array<[string, string]> = [
    ['ADDRESS_COLLECTION', 'Şile Kumbaba Mah. Deniz Sk. No 5'],
    ['ADDRESS_COLLECTION', 'Silivri merkez Deniz Sk. No 5'],
    ['ADDRESS_COLLECTION', 'Vazgeçmez Sok. No 3'],
    ['LOCATION_REQUEST', 'Şile merkez Hacı Kadın cad no 5'],
    ['LOCATION_REQUEST', 'Vazgeçmez Sok. No 3'],
    ['LOCATION_REQUEST', "sipariş Şile'ye"],
    ['ADDRESS_SELECTION', 'Şile'],
    ['ADDRESS_SELECTION', 'Vazgeçmez Sok. No 3'],
  ];
  for (const [phase, text] of cases) {
    const s = setupFlow({ phase });
    await send(text);
    assert.ok(!cancelledNow(s), `${phase} "${text}": order cancelled: ${bodies(s.sent)}`);
    assert.notEqual(s.conv.phase, 'IDLE', `${phase} "${text}"`);
    if (phase === 'ADDRESS_COLLECTION') assert.equal(s.order.deliveryAddress, text, 'stored as the address');
    resetAll();
  }
  // the delete verb and a whole cancel phrase still cancel
  for (const [phase, text] of [
    ['LOCATION_REQUEST', 'siparişi silin'],
    ['ADDRESS_COLLECTION', 'vazgeçtim'],
    ['ADDRESS_SELECTION', 'iptal'],
  ]) {
    const s = setupFlow({ phase });
    await send(text);
    assert.ok(s.sent.some((m) => m.body === TEMPLATES.orderCancelled), `${phase} "${text}": ${bodies(s.sent)}`);
    assert.equal(s.conv.phase, 'IDLE', `${phase} "${text}"`);
    resetAll();
  }
});

test('B5: "sil" is only the delete verb at every other cancel check (option list, addition, payment change, confirmed order)', async () => {
  const matchesCancel = (t: string): boolean => (conversationFlowService as any).matchesCancelKeyword(t);
  const fullCancel = (t: string): boolean => (conversationFlowService as any).isFullCancelIntent(t);
  for (const t of ['iptal', 'siparişi iptal et', 'vazgeçtim', 'istemiyorum', 'temizle', 'sil', 'kolayı sil', 'hepsini silin', 'silebilir misin', 'siler misin']) {
    assert.equal(matchesCancel(t), true, `cancel expected: ${t}`);
  }
  for (const t of ['Şile Kumbaba Mah. Deniz Sk. No 5', 'Şile', 'Silivri merkez', 'Silifke', 'şilte', 'Şili', 'Silahtar Sok. No 4', 'yeşil biber']) {
    assert.equal(matchesCancel(t), false, `not a cancel: ${t}`);
  }
  for (const t of ['siparis sil', 'siparisi silin', 'siparisimi siler misiniz', 'siparisi iptal et', 'siparis vazgectim']) {
    assert.equal(fullCancel(t), true, `full cancel expected: ${t}`);
  }
  for (const t of ["siparis sile'ye", 'siparisi silivriye', 'siparis silte']) {
    assert.equal(fullCancel(t), false, `not a full cancel: ${t}`);
  }

  // SEAMLESS_ADDITION: "Şile" is not "Ekleme iptal edildi"; "sil" still is
  let s = setupFlow({
    phase: 'ORDER_COLLECTING',
    conv: { flowSubState: 'SEAMLESS_ADDITION', flowMetadata: JSON.stringify({ parentOrderId: 'o0' }) },
  });
  stub(orderService, 'getOrder', async () => null);
  await send('Şile');
  assert.ok(!said(s.sent, /Ekleme iptal edildi/), bodies(s.sent));
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
  resetAll();
  s = setupFlow({
    phase: 'ORDER_COLLECTING',
    conv: { flowSubState: 'SEAMLESS_ADDITION', flowMetadata: JSON.stringify({ parentOrderId: 'o0' }) },
  });
  await send('sil');
  assert.ok(said(s.sent, /Ekleme iptal edildi/), bodies(s.sent));
  resetAll();

  // PAYMENT_CHANGE_PENDING: "şilte" keeps the pending card payment; "iptal" reverts it
  for (const [text, cancels] of [['şilte', false], ['iptal', true]] as Array<[string, boolean]>) {
    s = setupFlow({
      phase: 'ORDER_CONFIRMED',
      order: null,
      conv: { flowSubState: 'PAYMENT_CHANGE_PENDING', activeOrderId: 'o7' },
      pendingPayment: { checkoutFormUrl: 'https://pay.test/change', createdAt: new Date().toISOString() },
    });
    await send(text);
    assert.equal(said(s.sent, /Online ödeme iptal edildi/), cancels, `${text}: ${bodies(s.sent)}`);
    assert.equal(s.conv.flowSubState, cancels ? null : 'PAYMENT_CHANGE_PENDING', text);
    resetAll();
  }

  // OPTION_SELECTION: "Şili" is not a cancel of the order
  s = setupFlow({ phase: 'ORDER_COLLECTING', conv: { flowSubState: 'OPTION_SELECTION' } });
  burgerOptionStep();
  await send('Şili');
  assert.ok(!cancelledNow(s), bodies(s.sent));
  assert.equal(s.conv.phase, 'ORDER_COLLECTING');
  resetAll();

  // ORDER_CONFIRMED (still cancellable): "sipariş Şile'ye" keeps the order; "sipariş silinsin" cancels it
  for (const [text, cancels] of [["sipariş Şile'ye", false], ['sipariş silinsin', true]] as Array<[string, boolean]>) {
    s = setupFlow({ phase: 'ORDER_CONFIRMED', order: draftOrder({ status: 'PENDING_CONFIRMATION' }) });
    await send(text);
    assert.equal(s.order.status, cancels ? 'CANCELLED' : 'PENDING_CONFIRMATION', `${text}: ${bodies(s.sent)}`);
    assert.equal(said(s.sent, /Siparişiniz iptal edildi/), cancels, `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
});

test('B2 BROADCAST_OPT_IN_ASKED: a compliment, a greeting or a refusal is never campaign consent', async () => {
  for (const text of ['Yemekler çok güzeldi, teşekkürler', 'Süper, teşekkürler', 'Doğru, sağolun', 'hiç güzel değil', 'tamam', 'iyi günler']) {
    const s = setupFlow({ phase: 'ORDER_CONFIRMED', order: null, conv: { flowSubState: 'BROADCAST_OPT_IN_ASKED' } });
    await send(text);
    assert.equal(s.optIns.length, 0, `${text}: ${JSON.stringify(s.optIns)}`);
    assert.ok(said(s.sent, /butonlardan birini seçin/), `${text}: ${bodies(s.sent)}`);
    assert.equal(s.conv.flowSubState, 'BROADCAST_OPT_IN_ASKED', text);
    resetAll();
  }
  // a no wins over a yes word
  const s = setupFlow({ phase: 'ORDER_CONFIRMED', order: null, conv: { flowSubState: 'BROADCAST_OPT_IN_ASKED' } });
  await send('süper ama istemiyorum');
  assert.deepEqual(s.optIns.map((c) => c[2]), [false]);
  assert.ok(s.sent.some((m) => m.body === TEMPLATES.broadcastOptOutConfirmed), bodies(s.sent));
});

test('B2 BROADCAST_OPT_IN_ASKED: the buttons (alone) and a plain typed yes still record the answer', async () => {
  const button = (id: string, title: string) =>
    ({ interactive: { type: 'button_reply', buttonReply: { id, title } } }) as unknown as Partial<WhatsAppWebhookPayload>;
  const cases: Array<[string, Partial<WhatsAppWebhookPayload>, boolean]> = [
    ['Evet, istiyorum', button('broadcast_yes', 'Evet, istiyorum'), true],
    ['Hayir', button('broadcast_no', 'Hayir'), false],
    // the button id decides, not its title
    ['İstemiyorum', button('broadcast_yes', 'İstemiyorum'), true],
    ['evet', {}, true],
    ['Evet, istiyorum', {}, true],
    ['kabul ediyorum', {}, true],
    ['kampanya istemiyorum', {}, false],
  ];
  for (const [text, payload, value] of cases) {
    const s = setupFlow({ phase: 'ORDER_CONFIRMED', order: null, conv: { flowSubState: 'BROADCAST_OPT_IN_ASKED' } });
    await send(text, payload);
    assert.deepEqual(s.optIns.map((c) => c[2]), [value], `${text}: ${bodies(s.sent)}`);
    assert.equal(s.conv.flowSubState, null, text);
    resetAll();
  }
});

test('B3 ADDRESS_SAVE_PROMPT: "hayır doğru adres kaydetme" is a no (not saved, payment next); "evet" still asks for a name', async () => {
  for (const text of ['hayır doğru adres kaydetme', 'doğru ama istemiyorum']) {
    const s = setupFlow({
      phase: 'ADDRESS_SAVE_PROMPT',
      order: draftOrder({ deliveryAddress: 'Ataturk Mah. 5' }),
      conv: { flowSubState: 'WAITING_SAVE_CONFIRM', customerLat: 41.08, customerLng: 31.12, nearestStoreId: 's1' },
    });
    await send(text);
    assert.notEqual(s.conv.flowSubState, 'WAITING_ADDRESS_NAME', `${text}: ${bodies(s.sent)}`);
    assert.ok(s.sent.some((m) => m.body === TEMPLATES.addressNotSaved), `${text}: ${bodies(s.sent)}`);
    assert.equal(s.savedAddresses.length, 0, text);
    resetAll();
  }

  const s = setupFlow({
    phase: 'ADDRESS_SAVE_PROMPT',
    order: draftOrder({ deliveryAddress: 'Ataturk Mah. 5' }),
    conv: { flowSubState: 'WAITING_SAVE_CONFIRM', customerLat: 41.08, customerLng: 31.12, nearestStoreId: 's1' },
  });
  await send('evet');
  assert.equal(s.conv.flowSubState, 'WAITING_ADDRESS_NAME', bodies(s.sent));
  assert.ok(s.sent.some(hasButton('addr_name_ev')), bodies(s.sent));
});

test('B4 SEAMLESS_ADDITION: an answer naming "Süper Karışık" or saying "doğru değil" reaches the NLU, not "ekleme kaydedildi"', async () => {
  const cases: Array<[string, FlowSetup['candidates']]> = [
    ['Süper Karışık', [{ menuItemId: 'mi-sk', name: 'Süper Karışık Pizza', score: 0.8 }]],
    ['doğru değil', []],
    ['tamam değil', []],
  ];
  for (const [text, candidates] of cases) {
    const s = setupFlow({
      phase: 'ORDER_COLLECTING',
      candidates,
      conv: { flowSubState: 'SEAMLESS_ADDITION', flowMetadata: JSON.stringify({ parentOrderId: 'o0' }) },
    });
    stub(orderService, 'getOrder', async () => null);
    await send(text);
    assert.ok(!said(s.sent, /ekleme kaydedildi/), `${text}: ${bodies(s.sent)}`);
    assert.equal(s.nluCalls.length, 1, `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
  // a plain acknowledgement is still acknowledged without the NLU
  const s = setupFlow({
    phase: 'ORDER_COLLECTING',
    conv: { flowSubState: 'SEAMLESS_ADDITION', flowMetadata: JSON.stringify({ parentOrderId: 'o0' }) },
  });
  await send('tamamdır');
  assert.ok(said(s.sent, /ekleme kaydedildi/), bodies(s.sent));
  assert.equal(s.nluCalls.length, 0);
  assert.equal(s.conv.flowSubState, null);
});

test('B6 ORDER_REVIEW: a reply starting "Hayır" / "değiş*" naming no product is the edit prompt; one naming a product reaches the NLU', async () => {
  for (const text of ['Hayır, bir şey daha ekleyeceğim', 'hayır', 'değiştir', 'Değiştirmek istiyorum bir şeyi']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW' });
    await send(text);
    assert.ok(said(s.sent, EDIT_PROMPT), `${text}: ${bodies(s.sent)}`);
    assert.equal(s.nluCalls.length, 0, text);
    assert.equal(s.conv.phase, 'ORDER_COLLECTING', text);
    resetAll();
  }
  for (const text of ['hayır bir kola da ekle', 'kolayı fanta ile değiştir']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW', candidates: [{ menuItemId: 'mi-kola', name: 'Kola', score: 0.9 }] });
    await send(text);
    assert.equal(s.nluCalls.length, 1, `${text}: ${bodies(s.sent)}`);
    assert.ok(!said(s.sent, EDIT_PROMPT), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
});

test('L3 ORDER_REVIEW: "kola ekle" adds kola through the NLU — "ekle" is not an edit word', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', candidates: [{ menuItemId: 'mi-kola', name: 'Kola', score: 0.9 }] });
  await send('kola ekle');
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
  assert.ok(!said(s.sent, EDIT_PROMPT), bodies(s.sent));
});

test('L2 ORDER_COLLECTING: "doğru değil" / "tamam değil" are not the confirm shortcut; "tamam" still is', async () => {
  for (const text of ['doğru değil', 'tamam değil', 'hayır tamam değil']) {
    const s = setupFlow({ phase: 'ORDER_COLLECTING' });
    await send(text);
    assert.equal(s.nluCalls.length, 1, `${text}: confirm shortcut taken: ${bodies(s.sent)}`);
    resetAll();
  }
  for (const text of ['tamam', 'tamam başka bir şey istemiyorum']) {
    const s = setupFlow({ phase: 'ORDER_COLLECTING' });
    await send(text);
    assert.equal(s.nluCalls.length, 0, text);
    assert.ok(s.sent.some(hasButton('confirm_order')), `${text}: ${bodies(s.sent)}`);
    assert.equal(s.conv.phase, 'ORDER_REVIEW', text);
    resetAll();
  }
});

test('G1 ORDER_REVIEW: a pack choice change after the summary is applied to the cart (no NLU), price delta included', async () => {
  const PACK = {
    id: 'oi-pack',
    menuItemId: 'mi-gurme',
    menuItemName: "2'li Gurme Pizza + İçecek",
    qty: 1,
    unitPrice: 760,
    optionsJson: [
      { groupName: 'Gurme Pizza Seçimi', optionName: 'Pepperoni', priceDelta: 0 },
      { groupName: 'Gurme Pizza Seçimi', optionName: 'Acılı', priceDelta: 0 },
      { groupName: 'İçecek', optionName: 'Ayran', priceDelta: 0 },
      { groupName: 'İçecek', optionName: 'Su', priceDelta: 0 },
    ],
    extrasJson: null,
    notes: null,
  };
  const s = setupFlow({ phase: 'ORDER_REVIEW', order: draftOrder({ items: [{ ...PACK }], totalPrice: 760 }) });
  const opts = (names: string[], delta: Record<string, number> = {}) =>
    names.map((name) => ({ name, priceDelta: delta[name] ?? 0 }));
  fake.__handlers.menuItem = {
    findUnique: async () => ({
      id: 'mi-gurme',
      optionGroups: [
        { group: { name: 'Gurme Pizza Seçimi', required: true, minSelect: 2, maxSelect: 2, options: opts(['Pepperoni', 'Acılı', 'Karışık']) } },
        { group: { name: 'İçecek', required: true, minSelect: 2, maxSelect: 2, options: opts(['Ayran', 'Büyük Ayran', 'Su', 'Pepsi'], { 'Büyük Ayran': 20 }) } },
      ],
    }),
  };
  const itemUpdates: any[] = [];
  fake.__handlers.orderItem = {
    update: async (a: any) => {
      itemUpdates.push(a);
      return a.data;
    },
  };

  await send('acılıyı karışık yapın');
  assert.equal(s.nluCalls.length, 0, bodies(s.sent));
  assert.equal(itemUpdates.length, 1);
  assert.deepEqual(itemUpdates[0].data.optionsJson.map((o: any) => o.optionName), ['Pepperoni', 'Karışık', 'Ayran', 'Su']);
  assert.ok(said(s.sent, /Güncellendi! Güncel siparişiniz:[\s\S]*Karışık/), bodies(s.sent));
  assert.ok(s.sent.some(hasButton('confirm_order')), bodies(s.sent));
  assert.equal(s.conv.phase, 'ORDER_REVIEW');

  itemUpdates.length = 0;
  await send('ayran yerine büyük ayran olsun');
  assert.equal(itemUpdates[0].data.unitPrice, 780);
  assert.equal(s.nluCalls.length, 0);

  // a plain product order still goes to the NLU
  await send('bir de pepsi ekle');
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
});

test('G9 UPSELL_OFFERED: a cart change instead of an answer is handled like at the summary (NLU), not dropped', async () => {
  const s = setupFlow({
    phase: 'ORDER_REVIEW',
    conv: { ...UPSELL_CONV },
    candidates: [{ menuItemId: 'mi-ayran', name: 'Ayran', score: 0.9 }],
  });
  await send('wait, make the ayran two');
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
  assert.equal(s.upsellEvents.length, 1); // the offer is logged as not taken
  assert.ok(!s.sent.some(hasButton('delivery_type_pickup')), bodies(s.sent));
  assert.equal(s.conv.flowSubState, null);
});

test('G8 PAYMENT_METHOD_SELECTION: a typed delivery-type change is applied (pickup ↔ delivery); cash words never switch', async () => {
  for (const text of ['can you deliver instead?', 'yok dur yağmur başladı paket servise çevirin', 'delivery again sorry']) {
    const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION', order: draftOrder({ deliveryType: 'PICKUP', discountPercent: 10, discountAmount: 106, totalPrice: 954 }) });
    await send(text);
    assert.equal(s.order.deliveryType, 'DELIVERY', `${text}: ${bodies(s.sent)}`);
    assert.equal(s.order.totalPrice, 1060, text); // the pickup discount is taken back
    assert.equal(s.cashPayments.length + s.statusChanges.length, 0, text);
    resetAll();
  }
  for (const text of ['aslında teslimatı değiştirelim gel al yapalım', 'yok ya geliyorum ben gel al yapın']) {
    const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION', order: draftOrder({ deliveryType: 'DELIVERY' }) });
    await send(text);
    assert.equal(s.order.deliveryType, 'PICKUP', `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
  for (const text of ['kapıda nakit', 'evet nakit', 'cash on delivery']) {
    const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION', order: draftOrder({ deliveryType: 'PICKUP' }) });
    await send(text);
    assert.equal(s.order.deliveryType, 'PICKUP', text);
    resetAll();
  }
});

test('G10 PAYMENT_METHOD_SELECTION: a misspelt "cahs" / "nkt" pays cash; "ödemeyi kapıda mı yapıyorum" places no order', async () => {
  for (const text of ['cahs', 'nkt']) {
    const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION' });
    await send(text);
    assert.equal(s.cashPayments.length + s.statusChanges.length > 0, true, `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
  for (const text of ['ödemeyi kapıda mı yapıyorum', 'ödemeyi kapıda kartla yapabilir miyim önce söyleyin']) {
    const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION' });
    await send(text);
    assert.equal(s.cashPayments.length + s.cardPayments.length + s.statusChanges.length, 0, `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
});

test('G11 ORDER_REVIEW: a confirm verb in a short sentence confirms; questions / conditions / negative verbs do not', async () => {
  for (const text of ['tamam ikimiz de onaylıyoruz', 'Please confirm the order dear.', 'oha pahalı ya neyse onayla', 'Mate: yes. confirm from both of us']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW' });
    await send(text);
    assert.ok(s.sent.some(hasButton('delivery_type_pickup')), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
  for (const text of ['onaylamadan önce bir şey soracağım', 'confirm after I check with my wife', 'onaylamayın bekleyin', 'bir dakika eşime sorup onaylayacağım', 'biraz düşünüp onaylarım', "I'll confirm in a minute", 'I never confirmed this', 'let me confirm the address first', 'confirm without drinks', 'içecekler hariç onaylıyorum', 'soğansız olsun onaylıyorum']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW' });
    await send(text);
    assert.ok(!s.sent.some(hasButton('delivery_type_pickup')), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
});

test('G3 OPTION_SELECTION: "3lü olsun" switches the pack, keeps the picks that fit, asks the next step', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING', conv: { flowSubState: 'OPTION_SELECTION' } });
  const opts = (names: string[]) => names.map((name) => ({ name, priceDelta: 0 }));
  const pizzaGroup = (n: number) => ({ group: { name: 'Gurme Pizza Seçimi', required: true, minSelect: n, maxSelect: n, options: opts(['Pepperoni', 'Acılı', 'Karışık']) } });
  const items: Record<string, any> = {
    'mi-2': { id: 'mi-2', versionId: 'v1', name: "2'li Gurme Pizza", basePrice: 760, optionGroups: [pizzaGroup(2)] },
    'mi-3': { id: 'mi-3', versionId: 'v1', name: "3'lü Gurme Pizza", basePrice: 1100, optionGroups: [pizzaGroup(3)] },
  };
  let line: any = { id: 'oi1', menuItemId: 'mi-2', menuItemName: "2'li Gurme Pizza", qty: 1, unitPrice: 760, optionsJson: [{ groupName: 'Gurme Pizza Seçimi', optionName: 'Pepperoni', priceDelta: 0 }] };
  const updates: any[] = [];
  fake.__handlers.orderItem = {
    findMany: async () => [line],
    findFirst: async () => line,
    update: async (a: any) => {
      updates.push(a);
      line = { ...line, ...a.data };
      return line;
    },
  };
  fake.__handlers.menuItem = {
    findUnique: async (a: any) => items[a.where.id] ?? null,
    findMany: async () => Object.values(items).map((i) => ({ id: i.id, name: i.name, basePrice: i.basePrice })),
  };
  await send('3lü olsun biz 3 kişiyiz');
  const sw = updates.find((u) => u.data.menuItemId === 'mi-3');
  assert.ok(sw, bodies(s.sent));
  assert.equal(sw.data.unitPrice, 1100);
  assert.deepEqual(sw.data.optionsJson.map((o: any) => o.optionName), ['Pepperoni']);
  assert.ok(said(s.sent, /3'lü Gurme Pizza\* olarak değiştirdim/), bodies(s.sent));
  assert.ok(s.sent.some((m) => m.method === 'sendListMessage'), bodies(s.sent));
});

test('G5 UPSELL_OFFERED: "PAKET OLSUN" / "Paket servis olsun lütfen" answer the delivery step — the offer is NOT added', async () => {
  for (const text of ['PAKET OLSUN', 'Paket servis olsun lütfen.', 'gel al olsun']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
    await send(text);
    assert.ok(!said(s.sent, /sepete eklendi/), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
  await send('evet ekle');
  assert.ok(said(s.sent, /Kola sepete eklendi/), bodies(s.sent));
});

test('UPSELL accepted: the new total is said with the item (28.11: confirmed total must have been heard)', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
  await send('evet ekle');
  assert.ok(said(s.sent, /Kola sepete eklendi!\nGüncel toplam: \d+\.\d{2} TL/), bodies(s.sent));
});

test('G6 ORDER_REVIEW: "add extra cheddar on the acili" adds the optional extra (+60) to that line, no NLU', async () => {
  const lines = [
    { id: 'oi-a', menuItemId: 'mi-acili', menuItemName: 'Acılı', qty: 1, unitPrice: 500, optionsJson: null, extrasJson: null, notes: null },
    { id: 'oi-p', menuItemId: 'mi-pep', menuItemName: 'Pepperoni', qty: 1, unitPrice: 500, optionsJson: null, extrasJson: null, notes: null },
  ];
  const s = setupFlow({ phase: 'ORDER_REVIEW', order: draftOrder({ items: lines.map((l) => ({ ...l })), totalPrice: 1000 }) });
  fake.__handlers.menuItem = {
    findUnique: async (a: any) => ({
      id: a.where.id,
      optionGroups: [{ group: { name: 'Seçenekler', required: false, minSelect: 0, maxSelect: 1, options: [{ name: 'ekstra cheddar', priceDelta: 60 }] } }],
    }),
  };
  const ups: any[] = [];
  fake.__handlers.orderItem = { update: async (a: any) => (ups.push(a), a.data) };
  await send('add extra cheddar on the acili');
  assert.equal(s.nluCalls.length, 0, bodies(s.sent));
  assert.equal(ups[0]?.where.id, 'oi-a');
  assert.equal(ups[0]?.data.unitPrice, 560);
  assert.ok(said(s.sent, /Acılı \(ekstra cheddar\)/), bodies(s.sent));
});

test('review 28.11 UPSELL_OFFERED: a bare "vazgeçtim" / "iptal" / "cancel" declines the offer only; "siparişi iptal et" cancels the order', async () => {
  for (const text of ['vazgeçtim', 'iptal', 'cancel']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
    await send(text);
    assert.equal(s.order.status, 'DRAFT', text);
    assert.ok(s.sent.some(hasButton('delivery_type_pickup')), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
  await send('siparişi iptal et');
  assert.ok(said(s.sent, /Siparişiniz iptal edildi/), bodies(s.sent));
});

test('rerun TR-228 UPSELL_OFFERED: "bir büyük ayran ekleyin" adds Büyük Ayran through the NLU, never the offered item', async () => {
  const s = setupFlow({
    phase: 'ORDER_REVIEW',
    conv: { ...UPSELL_CONV },
    candidates: [{ menuItemId: 'mi-bayran', name: 'Büyük Ayran', score: 0.9 }],
  });
  await send('en az tutar 400 mü olmuyor demek, bir büyük ayran ekleyin');
  assert.ok(!said(s.sent, /Kola sepete eklendi/), bodies(s.sent));
  assert.equal(s.nluCalls.length, 1, bodies(s.sent));
  // the offered item named itself still accepts
  resetAll();
  const s2 = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV }, candidates: [{ menuItemId: 'mi-kola', name: 'Kola', score: 0.9 }] });
  await send('evet kola ekle');
  assert.ok(said(s2.sent, /Kola sepete eklendi/), bodies(s2.sent));
});

test('rerun 28.11 ORDER_CONFIRMED: everyday cancel sentences after the order was placed go to the reject path', async () => {
  for (const text of ['bi dakika yanlış adres girmişim siparişi iptal edin', 'misafirler gelemeyeceklermiş siparişi tamamen iptal etmek istiyorum',
    'ok cancel it please, we will go somewhere else', 'Cancel the order. The event was cancelled. Please confirm the cancellation.', 'Yes, cancel it dear, thank you.']) {
    const s = setupFlow({ phase: 'ORDER_CONFIRMED', order: draftOrder({ status: 'PENDING_CONFIRMATION', externalOrderId: null }) });
    stub(orderService, 'notifyStaff', async () => 1);
    await send(text);
    assert.equal(s.order.status, 'CANCELLED', `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
  for (const text of ['siparişim iptal mi oldu', 'siparişi iptal etmeyin', 'kırk dakika oldu nerede kaldı']) {
    const s = setupFlow({ phase: 'ORDER_CONFIRMED', order: draftOrder({ status: 'PENDING_CONFIRMATION', externalOrderId: null }) });
    await send(text);
    assert.equal(s.order.status, 'PENDING_CONFIRMATION', text);
    resetAll();
  }
});

test('rerun 28.11 IDLE: after a question the chat is IDLE — a cancel of the order placed minutes ago still goes to the reject path', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null, conv: { activeOrderId: null } });
  const placed: any = { id: 'o9', tenantId: 't1', conversationId: 'c1', orderNumber: 9, status: 'PENDING_CONFIRMATION', externalOrderId: null,
    createdAt: new Date(Date.now() - 10 * 60 * 1000), items: [], orderPayments: [], conversation: {} };
  const queries: any[] = [];
  fake.__handlers.order = {
    findFirst: async (a: any) => (queries.push(a), a?.where?.status?.notIn || a?.where?.id === 'o9' ? placed : null),
    findFirstOrThrow: async () => placed,
    updateMany: async (a: any) => (Object.assign(placed, a.data), { count: 1 }),
  };
  stub(orderService, 'notifyStaff', async () => 1);
  await send('bu kadar bekleyemem siparişi iptal ediyorum');
  assert.equal(placed.status, 'CANCELLED', bodies(s.sent));
  assert.ok(queries.some((q) => q.where?.createdAt?.gte), 'only a recent order (3 h)');
});

test('rerun EN-192: "wait wait, start over please, I forgot my friends are coming" resets; a sentence about a reset does not', async () => {
  for (const text of ['wait wait, start over please, I forgot my friends are coming', "ok let's start over, my friends are coming too", 'can we start again from the beginning please']) {
    const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION' });
    await send(text);
    assert.ok(said(s.sent, /Konuşma sıfırlandı/), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
  for (const text of ['good that the reset worked last time, now cash please', 'the app already did start over once, card']) {
    const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION' });
    await send(text);
    assert.ok(!said(s.sent, /Konuşma sıfırlandı/), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
});

test('manager 28.11: a person request while closed → "we are closed, we will get back when we open"; no busy timer; open → "ilettim"', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null });
  closedToday();
  await send('yetkiliyle görüşmek istiyorum');
  assert.ok(said(s.sent, /Şu an kapalıyız; açıldığımızda ekibimiz size dönecek/), bodies(s.sent));
  const reqs = writes('conversation', 'updateMany').filter((c) => c.args?.data && 'humanRequestedAt' in c.args.data);
  assert.ok(reqs.length >= 1 && reqs[0].args.data.humanBusyNoticeAt instanceof Date, 'busy timer not set when closed');
  resetAll();
  const s2 = setupFlow({ phase: 'IDLE', order: null });
  await send('yetkiliyle görüşmek istiyorum');
  assert.ok(said(s2.sent, /Talebinizi restoran ekibimize ilettim\. Bu arada/), bodies(s2.sent));
  const reqs2 = writes('conversation', 'updateMany').filter((c) => c.args?.data && 'humanRequestedAt' in c.args.data);
  assert.equal(reqs2[0].args.data.humanBusyNoticeAt, null, 'busy timer set when open');
});

test('review 28.11 handoff: an NLU failure is no person request; a request with an order keeps the order going', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null });
  const target = nluOrchestratorService as any;
  const orig = target.processMessage;
  target.processMessage = async () => ({ success: false, needsAgentHandoff: true, itemsExtracted: false });
  try {
    await send('2 karışık pizza');
  } finally {
    target.processMessage = orig;
  }
  assert.ok(said(s.sent, /bunu işleyemedim/), bodies(s.sent));
  assert.ok(!said(s.sent, /Talebinizi restoran ekibimize ilettim/), bodies(s.sent));
  assert.equal(writes('message', 'create').filter((c) => String(c.args?.data?.text || '').startsWith('[insan-istegi]')).length, 0);
  resetAll();

  const s2 = setupFlow({ phase: 'IDLE', order: null, candidates: [{ menuItemId: 'mi-lah', name: 'Lahmacun', score: 0.9 }] });
  await send('2 lahmacun ve yetkiliyle görüşmek istiyorum');
  assert.ok(said(s2.sent, /Talebinizi restoran ekibimize ilettim/), bodies(s2.sent));
  assert.equal(s2.nluCalls.length, 1, 'the order part reached the NLU');
});

test('review 28.11 reset: "reset the address …", "start over with the drinks? …" never empty the cart', async () => {
  for (const text of ['Please reset the address, it is Main Street 5', 'can we start over with the drinks? make it 2 colas', 'ok, start again from the payment step, I want to pay by card']) {
    const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION' });
    await send(text);
    assert.ok(!said(s.sent, /Konuşma sıfırlandı/), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
});

test('sınıflama 28.11 B: a pack switch keeps the picks across "(2x)/(3x)" groups and Yarım → Tam; also from the summary', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', order: draftOrder({ items: [] }) });
  const g = (n: number, names: string[]) => ({ group: { name: `Sandviç Seçimi (${n}x)`, required: true, minSelect: n, maxSelect: n, options: names.map((name) => ({ name, priceDelta: 0 })) } });
  const items: Record<string, any> = {
    'mi-y2': { id: 'mi-y2', versionId: 'v1', name: "2'li Yarım Sandviç", basePrice: 500, optionGroups: [g(2, ['İtaliano Yarım', 'Salamanca Yarım'])] },
    'mi-t2': { id: 'mi-t2', versionId: 'v1', name: "2'li Tam Sandviç", basePrice: 800, optionGroups: [g(2, ['İtaliano Tam', 'Salamanca Tam'])] },
  };
  let line: any = { id: 'oi1', menuItemId: 'mi-y2', menuItemName: "2'li Yarım Sandviç", qty: 1, unitPrice: 500, notes: null,
    optionsJson: [{ groupName: 'Sandviç Seçimi (2x)', optionName: 'İtaliano Yarım', priceDelta: 0 }, { groupName: 'Sandviç Seçimi (2x)', optionName: 'Salamanca Yarım', priceDelta: 0 }] };
  s.order.items = [line];
  const updates: any[] = [];
  fake.__handlers.orderItem = {
    findMany: async () => [line],
    findFirst: async () => line,
    update: async (a: any) => (updates.push(a), (line = { ...line, ...a.data })),
  };
  fake.__handlers.menuItem = {
    findUnique: async (a: any) => items[a.where.id] ?? null,
    findMany: async () => Object.values(items).map((i) => ({ id: i.id, name: i.name, basePrice: i.basePrice })),
  };
  await send('yok yarım küçük kalır tam sandviçe çevirin');
  const sw = updates.find((u) => u.data.menuItemId === 'mi-t2');
  assert.ok(sw, bodies(s.sent));
  assert.deepEqual(sw.data.optionsJson.map((o: any) => o.optionName), ['İtaliano Tam', 'Salamanca Tam']);
  assert.equal(s.nluCalls.length, 0, bodies(s.sent));
});

test('sınıflama 28.11 F: a yes in one clause confirms; conditions anywhere do not', async () => {
  for (const text of ['We are back, sorry, so slow. Please confirm the order dear.', 'wonderful, please confirm it', 'mum says yes confirm', 'ok. they confirm the order']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW' });
    stub(upsellService, 'getSuggestion', async () => null);
    await send(text);
    assert.ok(s.sent.some(hasButton('delivery_type_pickup')), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
  for (const text of ['sorry, please confirm it after I check the address', 'ok. confirm it but without drinks']) {
    const s = setupFlow({ phase: 'ORDER_REVIEW' });
    await send(text);
    assert.ok(!s.sent.some(hasButton('delivery_type_pickup')), `${text}: ${bodies(s.sent)}`);
    resetAll();
  }
});

test('sınıflama 28.11 F: the delivery type said while ordering is applied, never asked again; a question is no statement', async () => {
  const s = setupFlow({
    phase: 'ORDER_REVIEW',
    messageFindMany: (a: any) => (a?.where?.direction === 'IN' ? [{ text: '2 pesto. deliver.', payloadJson: null }] : []),
  });
  stub(upsellService, 'getSuggestion', async () => null);
  await send('yes confirm');
  assert.ok(!s.sent.some(hasButton('delivery_type_pickup')), bodies(s.sent));
  assert.equal(s.order.deliveryType, 'DELIVERY');
  resetAll();
  const s2 = setupFlow({
    phase: 'ORDER_REVIEW',
    messageFindMany: (a: any) => (a?.where?.direction === 'IN' ? [{ text: 'paket servis var mı?', payloadJson: null }] : []),
  });
  stub(upsellService, 'getSuggestion', async () => null);
  await send('evet onaylıyorum');
  assert.ok(s2.sent.some(hasButton('delivery_type_pickup')), bodies(s2.sent));
});

test('sınıflama 28.11 F: payment-step switch to pickup writes the payment phase (then "nakit" works)', async () => {
  const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION', order: draftOrder({ deliveryType: 'DELIVERY' }) });
  await send('yok ya gel al yapalım teslimatı değiştirin');
  assert.equal(s.order.deliveryType, 'PICKUP', bodies(s.sent));
  assert.equal(s.conv.phase, 'PAYMENT_METHOD_SELECTION', bodies(s.sent));
});

test('sınıflama 28.11 F: an upsell answered with "PAKET OLSUN" / a pin goes to the delivery step', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...UPSELL_CONV } });
  await send('PAKET OLSUN');
  assert.ok(!said(s.sent, /sepete eklendi/), bodies(s.sent));
  assert.equal(s.order.deliveryType, 'DELIVERY', bodies(s.sent));
});

test('sınıflama 28.11 C: an option step whose packs are all complete is over — no "Önce paketteki seçimi tamamlayalım" loop', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING', conv: { flowSubState: 'OPTION_SELECTION' } });
  const done = { id: 'oi1', menuItemId: 'mi-burger', qty: 1, unitPrice: 380, optionsJson: [{ groupName: 'Servis', optionName: 'Menü', priceDelta: 80 }, { groupName: 'İçecek', optionName: 'Kola', priceDelta: 0 }] };
  burgerOptionStep();
  fake.__handlers.orderItem = { ...fake.__handlers.orderItem, findMany: async () => [done], findFirst: async () => done };
  await send('tamam');
  assert.ok(!said(s.sent, /Önce paketteki seçimi tamamlayalım/), bodies(s.sent));
  assert.equal(s.conv.flowSubState, null);
});

test('sınıflama 28.11 E: "ekstra cheddar koyun meat fivelardan birine" splits the 2x line — one unit gets the extra', async () => {
  const line = { id: 'oi-m', menuItemId: 'mi-meat', menuItemName: 'Meat Five', qty: 2, unitPrice: 600, optionsJson: null, extrasJson: null, notes: null };
  const s = setupFlow({ phase: 'ORDER_REVIEW', order: draftOrder({ items: [{ ...line }], totalPrice: 1200 }) });
  fake.__handlers.menuItem = {
    findUnique: async () => ({ id: 'mi-meat', optionGroups: [{ group: { name: 'Meat Five Seçenekleri', required: false, minSelect: 0, maxSelect: 1, options: [{ name: 'ekstra cheddar', priceDelta: 60 }] } }] }),
  };
  const ups: any[] = [];
  const created: any[] = [];
  fake.__handlers.orderItem = { update: async (a: any) => (ups.push(a), a.data), create: async (a: any) => (created.push(a), { id: 'oi-new', ...a.data }) };
  await send('ekstra cheddar koyun meat fivelardan birine');
  assert.equal(ups[0]?.data.qty, 1, bodies(s.sent));
  assert.equal(created[0]?.data.qty, 1);
  assert.equal(created[0]?.data.unitPrice, 660);
  assert.equal(created[0]?.data.optionsJson[0].optionName, 'ekstra cheddar');
  assert.equal(s.nluCalls.length, 0);
});

test('rerun 28.11: in an option step "seven up" is no delivery word ("s-eve-n"), "paket" still is a next-step word', async () => {
  const s = setupFlow({ phase: 'ORDER_COLLECTING', conv: { flowSubState: 'OPTION_SELECTION' } });
  burgerOptionStep();
  await send('can the last pepsi be a seven up');
  assert.ok(!said(s.sent, /Önce paketteki seçimi tamamlayalım/), bodies(s.sent));
  resetAll();
  const s2 = setupFlow({ phase: 'ORDER_COLLECTING', conv: { flowSubState: 'OPTION_SELECTION' } });
  burgerOptionStep();
  await send('paket servis olsun');
  assert.ok(said(s2.sent, /Önce paketteki seçimi tamamlayalım/), bodies(s2.sent));
});

// ---------------------------------------------------------------- review 29.11 A1: delivery notes are no person request

const personRequested = () =>
  writes('conversation', 'updateMany').some((c) => c.args?.data && 'humanRequestedAt' in c.args.data) ||
  writes('message', 'create').some((c) => String(c.args?.data?.text || '').startsWith('[insan-istegi]'));

test('A1: at the address step "…, zili çalmayın beni arayın" is the address (with its note), no person request, no staff alarm', async () => {
  for (const text of ['Gül sokak no 5 daire 3, zili çalmayın beni arayın', 'Atatürk cad. No:12 Kat 3 zil bozuk beni arayın', 'Gül sk no 5 site girişinde beni arayın']) {
    const s = setupFlow({ phase: 'ADDRESS_COLLECTION' });
    await send(text);
    assert.ok(!personRequested(), `person request: ${text}`);
    assert.ok(!said(s.sent, /Talebinizi restoran ekibimize ilettim/), bodies(s.sent));
    assert.ok(String(s.order.deliveryAddress || '').includes(text.split(/[, ]/)[0]), `address not taken: ${text} → ${s.order.deliveryAddress} ${bodies(s.sent)}`);
    resetAll();
  }
});

test('A1: «kapıyı çalmayın beni arayın», «zil bozuk beni arayın», «site girişinde beni arayın», «kuryeniz beni arasın» at the location / address steps: no person request', async () => {
  for (const phase of ['LOCATION_REQUEST', 'ADDRESS_COLLECTION'] as const) {
    for (const text of ['kapıyı çalmayın beni arayın', 'zil bozuk beni arayın', 'site girişinde beni arayın', 'kuryeniz beni arasın']) {
      setupFlow({ phase });
      await send(text);
      assert.ok(!personRequested(), `${phase}: ${text}`);
      resetAll();
    }
  }
});

test('A1: at the payment step «nakit, beni arayın» is cash (order submitted), no person request', async () => {
  const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION' });
  stub(orderService, 'setPendingConfirmation', async () => ({ orderNumber: 12, totalPrice: 640 }));
  await send('nakit, beni arayın');
  assert.ok(!personRequested(), bodies(s.sent));
  assert.equal(s.cashPayments.length, 1, `cash not taken: ${bodies(s.sent)}`);
  assert.ok(said(s.sent, /Siparişiniz alındı/), bodies(s.sent));
});

test('A1c: an explicit request inside the step answer is recorded AND the answer is processed (never swallowed)', async () => {
  const s = setupFlow({ phase: 'ADDRESS_COLLECTION' });
  await send('Gül sokak no 5 daire 3, yetkiliyle görüşmek istiyorum');
  assert.ok(personRequested(), 'request recorded');
  assert.ok(said(s.sent, /^Talebinizi restoran ekibimize ilettim\.$/), bodies(s.sent));
  assert.equal(s.order.deliveryAddress, 'Gül sokak no 5 daire 3', bodies(s.sent));
  resetAll();

  const p = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION' });
  stub(orderService, 'setPendingConfirmation', async () => ({ orderNumber: 12, totalPrice: 640 }));
  await send('nakit ve yetkiliyle görüşmek istiyorum');
  assert.ok(personRequested());
  assert.equal(p.cashPayments.length, 1, bodies(p.sent));
  resetAll();

  // a bare request still gets the full answer and nothing else
  const b = setupFlow({ phase: 'ADDRESS_COLLECTION' });
  await send('yetkiliyle görüşmek istiyorum');
  assert.ok(personRequested());
  assert.ok(said(b.sent, /ilettim\. Bu arada/), bodies(b.sent));
  assert.equal(b.order.deliveryAddress, null, 'the request is not stored as the address');
});

// ---------------------------------------------------------------- review 29.11 A9: an open request is not closed by another answer

const OPEN_REQUEST = { humanRequestedAt: new Date(Date.now() - 60_000), humanRepliedAt: null, humanClosedAt: null };
const lastBot = (text: string) => (a: any) => (a?.select?.text && a?.where?.direction === 'OUT' ? { text } : null);

test('A9: a bare «gerek yok» to an upsell question declines the upsell and keeps the person request open; to the request reply it closes it', async () => {
  const upsell = { flowSubState: 'UPSELL_OFFERED', flowMetadata: JSON.stringify({ upsellItemId: 'mi-kola', upsellItemName: 'Kola', upsellPrice: 50, upsellSource: 'rule' }) };
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...OPEN_REQUEST, ...upsell }, messageFindFirst: lastBot('Yanına bir Kola ister misiniz?') });
  const closes = stub(humanHandoffService, 'close', async () => undefined);
  await send('gerek yok');
  assert.equal(closes.length, 0, `request closed by the upsell answer: ${bodies(s.sent)}`);
  assert.ok(!said(s.sent, /Kola sepete eklendi/), bodies(s.sent));
  resetAll();

  setupFlow({ phase: 'ORDER_REVIEW', conv: { ...OPEN_REQUEST }, messageFindFirst: lastBot(HUMAN_FORWARDED_REPLY) });
  const closes2 = stub(humanHandoffService, 'close', async () => undefined);
  await send('gerek yok');
  assert.equal(closes2.length, 1, 'the answer to "ilettim" closes it');
  resetAll();

  // naming the person closes it whatever the last question was
  setupFlow({ phase: 'ORDER_REVIEW', conv: { ...OPEN_REQUEST, ...upsell }, messageFindFirst: lastBot('Yanına bir Kola ister misiniz?') });
  const closes3 = stub(humanHandoffService, 'close', async () => undefined);
  await send('yetkiliye gerek kalmadı');
  assert.equal(closes3.length, 1);
});

test('A9: «iptal» cancels the order but keeps the person request open; «sıfırla» closes it', async () => {
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...OPEN_REQUEST } });
  const closes = stub(humanHandoffService, 'close', async () => undefined);
  await send('iptal');
  assert.ok(cancelledNow(s), `order not cancelled: ${bodies(s.sent)}`);
  assert.equal(closes.length, 0, 'iptal closed the person request');
  resetAll();

  setupFlow({ phase: 'ORDER_REVIEW', conv: { ...OPEN_REQUEST } });
  const closes2 = stub(humanHandoffService, 'close', async () => undefined);
  await send('sıfırla');
  assert.equal(closes2.length, 1);
});

test('A9 (EN): a bare «no need» to an upsell keeps the person request open; «cancel» cancels the order and keeps it open; «no need for a manager» closes it', async () => {
  const upsell = { flowSubState: 'UPSELL_OFFERED', flowMetadata: JSON.stringify({ upsellItemId: 'mi-kola', upsellItemName: 'Kola', upsellPrice: 50, upsellSource: 'rule' }) };
  const s = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...OPEN_REQUEST, ...upsell }, messageFindFirst: lastBot('Yanına bir Kola ister misiniz?') });
  const closes = stub(humanHandoffService, 'close', async () => undefined);
  await send('no need');
  assert.equal(closes.length, 0, `request closed by the upsell answer: ${bodies(s.sent)}`);
  assert.ok(!said(s.sent, /Kola sepete eklendi/), bodies(s.sent));
  resetAll();

  const c = setupFlow({ phase: 'ORDER_REVIEW', conv: { ...OPEN_REQUEST } });
  const closes2 = stub(humanHandoffService, 'close', async () => undefined);
  await send('cancel');
  assert.ok(cancelledNow(c), `order not cancelled: ${bodies(c.sent)}`);
  assert.equal(closes2.length, 0, 'cancel closed the person request');
  resetAll();

  setupFlow({ phase: 'ORDER_REVIEW', conv: { ...OPEN_REQUEST, ...upsell }, messageFindFirst: lastBot('Yanına bir Kola ister misiniz?') });
  const closes3 = stub(humanHandoffService, 'close', async () => undefined);
  await send('no need for a manager anymore');
  assert.equal(closes3.length, 1);
});

test('A10: every store closed — «yetkiliyle görüşmek istiyorum» is recorded for the staff and answered "closed, we get back when we open"; an order message still gets the closed text', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null });
  stub(storeService, 'areAllStoresClosed', async () => true);
  await send('yetkiliyle görüşmek istiyorum');
  assert.ok(personRequested(), `not recorded: ${bodies(s.sent)}`);
  assert.ok(said(s.sent, new RegExp(HUMAN_CLOSED_REPLY.slice(0, 40))), bodies(s.sent));
  assert.ok(!said(s.sent, new RegExp(TEMPLATES.storeClosed.slice(0, 20))), bodies(s.sent));
  resetAll();

  const o = setupFlow({ phase: 'IDLE', order: null });
  stub(storeService, 'areAllStoresClosed', async () => true);
  await send('2 lahmacun');
  assert.ok(!personRequested());
  assert.deepEqual(o.sent.map((m) => m.body), [TEMPLATES.storeClosed]);
});

test('A10 (EN): every store closed — «I want to talk to a manager» is recorded and answered with the closed reply', async () => {
  const s = setupFlow({ phase: 'IDLE', order: null });
  stub(storeService, 'areAllStoresClosed', async () => true);
  await send('I want to talk to a manager');
  assert.ok(personRequested(), `not recorded: ${bodies(s.sent)}`);
  assert.ok(said(s.sent, new RegExp(HUMAN_CLOSED_REPLY.slice(0, 40))), bodies(s.sent));
  assert.ok(!said(s.sent, new RegExp(TEMPLATES.storeClosed.slice(0, 20))), bodies(s.sent));
});

test('A11: the "ilettim" / closed / busy texts are skipped when the flow looks for its last question', async () => {
  for (const reply of [HUMAN_FORWARDED_REPLY, HUMAN_FORWARDED_SHORT, HUMAN_CLOSED_REPLY, HUMAN_BUSY_NOTICE]) {
    const s = setupFlow({
      phase: 'ADDRESS_COLLECTION',
      messageFindMany: () => [{ kind: 'TEXT', text: reply, payloadJson: null }, { kind: 'TEXT', text: TEMPLATES.addressRequest, payloadJson: null }],
    });
    const ctx = { tenantId: 't1', conversationId: 'c1', conversation: s.conv, message: { id: 'mx', kind: 'TEXT', text: 'x', direction: 'IN' }, payload: {} };
    const last = await (conversationFlowService as any).findLastBotMessage(ctx);
    assert.equal(last?.text, TEMPLATES.addressRequest, reply);
    resetAll();
  }
});

// ---------------------------------------------------------------- courier fee on the order (review 29.11)

test('written address with NO fee rule: an older fee (from a pin) is cleared on the order; with a rule the told fee is kept', async () => {
  for (const [fee, expected] of [[null, null], [15, 15]] as const) {
    const s = setupFlow({ phase: 'ADDRESS_SELECTION', order: draftOrder({ deliveryFee: 30 }) });
    stub(geoService, 'getTypedAddressTerms', async () => ({ store: { id: 's1', name: 'High Five', phone: null }, deliveryFee: fee, minBasket: null, maxRadiusKm: null }));
    const ctx = { tenantId: 't1', conversationId: 'c1', conversation: s.conv, message: { id: 'mx', kind: 'TEXT', text: 'Atatürk Mah. Gül sokak no 5 daire 3', direction: 'IN' } };
    await (conversationFlowService as any).acceptTypedAddress(ctx, 'Atatürk Mah. Gül sokak no 5 daire 3');
    assert.equal(s.order.deliveryAddress, 'Atatürk Mah. Gül sokak no 5 daire 3', bodies(s.sent));
    assert.equal((s.order as any).deliveryFee, expected, `rule fee ${fee}`);
    resetAll();
  }
});

test('cash / card at the door with a told courier fee: «Teslimat ücreti» and «Genel toplam» under «Sipariş tutarı»; no fee / pickup: unchanged', async () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ deliveryFee: 25 }, 'Sipariş tutarı: 640\\.00 TL\\nTeslimat ücreti: 25\\.00 TL\\nGenel toplam: 665\\.00 TL\\nÖdeme: '],
    [{ deliveryFee: 0 }, 'Sipariş tutarı: 640\\.00 TL\\nÖdeme: '],
    [{ deliveryFee: null }, 'Sipariş tutarı: 640\\.00 TL\\nÖdeme: '],
    [{ deliveryFee: 25, deliveryType: 'PICKUP' }, 'Sipariş tutarı: 640\\.00 TL\\nÖdeme: Kasada'],
  ];
  for (const [over, re] of cases) {
    for (const choice of ['pay_cash', 'pay_card_door']) {
      const s = setupFlow({ phase: 'PAYMENT_METHOD_SELECTION', order: draftOrder(over) });
      stub(orderService, 'setPendingConfirmation', async () => ({ orderNumber: 12, totalPrice: 640 }));
      await send('x', { type: 'interactive', interactive: { type: 'button_reply', buttonReply: { id: choice, title: 'x' } } } as any);
      assert.ok(said(s.sent, new RegExp(`Sipariş No: #12\\n${re}`)), `${choice} ${JSON.stringify(over)}: ${bodies(s.sent)}`);
      if (!(Number(over.deliveryFee) > 0) || over.deliveryType === 'PICKUP') assert.ok(!said(s.sent, /Teslimat ücreti|Genel toplam/), bodies(s.sent));
      resetAll();
    }
  }
});
