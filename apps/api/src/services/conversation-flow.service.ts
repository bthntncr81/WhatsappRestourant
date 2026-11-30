import prisma from '../db/prisma';
import { inboxService } from './inbox.service';
import { whatsappService } from './whatsapp.service';
import { nluOrchestratorService, OptionSelectionRequest, isInformationalQuestion } from './nlu/orchestrator.service';
import { menuCandidateService } from './nlu/menu-candidate.service';
import {
  foldTr,
  words as foldedWords,
  classifyAddressText,
  hasAddSignal,
  hasDeleteVerb,
  hasNegation,
  hasQuestionSignal as textHasQuestionSignal,
  misspeltPaymentChoice,
  isCancelQuestionOrRefusal,
  isHumanRequestWithdrawn,
  removalWish,
  hasPersonalQuestionSignal,
  isAddressConfirmReply,
  isAddressRejectReply,
  isAddressWaitReply,
  isAreaComplaint,
  isConfusionAboutCart,
  isExplicitConsentReply,
  isExplicitMidFlowEdit,
  isExplicitRefusalReply,
  isHumanRequest,
  isExplicitHumanRequest,
  humanRequestRemainder,
  hasNegatedAddVerb,
  isLocationRefusal,
  hasAddressEvidence,
  isBareMenuMention,
  isMenuRequest,
  isMidFlowItemMention,
  isOrderDonePhrase,
  isPaymentQuestion,
  isPlainConfirmReply,
  isStandaloneAddress,
  isUndoLastChangeIntent,
  mentionsMenuItemName,
  paymentChoiceText,
  saveVerbReply,
  stripAddressAck,
  textAfterNegation,
} from './nlu/flow-text-signals';
import {
  conversationAnswerService,
  CartLine,
  GREETING_MARKER,
  LEGACY_GREETING_MARKER,
  OFF_TOPIC_FIRST_MARKER,
  LEGACY_OFF_TOPIC_FIRST_MARKER,
  OFF_TOPIC_FINAL_MARKER,
  LEGACY_OFF_TOPIC_FINAL_MARKER,
} from './nlu/conversation-answer.service';
import { whisperService } from './nlu/whisper.service';
import { geoService } from './geo.service';
import { orderService } from './order.service';
import { orderPaymentService } from './order-payment.service';
import { savedAddressService } from './saved-address.service';
import { storeService } from './store.service';
import { upsellService } from './upsell.service';
import { surveyService } from './survey.service';
import { reorderService } from './reorder.service';
import { billingService } from './billing.service';
import {
  TEMPLATES,
  TYPED_ADDRESS_NOTE,
  ADDRESS_ASK_MARKER,
  LEGACY_ADDRESS_ASK_MARKER,
  LEGACY_INACTIVITY_WARNINGS,
  LEGACY_ORDER_NOTICE_TEMPLATES,
  LEGACY_TEXTS,
  LEGACY_MIXED_TEXTS,
  textContainsAny,
  optionSelectionPrompt,
  stripTypedAddressNote as stripTypedAddressFlag,
} from './message-templates';
import { Prisma } from '@prisma/client';

type MenuItemWithGroups = Prisma.MenuItemGetPayload<{
  include: { optionGroups: { include: { group: { include: { options: true } } } } };
}>;
import { WHATSAPP_KVKK_MESSAGE, WHATSAPP_KVKK_ACCEPTED, WHATSAPP_MARKETING_ASK, WHATSAPP_MARKETING_ACCEPTED, WHATSAPP_MARKETING_DECLINED } from './legal-texts';
import { createLogger } from '../logger';
import { customerLanguageService } from './customer-language.service';
import { turkishNlpService } from './nlu/turkish-nlp.service';
import redis from '../db/redis';
import {
  humanHandoffService,
  isClosedByWorkingHours,
  HUMAN_CLOSED_REPLY,
  HUMAN_FORWARDED_REPLY,
  HUMAN_FORWARDED_SHORT,
  HUMAN_BUSY_NOTICE,
} from './human-handoff.service';
import { parseConfiguredOptionSwap, parseOptionalToggle, type SwapLine, type ToggleLine } from './nlu/option-swap';
import { findPackSwitch, parsePackName } from './nlu/pack-switch';
import { computeEffectivePrice } from './nlu/orchestrator.service';
import { parseOptionPicks, parseOptionEdit, isSameAgainAnswer, isQuestionNotPick, isYouChooseAnswer, sameAgainOrdinal } from './nlu/option-answer';
import { hasDescriptorCue, pickDescribedOption } from './nlu/menu-lexicon';
import { parseCartRemoval } from './nlu/cart-removal';
import { haikuGatewayService } from './ai/haiku-gateway.service';
import { toldCourierFee } from './pos-order-payload';
import {
  WhatsAppWebhookPayload,
  MessageDto,
  ConversationPhase,
  GeoCheckResult,
} from '@whatres/shared';

const logger = createLogger();

/**
 * Normalize Turkish text for keyword matching.
 * Handles İ/I/ı/i inconsistencies in JavaScript's toLowerCase().
 * 'İ'.toLowerCase() produces 'i̇' (i + combining dot above) instead of 'i'.
 */
function normalizeTr(text: string): string {
  return text
    .toLowerCase()
    .replace(/\u0307/g, '') // Remove combining dot above (İ→i̇→i)
    .replace(/ı/g, 'i')     // Dotless ı → i
    .trim();
}

/**
 * Fold the remaining Turkish letters to ASCII for keyword matching.
 *
 * normalizeTr only handles the dotted/dotless i, so real customer spelling like
 * "cikar" written as "çıkar", "değiştir", "nasıl ödeyeceğim" or
 * "siparişi iptal et" never matched the ASCII keyword lists and silently fell
 * through to the wrong branch. Used for MATCHING ONLY — the raw customer text
 * is what reaches the LLM.
 */
function deaccentTr(text: string): string {
  return foldTr(text).trim();
}

// Keywords for user intent detection
const CONFIRM_KEYWORDS = ['evet', 'onayla', 'tamam', 'olsun', 'tamamla', 'onayliyorum', 'harika', 'super', 'guzel', 'iyi', 'mükemmel', 'mukemmel', 'dogru', 'aynen', 'kesinlikle',
];
// English yes words: whole words only — as prefixes they matched Turkish
// ("süre" → "sure", "yeşil" → "yes…", "okul" → "ok…"; independent review 28.11).
const CONFIRM_WORDS_EN = ['yes', 'yeah', 'yep', 'yup', 'confirm', 'confirmed', 'approve', 'approved', 'okay', 'ok', 'correct', 'perfect'];
const CANCEL_KEYWORDS = ['iptal', 'vazgec', 'istemiyorum', 'sil', 'temizle', 'cancel'];
// 'sil' as a word START (word-prefix matchesKeyword + folded letters) also
// caught "Şile" (→ sile), "Silivri", "şilte": a typed answer cancelled the
// order. matchesCancelKeyword takes 'sil' only as the delete verb.
const CANCEL_WORD_START_KEYWORDS = CANCEL_KEYWORDS.filter((kw) => kw !== 'sil');
// NOTE: 'ekle' and 'cikar' were REMOVED on purpose. They are content-bearing
// order commands ("bi kremali mantarli makarna da ekle", "kolayi cikar") and
// must reach the NLU so the product actually lands in / leaves the cart.
// Keeping them here was the single cause of the 40x "Siparisinizi degistirmek
// icin yeni urun yazin" dead-end where the product silently vanished.
const EDIT_KEYWORDS = ['hayir', 'degistir', 'degis'];
// Item-level removal verbs — routed to the NLU, never to a template.
const REMOVE_KEYWORDS = ['cikar', 'kaldir'];
// A menu request closes these instead of answering them: recording "menuyu
// gorebilir miyim" as a rating, a complaint comment or a campaign consent is
// wrong, and re-asking would make the next product message ("2 lahmacun") a
// rating of 2. Honoured in any phase (the survey overwrites the sub-state
// whatever the phase is).
const MENU_CLOSES_SUB_STATES = ['SURVEY_RATING', 'SURVEY_COMMENT', 'BROADCAST_OPT_IN_ASKED'];
// Sub-states that are not about the current order: a cancel / reset keeps them.
const NON_ORDER_SUB_STATES = new Set(MENU_CLOSES_SUB_STATES);
// Order-status notices the restaurant side sends while a question may still be
// open (a SEAMLESS_ADDITION clarification). Never the question itself, so a
// menu request does not re-send one in its place.
const ORDER_NOTICE_PATTERNS: RegExp[] = [
  (n: number) => TEMPLATES.pendingConfirmation(n),
  (n: number) => TEMPLATES.restaurantApproved(n),
  (n: number) => TEMPLATES.additionApproved(n),
  (n: number) => TEMPLATES.orderPreparing(n),
  (n: number) => TEMPLATES.orderReady(n),
  (n: number) => TEMPLATES.orderDelivered(n),
  (n: number) => TEMPLATES.orderCancelledNotification(n),
  // The same notices as stored before the 28.11.2026 spelling fix.
  ...LEGACY_ORDER_NOTICE_TEMPLATES,
].map((tmpl) => {
  const escaped = tmpl(987654321)
    .split('987654321')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('\\d+')}$`);
});
const CASH_KEYWORDS = ['nakit', 'kapida', 'kap\u0131da', 'cash'];
const CARD_KEYWORDS = ['kart', 'kredi', 'card', 'credit'];
const GREETING_KEYWORDS = ['merhaba', 'selam', 'iyi gunler', 'iyi g\u00fcnler', 'nasilsiniz', 'nas\u0131ls\u0131n\u0131z', 'hey', 'sa'];
const THANKS_KEYWORDS = ['tesekkur', 'te\u015fekk\u00fcr', 'sagol', 'sa\u011fol', 'eyvallah'];
const HELP_KEYWORDS = ['yardim', 'yard\u0131m', 'nasil', 'nas\u0131l', 'ne yapabilirim'];
const REORDER_KEYWORDS = ['tekrar', 'favorilerim', 'favori', 'onceki', 'gene ayni', 'her zamanki'];
const WORKING_HOURS_KEYWORDS = [
  'saat kacta', 'saat kaçta', 'kacta acili', 'kaçta açılı',
  'ne zaman acili', 'ne zaman açılı', 'acilis saati', 'açılış saati',
  'calisma saat', 'çalışma saat', 'kapali mi', 'kapalı mı',
  'acik mi', 'açık mı', 'saat kac', 'saat kaç', 'kacta kapani',
  'kaçta kapanı', 'ne zamana kadar', 'kapaniyor', 'kapanıyor',
  'aciyorsunuz', 'açıyorsunuz', 'acik misiniz', 'açık mısınız',
];
const BROADCAST_OPT_OUT_KEYWORDS = ['kampanya istemiyorum', 'bildirim kapat'];
const PAYMENT_CHANGE_KEYWORDS = [
  'online ode', 'online öde',
  'odeme linki', 'ödeme linki',
  'online odeme', 'online ödeme',
  'kart ile ode', 'kart ile öde',
  'kartla ode', 'kartla öde',
  'link gonder', 'link gönder',
];

// Payment link expiry (30 minutes)
const PAYMENT_LINK_EXPIRY_MS = 30 * 60 * 1000;

// A conversation held by the old negative-constraint gate is replayed only when
// the hold is this fresh (same window as a "recent" confirmed order). Older holds
// restart cleanly instead of reviving a days-old cart.
const LEGACY_HOLD_REPLAY_MS = 2 * 60 * 60 * 1000;

// A pin sent before the current draft existed is still used for it within this window.
const PRE_ORDER_PIN_MAX_AGE_MS = 2 * 60 * 60 * 1000;

// Undo stack for cart changes made after the order was confirmed.
const MID_FLOW_UNDO_MAX = 3;
const MID_FLOW_UNDO_TTL_MS = 30 * 60 * 1000; // inactivity cancels a draft after ~15 min anyway

/** Steps whose answer is an address / a pin / a payment: only an explicit request for a person counts there. */
const HUMAN_STRICT_PHASES: ConversationPhase[] = [
  'LOCATION_REQUEST', 'ADDRESS_SELECTION', 'ADDRESS_COLLECTION', 'ADDRESS_SAVE_PROMPT', 'PAYMENT_METHOD_SELECTION', 'PAYMENT_PENDING',
];

interface FlowContext {
  tenantId: string;
  conversationId: string;
  conversation: any; // Raw Prisma conversation record
  message: MessageDto;
  payload: WhatsAppWebhookPayload;
}

/** One cart line before a mid-flow change. Item ids are NOT kept: the NLU re-creates the rows on every pass. */
interface CartSnapshotLine {
  menuItemId: string;
  menuItemName: string;
  qty: number;
  unitPrice: number;
  optionsJson: any;
  extrasJson: any;
  notes: string | null;
}

/** Stored in conversation.flowMetadata.midFlowChanges (newest last). */
interface MidFlowChangeRecord {
  v: 1;
  orderId: string;
  phase: ConversationPhase;
  messageId: string;
  at: string;
  before: CartSnapshotLine[];
  beforeTotal: number;
  beforeNotes: string | null;
  afterSignature: string;
}

/** A PENDING_AGENT status that the old negative-constraint gate set by itself. */
interface LegacyGateHold {
  gateReplyAt: Date;
  heldMessage: { id: string; text: string | null } | null;
}


/**
 * A clearly stated delivery type in one message ("paket servis olsun", "gel
 * alcam", "deliver.", "we will come and take it ourselves"), else null —
 * never both, never "teslimat" alone ("teslimatı değiştirelim gel al" is
 * pickup), never "evet" as "eve".
 */
function statedDeliveryType(raw: string): 'PICKUP' | 'DELIVERY' | null {
  const t = ` ${foldedWords(textAfterNegation(raw) ?? raw).join(' ')} `;
  const pickup = /( gel al\w*| gelal\w*| gelip al\w*| kendim alirim| geliyorum| gelin al| pick up| pickup| pick it up| collect it| take away| takeaway| come and get| come get it| come and take it| take it ourselves| collect it ourselves| pick it up ourselves| come by and get)( |$)/.test(t);
  const delivery = /( paket servis\w*| paket olsun| eve gelsin| eve getirin| eve gonderin| adrese\w*| getirin| gonderin| kurye\w*| deliver\w*| delivery| bring it| bring)( |$)/.test(t);
  if (pickup === delivery) return null;
  return pickup ? 'PICKUP' : 'DELIVERY';
}

export class ConversationFlowService {
  /**
   * Main entry point - handle every incoming message through the state machine
   */
  async handleIncomingMessage(
    tenantId: string,
    conversationId: string,
    message: MessageDto,
    payload: WhatsAppWebhookPayload,
  ): Promise<void> {
    // Get full conversation record (with phase)
    const conversation = await inboxService.getConversationRaw(tenantId, conversationId);
    if (!conversation) {
      logger.error({ tenantId, conversationId }, 'Conversation not found in flow service');
      return;
    }

    const ctx: FlowContext = { tenantId, conversationId, conversation, message, payload };
    let currentPhase = (conversation.phase as ConversationPhase) || 'IDLE';

    // Customer language (owner decision 28.11.2026): an English-writing
    // customer gets the fixed texts in English (whatsapp.service). Typed text
    // only — a tapped button's title is the bot's own wording.
    // Not at the address steps: an address ("No: 5 Can Apt", "Hilton Hotel Room 305") is no language.
    if (
      message.kind === 'TEXT' && message.text && !(payload as any)?.interactive &&
      !['LOCATION_REQUEST', 'ADDRESS_COLLECTION', 'ADDRESS_SAVE_PROMPT'].includes(String(conversation.phase))
    ) {
      try {
        await customerLanguageService.observe(conversationId, message.text);
      } catch { /* default Turkish */ }
    }

    // Agent takeover guard: if an agent has locked this conversation,
    // the bot stays completely silent. Only the agent responds via inbox.
    // An EXPIRED lock does not count: the inbox refreshes the lock every
    // 2 minutes while an agent has the thread open and stale rows are only
    // cleaned lazily, so a leftover row must not silence the bot forever.
    const lock = await prisma.conversationLock.findUnique({
      where: { conversationId },
    });
    const lockActive = !!lock && (!lock.expiresAt || new Date(lock.expiresAt).getTime() > Date.now());
    if (lockActive) {
      logger.info(
        { tenantId, conversationId, hasLock: true, status: conversation.status },
        'Bot silenced — conversation is handled by an agent',
      );
      return;
    }

    // PENDING_AGENT normally means a human took over (handoff button, an
    // assignment, a staff reply) and the bot must stay silent. The old
    // negative-constraint gate ALSO set it by itself for "sadece mozerella"
    // style orders, and nobody ever answered those customers (High Five, 12.09).
    // Only such bot-made holds with no human action since are resumed.
    let legacyHold: LegacyGateHold | null = null;
    if (conversation.status === 'PENDING_AGENT') {
      legacyHold = await this.findLegacyConstraintGateHold(ctx);
      if (!legacyHold) {
        logger.info(
          { tenantId, conversationId, hasLock: false, status: conversation.status },
          'Bot silenced — conversation is handled by an agent',
        );
        return;
      }
    }

    // Subscription guard: if the restaurant's subscription is suspended
    // (EXPIRED/CANCELLED, or UNPAID past the 2-day grace period), the bot stays
    // completely silent — no auto-reply to the incoming WhatsApp message. The
    // message is still stored (processIncomingMessage already ran); we only skip
    // generating a bot response so a non-paying tenant gets no service.
    //
    // EXCEPTION: the in-panel chatbot test console (customerPhone "chatbot-*")
    // is a developer/testing tool and must work regardless of subscription
    // status, so the owner can always preview the flow.
    const isChatbotTest = typeof conversation.customerPhone === 'string'
      && conversation.customerPhone.startsWith('chatbot-');
    if (!isChatbotTest) {
      const sub = await billingService.isSubscriptionActive(tenantId);
      if (!sub.active) {
        logger.info(
          { tenantId, conversationId, reason: sub.reason },
          'Bot silenced — tenant subscription is not active',
        );
        return;
      }
    }

    logger.info(
      { tenantId, conversationId, phase: currentPhase, messageKind: message.kind },
      'Flow service handling message',
    );

    try {
      if (legacyHold) {
        const resumed = await this.resumeFromConstraintGateHold(ctx, legacyHold);
        if (resumed.handled) return;
        currentPhase = resumed.phase;
      }

      // Store-closed guard: block new orders when all stores are closed
      const guardPhases: ConversationPhase[] = [
        'IDLE', 'ORDER_COLLECTING', 'ORDER_REVIEW', 'ADDITION_PROMPT',
      ];
      if (guardPhases.includes(currentPhase)) {
        const allClosed = await storeService.areAllStoresClosed(tenantId);
        if (allClosed) {
          // A request for a person still reaches the staff (review 29.11 A10):
          // recorded, "we are closed, we will get back when we open".
          if (message.kind === 'TEXT' && message.text && conversation.flowSubState !== 'SURVEY_COMMENT' && isHumanRequest(message.text)) {
            await this.handleHumanRequest(ctx, message.text);
            return;
          }
          // Only send if last outbound wasn't already the closed message
          const lastOut = await prisma.message.findFirst({
            where: { conversationId, tenantId, direction: 'OUT' },
            orderBy: { createdAt: 'desc' },
          });
          if (!lastOut || (lastOut.text !== TEMPLATES.storeClosed && lastOut.text !== LEGACY_TEXTS.storeClosed)) {
            await this.sendText(ctx, TEMPLATES.storeClosed);
          }
          return;
        }
      }
      // Inactivity warning intercept: if customer responds while warned, clear warning and continue
      if (conversation.flowSubState === 'INACTIVITY_WARNING') {
        const { inactivityTimeoutService } = await import('./inactivity-timeout.service');
        await inactivityTimeoutService.clearInactivityState(conversationId);
        // Refresh conversation object since flowSubState/flowMetadata changed
        const refreshed = await inboxService.getConversationRaw(tenantId, conversationId);
        if (refreshed) {
          ctx.conversation = refreshed;
        }
        await this.sendText(ctx, TEMPLATES.inactivityResumed);
        // Fall through to normal phase handler — customer's message is not lost
      }

      // Global reset command - works in any phase
      const RESET_KEYWORDS = ['sifirla', 'sıfırla', 'reset', 'bastan', 'baştan', 'start over', 'start again', 'from scratch'];
      const normalizedText = normalizeTr(ctx.message.text || '');
      // A reset is a short command ("sıfırla", "baştan başlayalım", "start over please"),
      // not a sentence that mentions it ("good that the reset worked").
      const resetWords = normalizedText.split(/\s+/).filter(Boolean);
      const trReset = ['sifirla', 'sıfırla', 'bastan', 'baştan'].some((k) => normalizedText.includes(k));
      const enReset = ['reset', 'start over', 'start again', 'from scratch'].some((k) => normalizedText.includes(k));
      // In a longer English sentence the reset counts as a request form only
      // ("wait wait, start over please, I forgot…", "can we start over?",
      // "let's start again") — 28.11 rerun EN-192.
      const rawLower = (ctx.message.text || '').toLowerCase().replace(/[’']/g, '');
      const enResetRequest =
        /(^|[,.!?;:]\s*|\b(please|pls|lets|let us|can we|could we|i want to|i wanna|we want to|want to|need to|id like to|wed like to)\s+)(reset|start over|start again|start from scratch|begin again)(\s+(please|pls|everything|the order|my order|from the beginning|from scratch|again))*\s*([,.!?;:]|$)/.test(rawLower) &&
        !/\b(did|was|has|had|worked|already)\b[^.?!]*\b(reset|start over|start again)\b/.test(rawLower);
      const resetCmd =
        trReset ||
        (enReset && (resetWords.length <= 5 || normalizedText.startsWith('reset') || normalizedText.startsWith('start') || enResetRequest));
      if (currentPhase !== 'IDLE' && resetCmd) {
        logger.info({ tenantId, conversationId, phase: currentPhase }, 'User requested conversation reset');
        await this.cancelActiveOrder(ctx, { closeHumanRequest: true }); // also clears an open option step
        // Always force phase to IDLE (cancelActiveOrder may skip if no active order)
        await inboxService.updateConversationPhase(tenantId, conversationId, 'IDLE', null);
        await this.sendText(ctx, 'Konuşma sıfırlandı. Yeni sipariş vermek için menüden seçim yapabilirsiniz.\n\n*Menü* görmek için "menü" yazın.');
        return;
      }

      // KVKK consent gate: first-time customers see the notice once.
      // ANY reply after the notice counts as implicit acceptance —
      // no need to type "ONAYLIYORUM" specifically.
      if (!conversation.kvkkConsentAt) {
        // Check if we already sent the KVKK notice in this conversation
        const kvkkNoticeSent = await prisma.message.findFirst({
          where: {
            conversationId,
            tenantId,
            direction: 'OUT',
            text: { contains: 'kişisel verileriniz işlenmektedir' },
          },
        });

        if (kvkkNoticeSent) {
          // Customer replied AFTER seeing the notice → auto-accept
          await prisma.conversation.update({
            where: { id: conversationId },
            data: { kvkkConsentAt: new Date() },
          });
          ctx.conversation.kvkkConsentAt = new Date();
          logger.info({ tenantId, conversationId }, 'KVKK auto-accepted (customer replied after notice)');
          // Fall through to normal flow — process the customer's actual message
        } else {
          // First ever message — send KVKK notice
          await this.sendText(ctx, WHATSAPP_KVKK_MESSAGE);
          // A first "menu" used to be swallowed by the notice. The menu follows
          // it (outside working hours: the hours text, as in IDLE); consent
          // stays open (the next reply accepts it, as above).
          if (this.isMenuRequestMessage(ctx)) {
            if (!(await this.replyClosedOrBusy(ctx))) await this.sendMenu(ctx, TEMPLATES.menuMediaFooter);
            return;
          }
          // A first message that already orders ("2li gurme pizza istiyorum")
          // was swallowed too — the customer had to repeat it (28.11 copy-env
          // run, also an open finding from the 14.11 chat review). Only a bare
          // greeting / empty message stops here; anything else is answered
          // after the notice. Consent stays open: the next reply accepts it.
          if (this.isBareGreetingOrEmpty(ctx.message.text || '')) return;
        }
      }

      // A request for a person (owner decision 28.11: hand over AND keep
      // taking the order — the bot is not silenced, staff are told).
      // "boşver, gerek kalmadı" / "never mind" while a person request is open:
      // closed, no busy notice later (the message itself goes on as usual).
      // A bare "gerek yok" / "boşver" closes it only as the answer to the
      // request reply itself; to another question (an upsell) it is that
      // question's answer (review 29.11 A9).
      if (
        message.kind === 'TEXT' && message.text && (conversation as any).humanRequestedAt &&
        !(conversation as any).humanRepliedAt && !(conversation as any).humanClosedAt &&
        (isHumanRequestWithdrawn(message.text, { bare: false }) ||
          (isHumanRequestWithdrawn(message.text) && (await this.lastBotWasHumanReply(ctx))))
      ) {
        await humanHandoffService.close(tenantId, conversationId).catch(() => undefined);
      }
      // At the address / location / payment steps only an explicit request
      // counts: "zili çalmayın beni arayın", "nakit, beni arayın" are the
      // step's answer (review 29.11 A1).
      const strictStep = HUMAN_STRICT_PHASES.includes(currentPhase);
      if (
        message.kind === 'TEXT' && message.text && conversation.flowSubState !== 'SURVEY_COMMENT' &&
        (strictStep ? isExplicitHumanRequest(message.text) : isHumanRequest(message.text))
      ) {
        // The request is recorded AND the rest of the message goes on through
        // the phase handler — never swallowed (review 28.11 / 29.11 A1c):
        // "2 lahmacun ve yetkiliyle görüşmek istiyorum" (the whole text to the
        // NLU), "Gül sokak no 5, yetkiliyle görüşmek istiyorum" (the address),
        // "nakit ve yetkiliyle görüşmek istiyorum" (the payment).
        const rest = strictStep
          ? humanRequestRemainder(message.text)
          : (await this.confirmTextNamesItem(ctx, message.text))
            ? message.text
            : currentPhase === 'IDLE'
              ? ''
              : humanRequestRemainder(message.text);
        await this.handleHumanRequest(ctx, message.text, { continues: !!rest });
        if (!rest) return;
        if (rest !== message.text) ctx.message = { ...message, text: rest };
      }

      // Menu request — answered in EVERY phase, before a phase handler can take
      // it as the answer to its own question (a rating, a complaint comment, an
      // address, an address name, a yes). Everything above (agent lock,
      // PENDING_AGENT, subscription, closed store, reset, KVKK) still wins.
      const menuPhase = await this.answerMenuRequest(ctx, currentPhase);
      if (menuPhase) {
        if (menuPhase !== currentPhase) {
          await inboxService.updateConversationPhase(tenantId, conversationId, menuPhase);
          logger.info(
            { tenantId, conversationId, from: currentPhase, to: menuPhase },
            'Phase transition (menu request)',
          );
        }
        return;
      }

      let nextPhase: ConversationPhase;

      switch (currentPhase) {
        case 'IDLE':
          nextPhase = await this.handleIdle(ctx);
          break;
        case 'ADDITION_PROMPT':
          nextPhase = await this.handleAdditionPrompt(ctx);
          break;
        case 'ORDER_COLLECTING':
          nextPhase = await this.handleOrderCollecting(ctx);
          break;
        case 'ORDER_REVIEW':
          nextPhase = await this.handleOrderReview(ctx);
          break;
        case 'DELIVERY_TYPE_SELECTION':
          nextPhase = await this.handleDeliveryTypeSelection(ctx);
          break;
        case 'LOCATION_REQUEST':
          nextPhase = await this.handleLocationRequest(ctx);
          break;
        case 'ADDRESS_SELECTION':
          nextPhase = await this.handleAddressSelection(ctx);
          break;
        case 'ADDRESS_COLLECTION':
          nextPhase = await this.handleAddressCollection(ctx);
          break;
        case 'ADDRESS_SAVE_PROMPT':
          nextPhase = await this.handleAddressSavePrompt(ctx);
          break;
        case 'PAYMENT_METHOD_SELECTION':
          nextPhase = await this.handlePaymentMethodSelection(ctx);
          break;
        case 'PAYMENT_PENDING':
          nextPhase = await this.handlePaymentPending(ctx);
          break;
        case 'ORDER_CONFIRMED':
          nextPhase = await this.handleOrderConfirmed(ctx);
          break;
        case 'AGENT_HANDOFF':
          nextPhase = await this.handleAgentHandoff(ctx);
          break;
        default:
          nextPhase = await this.handleIdle(ctx);
      }

      // Update phase if changed
      if (nextPhase !== currentPhase) {
        await inboxService.updateConversationPhase(tenantId, conversationId, nextPhase);
        logger.info(
          { tenantId, conversationId, from: currentPhase, to: nextPhase },
          'Phase transition',
        );
      }
    } catch (error) {
      logger.error({ error, tenantId, conversationId, phase: currentPhase }, 'Flow service error');
      // Never expose a raw/technical error to the customer.
      await this.sendText(ctx, 'Kusura bakmayın, bunu işleyemedim. Ne yapmak istediğinizi tekrar yazar mısınız?');
    }
  }

  /**
   * Handle payment completed callback (from iyzico)
   */
  async handlePaymentCompleted(
    tenantId: string,
    conversationId: string,
    orderId: string,
    success: boolean,
  ): Promise<void> {
    const conversation = await inboxService.getConversationRaw(tenantId, conversationId);
    if (!conversation) return;

    if (success) {
      // Check if order is already confirmed (payment change scenario)
      const order = await prisma.order.findFirst({
        where: { id: orderId, tenantId },
        select: { status: true, orderNumber: true, externalOrderId: true, posPushFailedAt: true, deliveryType: true, deliveryFee: true },
      });

      if (order && order.status !== 'DRAFT') {
        // Payment change: order already confirmed, just update payment method
        await prisma.order.update({
          where: { id: orderId },
          data: { paymentMethod: 'CREDIT_CARD' },
        });
        await whatsappService.sendText(
          tenantId,
          conversationId,
          TEMPLATES.paymentChangeSuccess(order.orderNumber || 0),
        );
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: null },
        });
        await inboxService.updateConversationPhase(tenantId, conversationId, 'ORDER_CONFIRMED', null);
        await this.warnStaffPaidOnlineAfterPos(tenantId, orderId, order).catch((error) =>
          logger.warn({ error, tenantId, orderId }, 'Paid-online-after-POS staff notice failed'),
        );
        return;
      }

      // Normal flow: DRAFT → PENDING_CONFIRMATION
      const pendingOrder = await orderService.setPendingConfirmation(tenantId, orderId, {
        paymentMethod: 'CREDIT_CARD',
      });

      await whatsappService.sendText(
        tenantId,
        conversationId,
        TEMPLATES.paymentSuccess(pendingOrder.orderNumber || 0),
      );

      await inboxService.updateConversationPhase(tenantId, conversationId, 'ORDER_CONFIRMED', null);
    } else {
      // Check if this was a payment change attempt
      const order = await prisma.order.findFirst({
        where: { id: orderId, tenantId },
        select: { status: true },
      });
      if (order && order.status !== 'DRAFT') {
        // Payment change failed - keep existing payment method
        await whatsappService.sendText(
          tenantId,
          conversationId,
          'Online ödeme başarısız oldu. Mevcut ödeme yönteminiz geçerli olmaya devam edecektir.',
        );
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: null },
        });
        return;
      }
      await whatsappService.sendText(tenantId, conversationId, TEMPLATES.paymentFailed);
      // Stay in PAYMENT_PENDING - user can retry or switch to cash
    }
  }

  /**
   * Review 29.11: the order went to the POS as cash / card at the door and the
   * customer paid online AFTERWARDS — the POS is not updated, so the courier
   * would collect a second time. Staff get ONE notice (only for the order's
   * first successful online payment; an addition payment of an order already
   * paid online is no change). An order still waiting for a retry needs none:
   * the next push carries the paid-online note. No customer data in it.
   */
  private async warnStaffPaidOnlineAfterPos(
    tenantId: string,
    orderId: string,
    order: { orderNumber: number | null; externalOrderId: string | null; posPushFailedAt: Date | null; deliveryType?: string | null; deliveryFee?: unknown },
  ): Promise<void> {
    // In the POS: pushed, or given up and entered by hand by staff.
    if (!order.externalOrderId && !order.posPushFailedAt) return;
    const online = await prisma.orderPayment.count({ where: { orderId, tenantId, method: 'CREDIT_CARD', status: 'SUCCESS' } });
    if (online !== 1) return;
    const no = order.orderNumber || 0;
    // iyzico charges the products only: a courier fee the customer was told is
    // not in the online amount (review 29.11 third, DÜŞÜK-11)
    const fee = toldCourierFee({ deliveryType: order.deliveryType ?? null, deliveryFee: order.deliveryFee });
    await orderService.notifyStaff(
      tenantId,
      `*Sipariş #${no} ONLINE ÖDENDİ — POS'ta tahsil etmeyin*\n\nMüşteri ödemeyi sipariş POS'a gittikten sonra online yaptı. POS'taki ödeme yöntemi değişmedi: kapıda / kasada TAHSİL ETMEYİN.` +
        (fee != null ? `\nKurye ücreti (${fee.toFixed(2)} TL) online ödemeye dahil değil.` : ''),
      `#${no} online odendi, tahsil etmeyin`,
    );
  }

  // ==================== PHASE HANDLERS ====================

  /**
   * IDLE: No active order. Listen for menu items or greetings.
   */
  private async handleIdle(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, message } = ctx;
    const text = normalizeTr(message.text || '');

    // A placed order of the last 3 hours is still cancellable from IDLE (a
    // question after the order moves the chat here).
    if (message.kind === 'TEXT' && text) {
      const cancelled = await this.tryCancelPlacedOrder(ctx, { maxAgeMs: 3 * 60 * 60 * 1000 });
      if (cancelled) return cancelled;
    }

    // Adim 10: Faz-mesaj turu uyumsuzlugu - IDLE'da TEXT olmayan mesajlar
    if (message.kind !== 'TEXT' || !text) {
      // Voice messages: try transcription with Whisper
      if (message.kind === 'VOICE') {
        const voiceId = (message.payloadJson as any)?.voiceId;
        if (voiceId && whisperService.isAvailable()) {
          const transcribed = await whisperService.transcribeVoiceMessage(tenantId, voiceId);
          if (transcribed) {
            // Re-process as text message with transcribed content. A spoken
            // "menu" gets the same answer as a typed one.
            const fakeTextMessage = { ...message, kind: 'TEXT' as const, text: transcribed };
            const fakeCtx = { ...ctx, message: fakeTextMessage };
            return (await this.answerMenuRequest(fakeCtx, 'IDLE')) ?? this.handleIdle(fakeCtx);
          }
        }
        await this.sendText(ctx, 'Sesli mesajınızı anlayamadım. Ne almak istediğinizi yazar mısınız?');
        return 'IDLE';
      }
      if (message.kind === 'IMAGE') {
        await this.sendText(ctx, 'Görseli okuyamıyorum. Ne almak istediğinizi yazar mısınız?');
      } else if (message.kind === 'LOCATION') {
        // The pin really is reused at the address step (getFreshGeoCheck).
        const open = await nluOrchestratorService.getOpenSpecialRequestQuestion(tenantId, conversationId);
        await this.sendText(ctx, `${TEMPLATES.locationReceivedEarly}\n\n${open ?? 'Önce ne yemek istersiniz?'}`);
      } else {
        // CATCH-ALL FIX: an unreadable message type is not a greeting.
        await this.sendText(ctx, 'Bu mesaj türünü okuyamadım. Ne yapmak istediğinizi yazar mısınız?');
      }
      return 'IDLE';
    }

    // Working hours (closed: the hours text, stop) and busy mode (a note, go on)
    if (await this.replyClosedOrBusy(ctx)) return 'IDLE';

    // Handle reorder list selection (sub-state)
    if (ctx.conversation.flowSubState === 'REORDER_LIST_SHOWN') {
      const listReplyId = ctx.payload.interactive?.listReply?.id;
      if (listReplyId?.startsWith('reorder_')) {
        return this.handleReorderSelection(ctx, listReplyId);
      }
      // Not a list reply — clear sub-state and continue normal flow
      await prisma.conversation.update({
        where: { id: conversationId },
        data: { flowSubState: null },
      });
    }

    // Broadcast opt-out
    if (BROADCAST_OPT_OUT_KEYWORDS.some(k => text.includes(k))) {
      try {
        const { broadcastService } = await import('./broadcast.service');
        await broadcastService.handleOptInResponse(tenantId, ctx.conversation.customerPhone, false);
        await this.sendText(ctx, TEMPLATES.broadcastOptOutConfirmed);
      } catch (err) {
        logger.warn({ err }, 'Broadcast opt-out failed');
        await this.sendText(ctx, 'Kampanya bildirimleri kapatıldı.');
      }
      return 'IDLE';
    }

    // Working hours question — answer with schedule
    if (WORKING_HOURS_KEYWORDS.some(k => text.includes(k))) {
      const tenantForHours = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { workingHours: true },
      });
      if (tenantForHours?.workingHours) {
        const formatted = this.formatWorkingHours(tenantForHours.workingHours as any);
        await this.sendText(ctx, `Çalışma saatlerimiz:\n\n${formatted}\n\nSipariş vermek için ürün adını yazabilirsiniz.`);
      } else {
        await this.sendText(ctx, 'Çalışma saatlerimiz henüz ayarlanmamış. Sipariş vermek için ürün adını yazabilirsiniz.');
      }
      return 'IDLE';
    }

    // Detect if message contains order signals (numbers, "istiyorum", etc.)
    const orderSignalWords = ['istiyorum', 'siparis', 'sipariş', 'ver', 'getir', 'olsun', 'tane', 'adet', 'li ', 'lu ', 'lü ', 'lı '];
    const hasOrderSignal = orderSignalWords.some(w => text.includes(w)) || /\d/.test(text);

    // Greeting / thanks — only if message is PURELY a greeting (no order content)
    const words = text.split(/\s+/).filter(w => w.length > 1);
    if (!hasOrderSignal && words.length <= 3 && (this.matchesKeyword(text, GREETING_KEYWORDS) || this.matchesKeyword(text, THANKS_KEYWORDS))) {
      // This is the ONLY legitimate greeting site, and even here the template
      // is used at most once per conversation.
      await this.sendGreetingOnce(ctx, 'Buyurun, sizi dinliyorum.');
      return 'IDLE';
    }

    // Help request
    if (!hasOrderSignal && this.matchesKeyword(text, HELP_KEYWORDS)) {
      await this.sendText(ctx, 'Tabii, yardımcı olayım. Ne yemek istersiniz ya da menü hakkında neyi merak ediyorsunuz?');
      return 'IDLE';
    }

    // A plain "show me the menu" never reaches this point: typed text is answered
    // by answerMenuRequest in handleIncomingMessage, a transcribed voice note at
    // the recursion above. A real question that merely mentions the menu is
    // answered below.

    // Reorder / Favorites
    if (this.matchesKeyword(text, REORDER_KEYWORDS)) {
      return this.handleReorderRequest(ctx);
    }

    // Check for active (non-draft) orders — seamless addition
    // Only consider orders from the last 2 hours for seamless addition.
    // Older orders should not intercept new order attempts.
    const activeParentOrder = await orderService.findActiveOrderForConversation(
      tenantId, conversationId
    );

    const SESSION_MAX_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours
    const isRecentOrder = activeParentOrder?.createdAt &&
      (Date.now() - new Date(activeParentOrder.createdAt).getTime()) < SESSION_MAX_AGE_MS;

    if (activeParentOrder && isRecentOrder && ['PENDING_CONFIRMATION', 'CONFIRMED', 'PREPARING', 'READY'].includes(activeParentOrder.status)) {
      // Payment change request: customer wants to switch to online payment
      const isPaymentChange = PAYMENT_CHANGE_KEYWORDS.some(k => text.includes(k));
      if (isPaymentChange) {
        return this.handlePaymentChangeRequest(ctx, activeParentOrder);
      }

      // "Ne kadar tuttu" / "IBAN var mi" about the confirmed order: answer it.
      // It must never reach the NLU, which could treat it as an addition.
      if (await this.tryAnswerPaymentQuestion(ctx, message.text || '', 'IDLE', activeParentOrder)) {
        return 'IDLE';
      }

      // Seamless addition: run NLU directly, add items to existing order
      const addResult = await nluOrchestratorService.processMessage(
        tenantId, conversationId, message.id, text,
      );

      // Owner decision 28.11: a person is called AND the bot keeps going
      // (the old path silenced the bot in AGENT_HANDOFF).
      // needsAgentHandoff is set when the NLU itself failed (timeout, 429, bad
      // JSON) — never a request for a person (review 28.11: every outage became a
      // fake "customer wants a person" with a busy notice). Explicit requests are
      // caught before (isHumanRequest).
      if (addResult.needsAgentHandoff) {
        await this.sendText(ctx, 'Kusura bakmayın, bunu işleyemedim. Ne yapmak istediğinizi tekrar yazar mısınız?');
        return 'IDLE';
      }

      if (addResult.draftOrderId && addResult.itemsExtracted) {
        return this.handleSeamlessAddition(ctx, activeParentOrder, addResult.draftOrderId);
      }

      if (addResult.clarificationQuestion && !addResult.weakClarification) {
        await inboxService.updateConversationPhase(
          tenantId, conversationId, 'ORDER_COLLECTING', null,
        );
        await prisma.conversation.update({
          where: { id: conversationId },
          data: {
            flowSubState: 'SEAMLESS_ADDITION',
            flowMetadata: JSON.stringify({ parentOrderId: activeParentOrder.id }),
          },
        });
        await this.sendText(ctx, addResult.clarificationQuestion);
        return 'ORDER_COLLECTING';
      }

      // `|| weakClarification` closes a fall-through hole: without it a weak
      // "anlayamadim" with itemsExtracted=true would drop past this block and
      // run the NLU a second time on the same message.
      if (!addResult.itemsExtracted || addResult.weakClarification) {
        // CATCH-ALL FIX: not an order action — this is a real question about the
        // restaurant, so answer it instead of firing the greeting template.
        // (No pre-confirm guard here: this order is already confirmed.)
        if (await this.answerConversationally(ctx, message.text || '')) return 'IDLE';
        if (addResult.clarificationQuestion) {
          await this.sendText(ctx, addResult.clarificationQuestion);
          return 'IDLE';
        }
        await this.sendGreetingOnce(ctx, 'Buyurun, nasıl yardımcı olabilirim?');
        return 'IDLE';
      }
    }

    // Try NLU extraction
    const result = await nluOrchestratorService.processMessage(
      tenantId, conversationId, message.id, text,
    );

    // needsAgentHandoff is set when the NLU itself failed (timeout, 429, bad
    // JSON) — never a request for a person (review 28.11: every outage became a
    // fake "customer wants a person" with a busy notice). Explicit requests are
    // caught before (isHumanRequest).
    if (result.needsAgentHandoff) {
      await this.sendText(ctx, 'Kusura bakmayın, bunu işleyemedim. Ne yapmak istediğinizi tekrar yazar mısınız?');
      return 'IDLE';
    }

    // Option selection needed — ask via interactive list before confirming order
    if (result.pendingOptionSelection && result.clarificationQuestion) {
      return (await this.startOptionSelection(ctx, result)) ?? 'ORDER_COLLECTING';
    }

    if (result.draftOrderId && result.confirmationMessage) {
      await inboxService.updateConversationPhase(
        tenantId, conversationId, 'ORDER_REVIEW', result.draftOrderId,
      );
      await this.sendOrderConfirmButtons(ctx, result.confirmationMessage);
      await this.checkMinBasketWarning(ctx, result.draftOrderId);
      // Products AND a payment/address question in the first message
      // ("... IBAN ve odeyecegim miktari yazar misiniz"): the cart is shown, now
      // answer the rest too — it used to be silently ignored (High Five, 30.08).
      ctx.conversation.activeOrderId = result.draftOrderId;
      if (!(await this.sendPreConfirmNotice(ctx, text, message.text || ''))) {
        await this.answerSideQuestion(ctx, message.text || '');
      }
      return 'ORDER_REVIEW';
    }

    // A real, useful question from the model ("Et Doner mi Tavuk Doner mi?")
    // is asked as-is. A generic "anlayamadim" placeholder is not — that path
    // goes to the conversational answer layer below.
    if (result.clarificationQuestion && !result.weakClarification) {
      await this.sendText(ctx, result.clarificationQuestion);
      return 'ORDER_COLLECTING';
    }

    // `|| weakClarification` is REQUIRED here. `itemsExtracted` is
    // `extraction.items.length > 0`, which is also true for keep/remove-only
    // extractions — exactly what a pure question produces ("ikisi arasinda
    // fark ne" keeps the cart untouched). Without this the message fell to the
    // tail below and the customer got the generic "Siparisinizi tam
    // anlayamadim" again — the 38x defect.
    if (!result.itemsExtracted || result.weakClarification) {
      // CATCH-ALL FIX (87x "Merhaba! Hosgeldiniz"): the customer asked
      // something real ("gel al yapiyor musunuz", "peperoni piza ne kadar",
      // "en hizli ne hazirlanir"). Answer it.
      if (await this.sendPreConfirmNotice(ctx, text, message.text || '')) return 'IDLE';
      if (await this.answerConversationally(ctx, message.text || '')) return 'IDLE';
      if (result.clarificationQuestion) {
        await this.sendText(ctx, result.clarificationQuestion);
        return 'ORDER_COLLECTING';
      }
      await this.sendGreetingOnce(ctx, 'Buyurun, nasıl yardımcı olabilirim?');
      return 'IDLE';
    }

    return 'IDLE';
  }

  /**
   * Working hours and busy mode, the first thing a message in IDLE meets.
   * Closed (a closed day, or outside today's hours): the hours text is sent and
   * true returned, the message goes no further. Busy: the busy note is sent and
   * false returned. Shared by handleIdle and the menu request in a free state.
   */
  private async replyClosedOrBusy(ctx: FlowContext): Promise<boolean> {
    const { tenantId } = ctx;
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { isBusy: true, busyEstimateMinutes: true, busyMessage: true, workingHours: true },
    });

    // Working hours check
    if (tenant?.workingHours) {
      const wh = tenant.workingHours as any;
      const now = new Date();
      const trTime = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Istanbul' }));
      const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      const today = dayNames[trTime.getDay()];
      const currentTime = `${String(trTime.getHours()).padStart(2, '0')}:${String(trTime.getMinutes()).padStart(2, '0')}`;

      const closedDays: string[] = Array.isArray(wh.closed) ? wh.closed : [];
      const daySchedule = wh[today];
      // Supports two UI shapes: top-level `closed: string[]` (settings) and per-day `closed: boolean` (onboarding).
      if (closedDays.includes(today) || daySchedule?.closed === true) {
        const nextOpen = this.getNextOpenDay(wh, today);
        await this.sendText(ctx, `Bugün kapalı günümüz. ${nextOpen}\n\nÇalışma saatlerimiz:\n${this.formatWorkingHours(wh)}`);
        return true;
      }

      // 24h open (allDay flag, or open === close) is always open and skips the time check.
      // Overnight ranges where close <= open (e.g. 18:00 - 03:00) span midnight.
      const isAllDay = daySchedule?.allDay === true || (!!daySchedule?.open && daySchedule.open === daySchedule.close);
      if (!isAllDay && daySchedule?.open && daySchedule?.close) {
        const { open, close } = daySchedule;
        const isOpenNow = open < close
          ? currentTime >= open && currentTime < close
          : currentTime >= open || currentTime < close;
        if (!isOpenNow) {
          await this.sendText(ctx, `Şu an sipariş alamıyoruz. Bugünün çalışma saati: ${open} - ${close}\n\nÇalışma saatlerimiz:\n${this.formatWorkingHours(wh)}`);
          return true;
        }
      }
    }

    // Busy mode check
    if (tenant?.isBusy) {
      const estimate = tenant.busyEstimateMinutes ? `Tahmini teslimat süresi: ~${tenant.busyEstimateMinutes} dakika.` : '';
      const custom = tenant.busyMessage || '';
      const busyText = `Şu an yoğun bir dönemimiz var. ${estimate} ${custom}\n\nSipariş vermeye devam edebilirsiniz.`.trim();
      await this.sendText(ctx, busyText);
    }

    return false;
  }

  // ==================== ADDITION PROMPT (legacy fallback) ====================

  private async handleAdditionPrompt(ctx: FlowContext): Promise<ConversationPhase> {
    // Legacy: redirect to IDLE — seamless addition handles this now
    await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, 'IDLE', null);
    return this.handleIdle(ctx);
  }

  /**
   * ORDER_COLLECTING: Items being added to cart. Listen for more items or confirmation.
   */
  private async handleOrderCollecting(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, message, conversation } = ctx;
    const text = normalizeTr(message.text || '');
    const buttonId = ctx.payload.interactive?.buttonReply?.id;

    // Handle OPTION_SELECTION sub-state: user is selecting options for a bundle item
    if (conversation.flowSubState === 'OPTION_SELECTION') {
      const listReplyTitle = ctx.payload.interactive?.listReply?.title;
      let selectedOption = listReplyTitle || text;
      // Cancel intent can arrive as free text ("iptal") OR as a list/button
      // reply whose title is "İptal" — in which case `text` is empty and we must
      // inspect the selected option title too. Without this the bot keeps
      // re-sending the option list forever instead of cancelling.
      const cancelText = normalizeTr(selectedOption);

      // A list reply titled "İptal", or a WHOLE-order cancel. "akdenizi iptal
      // edin onun yerine karışık" is a change of one pick, not the order
      // (it used to delete the whole order).
      const listCancel = !!listReplyTitle && this.matchesCancelKeyword(cancelText);
      if (listCancel || this.isFullCancelIntent(text) || (!listReplyTitle && (await this.isWholeOrderCancel(ctx, selectedOption)))) {
        await this.cancelActiveOrder(ctx);
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: null, flowMetadata: null },
        });
        await this.sendText(ctx, TEMPLATES.orderCancelled);
        return 'IDLE';
      }

      // After two unread answers the step was offered as a numbered list with
      // «0. Paketi sepetten çıkar» (30.11): a bare number is that pick, «0» /
      // «paketi çıkar» / «remove the pack» drops the open pack line.
      if (!listReplyTitle && message.kind === 'TEXT' && conversation.activeOrderId) {
        const numbered = await this.numberedStepAnswer(ctx, conversation.activeOrderId, message.text || '');
        if (numbered === 'remove') return this.removeOpenPackLine(ctx, conversation.activeOrderId);
        if (numbered) selectedOption = numbered;
      }

      // Add selected option directly to draft order item's optionsJson
      const orderId = conversation.activeOrderId;
      // Every pack already has its choices: the step is over. It stayed open
      // and every message got "Önce paketteki seçimi tamamlayalım" (TR-006,
      // TR-296) — the message is handled as in ORDER_COLLECTING.
      if (orderId && !listReplyTitle) {
        const open = await this.findLineNeedingOptions(orderId);
        if (!open?.missing) {
          // the same lines findLineNeedingOptions read: closed only when they
          // exist and none misses a required pick
          const lines = await prisma.orderItem.findMany({ where: { orderId } });
          if (Array.isArray(lines) && lines.length > 0) {
            await prisma.conversation.update({ where: { id: conversationId }, data: { flowSubState: null, flowMetadata: null } });
            ctx.conversation.flowSubState = null;
            return this.handleOrderCollecting(ctx);
          }
        }
      }
      if (orderId) {
        // The line being configured: the first one with a required step still
        // open (two "3'lü Makarna + İçecek" are two lines, filled in turn),
        // else the newest line as before.
        const target = await this.findLineNeedingOptions(orderId);
        const orderItem =
          target?.orderItem ??
          (await prisma.orderItem.findFirst({
            where: { orderId },
            orderBy: { createdAt: 'desc' },
          }));

        if (orderItem) {
          const currentOptions = (orderItem.optionsJson as any[]) || [];
          // Find which option group this selection belongs to
          const menuItem =
            target?.menuItem ??
            (await prisma.menuItem.findUnique({
              where: { id: orderItem.menuItemId },
              include: {
                optionGroups: {
                  include: {
                    group: { include: { options: true } },
                  },
                },
              },
            }));

          // Picks in this message: one exact option name (as before), else every
          // open option named in the text ("pesto pesto köri", "evet o işte
          // kremalı mantarlı", "pepironi"), else — on the Haiku path — the
          // model maps the answer onto the open option list. Each pick goes to
          // the first group that still has room for it.
          let matchedGroupName = '';
          if (menuItem) {
            const allOptions = menuItem.optionGroups.flatMap((og) => og.group.options.map((o) => ({ og, o })));
            const exact = allOptions.find(({ o }) => normalizeTr(o.name) === normalizeTr(selectedOption));
            let picks: string[] = exact ? [exact.o.name] : [];
            let takeBacks: string[] = [];
            // A question about an option ("arabiatta çok acı mıdır") is answered,
            // never stored as a pick (it used to fill the step with Arabiatta).
            const openOptions = allOptions.map(({ og, o }) => ({ name: o.name, group: og.group.name }));
            const typedQuestion =
              !listReplyTitle && message.kind === 'TEXT' && !exact && isQuestionNotPick(selectedOption, { options: openOptions });
            if (picks.length === 0 && !listReplyTitle && message.kind === 'TEXT' && !typedQuestion) {
              // With the stored picks, "oh wait, change that to hifaii" drops the
              // last pick of that group instead of filling the next slot.
              const edit = parseOptionEdit(
                selectedOption,
                openOptions,
                currentOptions.map((co: any) => ({ name: co.optionName, group: co.groupName })),
              );
              picks = edit.add;
              takeBacks = edit.remove;
            }
            // "aynısından olsun" / "the same": the last pick of the open group again
            if (picks.length === 0 && !listReplyTitle && message.kind === 'TEXT' && !typedQuestion && isSameAgainAnswer(selectedOption)) {
              const openGroup = menuItem.optionGroups.find(
                (og) =>
                  og.group.required &&
                  currentOptions.filter((co: any) => co.groupName === og.group.name).length < (og.group.minSelect || 1),
              );
              const inGroup = currentOptions.filter((co: any) => co.groupName === openGroup?.group.name);
              // "third, same as the first one" → the first pick (EN-454), else the last
              const ord = sameAgainOrdinal(selectedOption);
              const chosen = ord && inGroup[ord - 1] ? inGroup[ord - 1] : inGroup[inGroup.length - 1];
              if (chosen) picks = [chosen.optionName];
            }
            // A description instead of a name: «the pineapple one» (HİFAİİ's
            // description says «ananas»), «ananaslı olan», «köfteli yoğurtlu olan»
            // (holdout2 30.11). Only the ONE open option whose name or menu
            // description holds every describing word; two or none → not here.
            if (picks.length === 0 && takeBacks.length === 0 && !typedQuestion && !listReplyTitle && message.kind === 'TEXT' &&
                hasDescriptorCue(selectedOption)) {
              const described = await this.describedOptionPick(tenantId, menuItem, currentOptions, selectedOption);
              if (described) picks = [described];
            }
            // The model guesses a pick only when the text could name one: never
            // for a next-step word ("yes confirm") or gibberish ("asdfgh
            // pizzaaa kolaaa" became Pepperoni — TR-259, EN-333).
            // Word-based next-step check: the substring intents read "s-eve-n up"
            // as "eve" (delivery) and blocked a drink pick (rerun EN-153).
            const nextStepText =
              this.isConfirmIntent(deaccentTr(text)) || isOrderDonePhrase(text) || !!statedDeliveryType(selectedOption) ||
              this.matchesKeyword(text, CASH_KEYWORDS) || this.matchesKeyword(text, CARD_KEYWORDS);
            // Could the text name an option at all? English and misspelt names
            // are what the model is for ("water" → Su, "ay tea mnago" → İceTea
            // Mango); gibberish with no option-like word is not ("asdfgh
            // pizzaaa kolaaa" became Pepperoni — TR-259).
            const mayNameOption = (() => {
              const raws = [selectedOption, ...turkishNlpService.expandSlang(selectedOption)];
              const ws = [...new Set(raws.flatMap((r) => foldedWords(r)))].filter((w) => w.length >= 2);
              const os = [...new Set(allOptions.flatMap(({ o }) => foldedWords(o.name)))].filter((w) => w.length >= 2);
              const near = (a: string, b: string) =>
                a === b ||
                (a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a) || a.slice(0, 3) === b.slice(0, 3))) ||
                (a.length >= 4 && b.length >= 4 && a[0] === b[0] && [...a].filter((c) => b.includes(c)).length >= Math.min(a.length, b.length) - 1);
              return ws.some((w) => os.some((o) => near(w, o)));
            })();
            if (picks.length === 0 && takeBacks.length === 0 && !typedQuestion && !listReplyTitle && message.kind === 'TEXT' &&
                !isYouChooseAnswer(selectedOption) && !nextStepText && mayNameOption && haikuGatewayService.isEnabled()) {
              picks = await this.haikuOptionPicks(menuItem, currentOptions, selectedOption);
            }
            let deltaSum = 0;
            // Take-backs first ("pesto olmasın napolitan yazın"): the last such pick leaves the line.
            for (const name of takeBacks) {
              const idx = currentOptions.map((co: any) => co.optionName).lastIndexOf(name);
              if (idx < 0) continue;
              deltaSum -= Number(currentOptions[idx].priceDelta || 0);
              matchedGroupName = currentOptions[idx].groupName;
              currentOptions.splice(idx, 1);
            }
            for (const pick of picks) {
              for (const og of menuItem.optionGroups) {
                const opt = og.group.options.find((o) => o.name === pick);
                if (!opt) continue;
                const existingForGroup = currentOptions.filter((co: any) => co.groupName === og.group.name).length;
                if (existingForGroup >= (og.group.maxSelect || og.group.minSelect || 1)) continue;
                currentOptions.push({ groupName: og.group.name, optionName: opt.name, priceDelta: Number(opt.priceDelta) });
                deltaSum += Number(opt.priceDelta);
                matchedGroupName = og.group.name;
                break;
              }
            }

            if (matchedGroupName) {
              // a pick or a take-back ends any numbered offer / miss count (review 30.11)
              await this.writeFlowMeta(conversationId, { optMiss: undefined, optNum: undefined });
              // Update order item with the new options and recalculate price
              await prisma.orderItem.update({
                where: { id: orderItem.id },
                data: {
                  optionsJson: currentOptions,
                  unitPrice: Number(orderItem.unitPrice) + deltaSum,
                  // "cazip pizza sucuksuz ve mısırsız olsun", "high five özel biber
                  // olmasın": the kitchen wish rides on the pick (TR-067, TR-324)
                  ...(() => {
                    const wish = message.kind === 'TEXT' && !listReplyTitle
                      ? removalWish(selectedOption, allOptions.map(({ o }) => o.name))
                      : null;
                    if (!wish) return {};
                    const prev = (orderItem as any).notes as string | null;
                    const add = `Ozel istek: ${wish}`;
                    return { notes: prev ? (prev.includes(add) ? prev : `${prev}, ${add}`) : add };
                  })(),
                },
              });

              // Recalculate order total
              const allItems = await prisma.orderItem.findMany({ where: { orderId } });
              const newTotal = allItems.reduce((sum, i) => sum + Number(i.unitPrice) * i.qty, 0);
              await prisma.order.update({
                where: { id: orderId },
                data: { totalPrice: newTotal },
              });
            }
          }

          if (matchedGroupName) {
            // Check if more options needed
            if (menuItem) {
              const updatedOptions = currentOptions;
              let nextMissing: { groupName: string; remaining: number; options: any[] } | null = null;

              for (const og of menuItem.optionGroups) {
                if (!og.group.required) continue;
                const selectedCount = updatedOptions.filter(
                  (co: any) => co.groupName === og.group.name
                ).length;
                const needed = og.group.minSelect || 1;
                if (selectedCount < needed) {
                  nextMissing = {
                    groupName: og.group.name,
                    remaining: needed - selectedCount,
                    options: og.group.options.map(o => ({
                      id: `opt_${o.name.substring(0, 20).replace(/\s/g, '_')}`,
                      name: o.name,
                      priceDelta: Number(o.priceDelta),
                    })),
                  };
                  break;
                }
              }

              if (nextMissing) {
                const stepNum = (currentOptions.filter((co: any) => co.groupName === nextMissing!.groupName).length) + 1;
                const cleanName = nextMissing.groupName.replace(/ \(\d+x\)/, '');
                await this.sendOptionSelectionList(ctx, {
                  itemName: menuItem.name,
                  groupName: cleanName,
                  stepNumber: stepNum,
                  options: nextMissing.options,
                });
                return 'ORDER_COLLECTING';
              }

              // This line is complete — another bundle line may still need its steps
              const next = await this.findLineNeedingOptions(orderId);
              if (next && next.orderItem.id !== orderItem.id && next.missing) {
                await this.sendOptionSelectionList(ctx, {
                  itemName: `${next.menuItem.name} (${next.position}. ürün)`,
                  groupName: next.missing.groupName.replace(/ \(\d+x\)/, ''),
                  stepNumber: next.missing.selected + 1,
                  options: next.missing.options,
                });
                return 'ORDER_COLLECTING';
              }

              // All options selected! Show order summary
              await prisma.conversation.update({
                where: { id: conversationId },
                data: { flowSubState: null, flowMetadata: null },
              });
              const order = await orderService.getOrder(tenantId, orderId);
              if (order) {
                const summary = this.buildOrderSummary(order);
                await inboxService.updateConversationPhase(tenantId, conversationId, 'ORDER_REVIEW', orderId);
                await this.sendOrderConfirmButtons(ctx, summary);
                return 'ORDER_REVIEW';
              }
            }
          }
        }
      }

      // "3lü olsun", "with drinks", "tam sandviçe çevirin": another pack of the
      // same family. The line becomes that pack, the choices that fit are kept.
      if (message.kind === 'TEXT' && !listReplyTitle && message.text && orderId) {
        const switched = await this.tryPackSwitchDuringOptions(ctx, orderId, message.text);
        if (switched) return switched;
      }

      // "tek istiyorum" / "gurme pizza" while the 2'li options are open: the
      // customer does not want this pack. It used to get "Seçiminizi
      // anlayamadım" and the same list again, round after round (High Five
      // 13.11). The pack is dropped and the products are listed; a category of
      // another kind ("tatlı var mı") is listed and the open list comes back.
      if (message.kind === 'TEXT' && !listReplyTitle && message.text) {
        const configuring = orderId
          ? await prisma.orderItem.findFirst({ where: { orderId }, orderBy: { createdAt: 'desc' } })
          : null;
        const cat = await nluOrchestratorService.tryCategoryRequest(
          tenantId,
          conversationId,
          message.id,
          message.text,
          { configuringItemId: configuring?.id ?? null }
        );
        if (cat?.clarificationQuestion) {
          if (cat.categoryListing?.cartChanged) {
            await prisma.conversation.update({
              where: { id: conversationId },
              data: { flowSubState: null, flowMetadata: null },
            });
            ctx.conversation.flowSubState = null;
            await this.sendText(ctx, cat.clarificationQuestion);
            return 'ORDER_COLLECTING';
          }
          await this.sendText(ctx, cat.clarificationQuestion);
          await this.resendOptionSelectionList(ctx);
          return 'ORDER_COLLECTING';
        }
      }

      // A payment question while the option list is open is answered and the
      // list comes back. It used to get only "Seçiminizi anlayamadım" — the
      // IBAN / amount question of High Five 30.08 was never answered.
      if (
        message.kind === 'TEXT' &&
        !listReplyTitle &&
        (await this.tryAnswerPaymentQuestion(ctx, message.text || '', 'ORDER_COLLECTING'))
      ) {
        await this.resendOptionSelectionList(ctx);
        return 'ORDER_COLLECTING';
      }
      if (message.kind === 'TEXT' && !listReplyTitle && message.text) {
        const rawOpt = message.text;
        // "fark etmez sen seç" — never pick for the customer; ask once more, kindly.
        if (isYouChooseAnswer(rawOpt)) {
          await this.sendText(ctx, 'Seçimi size bırakıyoruz ki tam istediğiniz gelsin. Listeden hangisini istersiniz?');
          await this.resendOptionSelectionList(ctx);
          return 'ORDER_COLLECTING';
        }
        // A next-step word while a pick is still open (onay, gel al, nakit…):
        // say what is missing instead of "anlayamadım" on every message.
        const nextStepWord =
          this.isConfirmIntent(deaccentTr(text)) || isOrderDonePhrase(text) || !!statedDeliveryType(rawOpt) ||
          this.matchesKeyword(text, CASH_KEYWORDS) || this.matchesKeyword(text, CARD_KEYWORDS) ||
          classifyAddressText(rawOpt).kind === 'full';
        if (nextStepWord) return this.optionStepMiss(ctx, 'next');
        // Another product of the menu while the step is open («and 2 ayran»,
        // «i want a calzomix and a curry pasta»): the step is set aside, the
        // product goes the normal way, the step comes back (30.11 — it used to
        // lock: every later message got the same «finish the pack» line).
        if (orderId && !rawOpt.includes('?')) {
          const other = await this.otherProductNamed(ctx, orderId, rawOpt);
          if (other) return this.addOutsideOptionStep(ctx, orderId);
        }
        // A question or a note ("arabiatta acı mı", "çocuklar için ketçap koyar mısınız"):
        // answer it, then the same step again.
        if (await this.answerConversationally(ctx, rawOpt, { answerOnly: true })) {
          await this.resendOptionSelectionList(ctx);
          return 'ORDER_COLLECTING';
        }
      }
      // A pin while a pick is open is the next step, not an answer
      return this.optionStepMiss(ctx, message.kind === 'LOCATION' ? 'next' : 'unknown');
    }

    // Handle SEAMLESS_ADDITION sub-state: clarification answer for active order addition
    if (conversation.flowSubState === 'SEAMLESS_ADDITION') {
      let parentMeta: any = {};
      try { parentMeta = JSON.parse(conversation.flowMetadata || '{}'); } catch { /* ignore */ }
      const parentOrderId = parentMeta.parentOrderId;

      if (parentOrderId && message.kind === 'TEXT' && text) {
        // Check if user is confirming/acknowledging the addition (e.g. "tamamdır", "tamam", "ok")
        // Don't send to NLU - just acknowledge and clear sub-state.
        // Not a "no" ("doğru değil") and not an answer naming a product: with
        // Turkish letters folded, CONFIRM 'super' / 'guzel' / 'dogru' also
        // start product names ("Süper Karışık"), which must reach the NLU.
        // Only a PLAIN yes: "acılı olsun" / "iyi pişmiş olsun" answer the
        // clarification and must reach the NLU too (same rule as the
        // ORDER_COLLECTING shortcut, both products).
        if (
          this.saysConfirmWord(text) &&
          isPlainConfirmReply(message.text || '') &&
          !hasNegation(message.text || '') &&
          !(await this.confirmTextNamesItem(ctx, message.text || ''))
        ) {
          await prisma.conversation.update({
            where: { id: conversationId },
            data: { flowSubState: null, flowMetadata: null },
          });
          await this.sendText(ctx, 'Tamam, ekleme kaydedildi! Başka bir isteğiniz olursa yazabilirsiniz.');
          return 'ORDER_COLLECTING';
        }

        // Check if user wants to cancel/undo the addition
        if (this.matchesCancelKeyword(text)) {
          await prisma.conversation.update({
            where: { id: conversationId },
            data: { flowSubState: null, flowMetadata: null },
          });
          await this.sendText(ctx, 'Ekleme iptal edildi. Başka bir isteğiniz var mı?');
          return 'ORDER_COLLECTING';
        }

        const addResult = await nluOrchestratorService.processMessage(
          tenantId, conversationId, message.id, text,
        );

        if (addResult.draftOrderId && addResult.itemsExtracted) {
          const activeOrder = await orderService.getOrder(tenantId, parentOrderId);
          if (activeOrder) {
            await prisma.conversation.update({
              where: { id: conversationId },
              data: { flowSubState: null, flowMetadata: null },
            });
            return this.handleSeamlessAddition(ctx, activeOrder, addResult.draftOrderId);
          }
        }

        if (addResult.clarificationQuestion && !addResult.weakClarification) {
          await this.sendText(ctx, addResult.clarificationQuestion);
          return 'ORDER_COLLECTING';
        }

        // No items extracted — clear sub-state and go to IDLE
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: null, flowMetadata: null },
        });
        await inboxService.updateConversationPhase(tenantId, conversationId, 'IDLE', null);
        // CATCH-ALL FIX: answer the question instead of greeting again.
        if (await this.answerConversationally(ctx, message.text || '')) return 'IDLE';
        if (addResult.clarificationQuestion) {
          await this.sendText(ctx, addResult.clarificationQuestion);
          return 'IDLE';
        }
        await this.sendGreetingOnce(ctx, 'Buyurun, başka ne yapabilirim?');
        return 'IDLE';
      }
    }

    // Handle confirm/cancel buttons from order summary
    if (buttonId === 'confirm_order') {
      return this.handleOrderConfirm(ctx);
    }
    if (buttonId === 'cancel_order') {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    // A pin before the order is confirmed: kept and reused at the address step
    // (getFreshGeoCheck). The customer is told so, and an open product question
    // is repeated instead of going quiet (High Five, 12.09).
    if (message.kind === 'LOCATION') {
      const draft = await this.getDraftOrder(ctx);
      const open = draft?.items?.length
        ? null
        : await nluOrchestratorService.getOpenSpecialRequestQuestion(tenantId, conversationId);
      await this.sendText(ctx, open ? `${TEMPLATES.locationReceivedEarly}\n\n${open}` : TEMPLATES.locationReceivedEarly);
      return 'ORDER_COLLECTING';
    }

    if (message.kind !== 'TEXT' || !text) {
      // Voice messages: try transcription with Whisper
      if (message.kind === 'VOICE') {
        const voiceId = (message.payloadJson as any)?.voiceId;
        if (voiceId && whisperService.isAvailable()) {
          const transcribed = await whisperService.transcribeVoiceMessage(tenantId, voiceId);
          if (transcribed) {
            const fakeTextMessage = { ...message, kind: 'TEXT' as const, text: transcribed };
            const fakeCtx = { ...ctx, message: fakeTextMessage };
            return (await this.answerMenuRequest(fakeCtx, 'ORDER_COLLECTING')) ?? this.handleOrderCollecting(fakeCtx);
          }
        }
        await this.sendText(ctx, 'Sesli mesajınızı anlayamadım. Ne eklemek istediğinizi yazar mısınız?');
        return 'ORDER_COLLECTING';
      }
      if (message.kind === 'IMAGE') {
        await this.sendText(ctx, 'Görseli okuyamıyorum. Ne eklemek istediğinizi yazar mısınız?');
      }
      return 'ORDER_COLLECTING';
    }

    // Cancel — only full order cancel if text is purely a cancel keyword or an
    // explicit whole-order phrase ("iptal hepsi boşaltın sepeti");
    // "salata iptal" gibi urun+iptal ifadelerini NLU'ya gonder (urun cikarma)
    if (this.isFullCancelIntent(text) || (message.kind === 'TEXT' && (await this.isWholeOrderCancel(ctx, message.text || '')))) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    // A cart line removed by name, TR and EN alike («cancel the yedigun, only
    // tropicana», «yedigünü çıkarın») — never turned into a kitchen note (30.11).
    {
      const removed = await this.tryCartRemoval(ctx, 'ORDER_COLLECTING');
      if (removed) return removed;
    }

    // A menu request never reaches this point (global check in
    // handleIncomingMessage). The old loose check here turned product text like
    // "2'li pizza menu" into a menu dump instead of adding it to the cart.

    // Confirm order -> move to review (only if draft order exists with items)
    // Only a PLAIN yes ("tamam", "tamamdır", "evet onaylıyorum"): 'olsun' / 'iyi'
    // are confirm keywords, but "sadece peynir olsun", "acısız olsun", "iyi
    // pişmiş olsun" or "tamam soğan olmasın" are wishes for the kitchen and
    // "kola olsun" / "tavuk menu olsun" are orders — the shortcut used to drop
    // them and show the old cart for Onayla (isPlainConfirmReply).
    // A "no" is never the confirm word's yes: "doğru değil" / "tamam değil"
    // reach the NLU ("tamam başka bir şey istemiyorum" is the done phrase below).
    // Same condition as SuperPersonel.
    if (
      (this.saysConfirmWord(text) &&
        isPlainConfirmReply(message.text || '') &&
        !hasNegation(message.text || '') &&
        !(await this.confirmTextNamesItem(ctx, message.text || ''))) ||
      isOrderDonePhrase(text)
    ) {
      const order = await this.getActiveOrder(ctx);
      if (order && order.items.length > 0) {
        const summary = this.buildOrderSummary(order);
        await this.sendOrderConfirmButtons(ctx, summary);
        return 'ORDER_REVIEW';
      }
      // No draft order → "evet" might be answer to a clarification question
      // Fall through to NLU processing below
    }

    // Try adding more items via NLU
    const result = await nluOrchestratorService.processMessage(
      tenantId, conversationId, message.id, text,
    );

    if (result.draftOrderId) {
      // Update active order reference
      await inboxService.updateConversationPhase(
        tenantId, conversationId, 'ORDER_COLLECTING', result.draftOrderId,
      );
    }

    // A bundle with required options: the interactive list, same as IDLE. This
    // path used to send only "1. Pizza secin:" as text, and a payment question
    // in the same message was ignored.
    if (result.pendingOptionSelection && result.clarificationQuestion) {
      return (await this.startOptionSelection(ctx, result)) ?? 'ORDER_COLLECTING';
    }

    if (result.confirmationMessage) {
      // Send summary with confirm/cancel buttons
      await this.sendOrderConfirmButtons(ctx, result.confirmationMessage);
      // Adim 9: Erken minimum sepet uyarisi
      if (result.draftOrderId) {
        await this.checkMinBasketWarning(ctx, result.draftOrderId);
      }
      // Flow-order guard: the cart was still updated, we only add the honest
      // one-liner about what comes when.
      if (!(await this.sendPreConfirmNotice(ctx, text, message.text || ''))) {
        // Product AND question in the same message: the cart is already shown
        // above, now answer the question too.
        await this.answerSideQuestion(ctx, message.text || '');
      }
      return 'ORDER_REVIEW';
    } else if (result.clarificationQuestion && !result.weakClarification) {
      await this.sendText(ctx, result.clarificationQuestion);
    } else if (!result.itemsExtracted || result.weakClarification) {
      // See handleIdle: keep-only extractions set itemsExtracted=true, so the
      // weak flag must be part of this condition or the generic
      // "tam anlayamadim" leaks out through the tail branch.
      if (await this.sendPreConfirmNotice(ctx, text, message.text || '')) {
        return 'ORDER_COLLECTING';
      }
      // Conversational answer layer (full menu + descriptions + cart).
      // The model's own clarification (when it had one) is the fallback text,
      // used only if the answer layer is unreachable.
      await this.sendSmartFallback(ctx, text, result.clarificationQuestion);
    }

    return 'ORDER_COLLECTING';
  }

  /**
   * ORDER_REVIEW: Order summary shown with buttons, waiting for confirm/cancel/edit.
   */
  private async handleOrderReview(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, message, conversation, payload } = ctx;
    const text = normalizeTr(message.text || '');
    const buttonId = payload.interactive?.buttonReply?.id;

    // Handle UPSELL_OFFERED sub-state
    if (conversation.flowSubState === 'UPSELL_OFFERED') {
      return this.handleUpsellResponse(ctx, text, buttonId);
    }

    // Handle confirm button ("bu kadar" / "baska bir sey istemiyorum" = that's all → confirm;
    // the old path sent it to the cancel-keyword branch and could cancel a one-item order)
    // A typed yes is read with Turkish letters folded ("süper", "doğru", "tamam
    // doğru" were missed) and never with a "no" word ("hayir dogru degil" /
    // "dogru degil" confirmed the order) or a product ("Süper Karışık" is an
    // order line, not 'super'). Same rule as SuperPersonel.
    const typedYes =
      (this.isConfirmIntent(deaccentTr(text)) || this.clauseConfirms(message.text || '')) &&
      !hasNegation(message.text || '') &&
      !this.matchesCancelKeyword(text) &&
      !(await this.confirmTextNamesItem(ctx, message.text || ''));
    if (buttonId === 'confirm_order' || typedYes || (message.kind === 'TEXT' && isOrderDonePhrase(text))) {
      return this.handleOrderConfirm(ctx);
    }

    // "gel al" / "paket servis olsun" / "pick up" at the summary: the customer
    // has moved on to the next step — that is the yes. The choice is applied
    // at once (it used to be written as a note and the order never confirmed).
    {
      const rawReview = message.text || '';
      const shortChoice = message.kind === 'TEXT' && foldedWords(rawReview).length <= 6 && !rawReview.includes('?');
      // Exact choice words only (no substrings: "evett" ⊃ "eve"), never a
      // question ("paket servis mi gel al mı", "eve gelir mi"), never both.
      const ft = ` ${foldedWords(rawReview).join(' ')} `;
      const saysPickup = /( gel al| gelip alacagim| gelip alirim| gel alayim| gelip alicam| pick up| pickup| pick it up| take away| takeaway) /.test(ft);
      const saysDelivery = /( paket servis| paket olsun| paket| eve getirin| adrese| delivery| deliver it| deliver) /.test(ft);
      const asks = rawReview.includes('?') || /( mi| mu| midir| misiniz| musunuz| mi\?)( |$)/.test(ft);
      if (
        shortChoice &&
        !asks &&
        saysPickup !== saysDelivery &&
        !hasNegation(rawReview) &&
        !this.matchesCancelKeyword(text) &&
        !isInformationalQuestion(rawReview) &&
        !(await this.confirmTextNamesItem(ctx, rawReview))
      ) {
        const next = await this.handleOrderConfirm(ctx);
        if (next !== 'DELIVERY_TYPE_SELECTION') return next;
        await inboxService.updateConversationPhase(tenantId, conversationId, 'DELIVERY_TYPE_SELECTION');
        ctx.conversation.phase = 'DELIVERY_TYPE_SELECTION';
        return this.handleDeliveryTypeSelection(ctx);
      }
    }

    // Handle cancel button
    if (buttonId === 'cancel_order') {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    if (message.kind !== 'TEXT' || !text) {
      // Never silence while the summary waits for Onayla (a pin used to get no reply).
      if (message.kind === 'VOICE') {
        const transcribed = await this.transcribeVoice(ctx);
        if (transcribed) {
          const voiceCtx = { ...ctx, message: { ...message, kind: 'TEXT' as const, text: transcribed } };
          return (await this.answerMenuRequest(voiceCtx, 'ORDER_REVIEW')) ?? this.handleOrderReview(voiceCtx);
        }
        await this.sendText(ctx, 'Sesli mesajınızı anlayamadım. Siparişinizi onaylamak için aşağıdaki *Onayla* butonunu kullanabilirsiniz.');
      } else if (message.kind === 'LOCATION') {
        await this.sendText(ctx, TEMPLATES.locationReceivedEarly);
      } else if (message.kind === 'IMAGE') {
        await this.sendText(ctx, 'Görseli okuyamıyorum. Siparişinizde değişiklik varsa yazabilirsiniz.');
      }
      const current = await this.getActiveOrder(ctx);
      if (message.kind !== 'VOICE' && current && current.items.length > 0) {
        await this.sendOrderConfirmButtons(ctx, this.buildOrderSummary(current));
      }
      return 'ORDER_REVIEW';
    }

    // Cancel — only full order cancel; "X iptal" goes to NLU for item removal
    if (this.isFullCancelIntent(text) || (await this.isWholeOrderCancel(ctx, message.text || ''))) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    // A cart line removed by name, TR and EN alike (30.11); unclear cases go on to the NLU
    {
      const removed = await this.tryCartRemoval(ctx, 'ORDER_REVIEW');
      if (removed) return removed;
    }

    // A choice changed inside a configured pack ("meat five yerine hifaii olsun")
    if (await this.tryConfiguredOptionSwap(ctx, message.text || '')) return 'ORDER_REVIEW';
    // An optional extra for a line ("add extra cheddar on the acili")
    if (await this.tryOptionalExtraToggle(ctx, message.text || '')) return 'ORDER_REVIEW';
    // "wait make it 3 pizzas instead", "tam sandviçe çevirin" at the summary:
    // the only pack line becomes the asked pack (picks kept) — EN-333, TR-286
    {
      const draft = await this.getDraftOrder(ctx);
      const packLines = ((draft?.items ?? []) as any[]).filter((i) => parsePackName(i.menuItemName));
      // only with a pack word: "bir de içecek ekle" at the summary is a drink, not "+ İçecek"
      const packWord = /\b(\d\s*(li|lu)|ikili|uclu|dortlu|paket\w*|menu\w*|deal|combo|package|pizzas|sandvic\w*|sandwich\w*)\b/.test(foldTr(message.text || ''));
      if (draft && packLines.length === 1 && packWord) {
        const switched = await this.tryPackSwitchDuringOptions(ctx, draft.id, message.text || '', { line: packLines[0], fromSummary: true });
        if (switched) return switched;
      }
    }

    // "X iptal" / "kolayi cikar" / "ayrani kaldir" — item-level removal goes to
    // the NLU. REMOVE_KEYWORDS is included because 'cikar' and 'kaldir' used to
    // be swallowed by the edit-template dead-end below. 'sil' only as the
    // delete verb ("kolayi sil"), never "Şile" / "Silivri".
    if (
      !this.isFullCancelIntent(text) &&
      (this.matchesCancelKeyword(text) || this.matchesKeyword(text, REMOVE_KEYWORDS))
    ) {
      // Save order state before NLU processing (in case NLU incorrectly removes all items)
      const orderBefore = await this.getActiveOrder(ctx);
      const itemCountBefore = orderBefore?.items?.length || 0;
      const savedItems = orderBefore?.items?.map((item: any) => ({
        menuItemId: item.menuItemId,
        menuItemName: item.menuItemName,
        qty: item.qty,
        unitPrice: item.unitPrice,
        optionsJson: item.optionsJson,
        extrasJson: item.extrasJson,
        notes: item.notes,
      })) || [];

      // Pass to NLU for item removal, then show updated summary
      const result = await nluOrchestratorService.processMessage(
        tenantId, conversationId, message.id, text,
      );

      const order = await this.getActiveOrder(ctx);
      if (order && order.items.length > 0) {
        // Item successfully removed, show updated summary
        if (result.confirmationMessage) {
          await this.sendText(ctx, result.confirmationMessage);
        }
        const summary = this.buildOrderSummary(order);
        await this.sendOrderConfirmButtons(ctx, summary);
        return 'ORDER_REVIEW';
      }

      // All items removed — check if this was intended
      if (itemCountBefore > 1) {
        // NLU incorrectly removed all items when user only wanted partial removal
        // Restore the draft order
        logger.warn(
          { tenantId, conversationId, text, itemCountBefore },
          'NLU removed all items during partial removal request — restoring order'
        );

        // Re-create the draft order with saved items
        const totalPrice = savedItems.reduce(
          (sum: number, item: any) => sum + Number(item.unitPrice) * item.qty, 0
        );
        const restoredOrder = await prisma.order.create({
          data: {
            tenantId,
            conversationId,
            customerPhone: conversation.customerPhone,
            status: 'DRAFT',
            totalPrice,
            notes: orderBefore?.notes || null,
            items: {
              // NOTE: `tenantId` and `sortOrder` are NOT columns on OrderItem
              // (see schema.prisma). Sending them made every restore throw a
              // PrismaClientValidationError, which surfaced to the customer as
              // "Bir hata olustu" AND lost the order.
              create: savedItems.map((item: any) => ({
                menuItemId: item.menuItemId,
                menuItemName: item.menuItemName,
                qty: item.qty,
                unitPrice: item.unitPrice,
                optionsJson: item.optionsJson,
                extrasJson: item.extrasJson,
                notes: item.notes,
              })),
            },
          },
          include: { items: true },
        });

        // Update conversation to point to restored order
        await inboxService.updateConversationPhase(
          tenantId, conversationId, 'ORDER_REVIEW', restoredOrder.id,
        );

        await this.sendText(ctx, 'Hangi ürünü siparişinizden çıkaralım? Lütfen ürün adını belirtin.');
        const summary = this.buildOrderSummary(restoredOrder);
        await this.sendOrderConfirmButtons(ctx, summary);
        return 'ORDER_REVIEW';
      }

      // Single item order — removing it is legitimate full cancel
      if (result.confirmationMessage) {
        await this.sendText(ctx, result.confirmationMessage);
      }
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    // Edit -> back to collecting.
    // ONLY for a bare "hayir" / "degistir" with no other content. Anything that
    // also names a product ("bi kremali mantarli makarna da ekle") must fall
    // through to the NLU below so the product actually reaches the cart —
    // this branch used to swallow those messages and the product vanished.
    // A longer reply that STARTS with "hayir" / "degis*" and names no product
    // ("Hayır, bir şey daha ekleyeceğim") is the edit prompt too — the same
    // rule as SuperPersonel; "hayır bir kola da ekle" still reaches the NLU.
    const reviewWords = text.split(/\s+/).filter(Boolean);
    const leadWord = foldedWords(text)[0] || '';
    if (
      (reviewWords.length <= 2 && this.matchesKeyword(text, EDIT_KEYWORDS)) ||
      ((leadWord === 'hayir' || leadWord.startsWith('degis')) &&
        !(await this.confirmTextNamesItem(ctx, message.text || '')))
    ) {
      await this.sendText(ctx, 'Tabii, siparişinizde neyi değiştirelim?');
      return 'ORDER_COLLECTING';
    }

    // A menu request never reaches this point: the global check in
    // handleIncomingMessage sends the menu and re-shows the summary + buttons.
    // Product text containing "menu" ("2'li pizza menu") goes to the NLU below.

    // Default: treat as new product or note — pass to NLU
    const result = await nluOrchestratorService.processMessage(
      tenantId, conversationId, message.id, text,
    );

    if (result.draftOrderId) {
      await inboxService.updateConversationPhase(
        tenantId, conversationId, 'ORDER_REVIEW', result.draftOrderId,
      );
    }

    // A newly named bundle with required options: the list (and any payment question) first.
    if (result.pendingOptionSelection && result.clarificationQuestion) {
      return (await this.startOptionSelection(ctx, result)) ?? 'ORDER_COLLECTING';
    }

    if (result.confirmationMessage) {
      // Item WAS added/changed — always show the up-to-date cart.
      await this.sendOrderConfirmButtons(ctx, result.confirmationMessage);
      if (!(await this.sendPreConfirmNotice(ctx, text, message.text || ''))) {
        // Product AND question in the same message — answer the question too.
        await this.answerSideQuestion(ctx, message.text || '');
      }
      return 'ORDER_REVIEW';
    }

    if (result.clarificationQuestion && !result.weakClarification) {
      // Send clarification, then re-show current order with buttons
      await this.sendText(ctx, result.clarificationQuestion);
      const order = await this.getActiveOrder(ctx);
      if (order && order.items.length > 0) {
        const summary = this.buildOrderSummary(order);
        await this.sendOrderConfirmButtons(ctx, summary);
        return 'ORDER_REVIEW';
      }
      // The cart is empty now ("tek istiyorum" took the only 2'li out): nothing to review.
      return result.categoryListing?.cartChanged ? 'ORDER_COLLECTING' : 'ORDER_REVIEW';
    }

    // Not an order action — flow-order guard first, then answer the question.
    // The confirm/cancel buttons from the previous summary stay usable, so the
    // summary is NOT re-sent on every chat turn.
    if (await this.sendPreConfirmNotice(ctx, text, message.text || '')) {
      return 'ORDER_REVIEW';
    }
    if (await this.answerConversationally(ctx, message.text || '')) {
      return 'ORDER_REVIEW';
    }
    if (result.clarificationQuestion) {
      await this.sendText(ctx, result.clarificationQuestion);
      return 'ORDER_REVIEW';
    }

    // Last resort — re-show the cart so the customer is never left in silence.
    const existingOrder = await this.getActiveOrder(ctx);
    if (existingOrder && existingOrder.items.length > 0) {
      const summary = this.buildOrderSummary(existingOrder);
      await this.sendOrderConfirmButtons(ctx, summary);
    }
    return 'ORDER_REVIEW';
  }

  /**
   * Handle order confirmation (from button or text)
   */
  private async handleOrderConfirm(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation } = ctx;

    const order = await this.getActiveOrder(ctx);
    if (!order || order.items.length === 0) {
      await this.sendText(ctx, TEMPLATES.orderEmpty);
      return 'IDLE';
    }

    // Never confirmed with a pack whose required picks are missing (30.11):
    // the step comes back first.
    {
      const open = await this.findLineNeedingOptions(order.id);
      if (open?.missing) {
        await prisma.conversation.update({ where: { id: conversationId }, data: { flowSubState: 'OPTION_SELECTION', activeOrderId: order.id } });
        ctx.conversation.flowSubState = 'OPTION_SELECTION';
        ctx.conversation.activeOrderId = order.id;
        await inboxService.updateConversationPhase(tenantId, conversationId, 'ORDER_COLLECTING', order.id);
        await this.sendText(ctx, 'Önce paketteki seçimi tamamlayalım, hemen ardından devam ediyoruz.');
        await this.resendOptionSelectionList(ctx);
        return 'ORDER_COLLECTING';
      }
    }

    // Check if this is an addition order - skip location/address
    if (order.parentOrderId) {
      const validationError = await this.validateAdditionItems(ctx, order);
      if (validationError) {
        await this.sendText(ctx, validationError);
        return 'ORDER_COLLECTING';
      }
      await this.sendPaymentButtons(ctx);
      return 'PAYMENT_METHOD_SELECTION';
    }

    // Try upsell before proceeding to address/location
    try {
      const suggestion = await upsellService.getSuggestion(
        tenantId,
        order.id,
        conversation.customerPhone,
        conversation.customerName,
      );

      if (suggestion) {
        await prisma.conversation.update({
          where: { id: conversationId },
          data: {
            flowSubState: 'UPSELL_OFFERED',
            flowMetadata: JSON.stringify({
              upsellItemId: suggestion.itemId,
              upsellItemName: suggestion.itemName,
              upsellPrice: suggestion.price,
              upsellSource: suggestion.source,
            }),
          },
        });

        const tmpl = TEMPLATES.upsellButtons(suggestion.price);
        await whatsappService.sendInteractiveButtons(
          tenantId,
          conversationId,
          suggestion.message,
          tmpl.buttons,
        );
        return 'ORDER_REVIEW';
      }
    } catch (err) {
      logger.warn({ err }, 'Upsell check failed, continuing normal flow');
    }

    // No upsell -> proceed to delivery type selection
    return this.proceedToDeliveryTypeSelection(ctx);
  }

  /**
   * Handle customer response to upsell offer
   */
  private async handleUpsellResponse(
    ctx: FlowContext,
    text: string,
    buttonId: string | undefined,
  ): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation } = ctx;

    // Parse stored upsell metadata
    let upsellMeta: any = {};
    try {
      upsellMeta = JSON.parse(conversation.flowMetadata || '{}');
    } catch { /* ignore */ }

    // The no first, and a yes only without any "no" word: 'ekle' at a word
    // start also matched "eklemeyin" / "hayır ekleme" / "istemiyorum ekleme",
    // and the accept check ran first — a refusal ADDED the paid item. A pressed
    // button decides alone. Same rule as SuperPersonel.
    const raw = ctx.message.text || '';
    // An explicit whole-order cancel ("siparişi iptal et") cancels the order as
    // at the summary; a bare "vazgeçtim / iptal / cancel" only declines the
    // offer (review 28.11: it deleted the whole draft cart).
    if (!buttonId && ctx.message.kind === 'TEXT' && raw.trim() && foldedWords(raw).length > 2 &&
        (await this.isWholeOrderCancel(ctx, raw))) {
      await prisma.conversation.update({ where: { id: conversationId }, data: { flowSubState: null, flowMetadata: null } });
      ctx.conversation.flowSubState = null;
      return this.handleOrderReview(ctx);
    }
    const rejected = buttonId
      ? buttonId === 'upsell_reject'
      : this.matchesKeyword(text, ['hayir', 'istemiyorum', 'yok', 'gecen', 'kalsin', 'skip', 'no thanks', 'not now', 'pass', 'vazgec', 'iptal', 'cancel']) ||
        hasNegation(raw) ||
        hasNegatedAddVerb(raw);
    // "yes confirm" / "evet onaylıyorum" answers the ORDER, not the offer:
    // it added the offered item (28.11 copy-env run). Only a plain yes / add.
    const confirmsOrder = this.matchesKeyword(text, ['confirm', 'onay']);
    // "PAKET OLSUN" / "Paket servis olsun lütfen" answers the delivery question
    // that comes next, not the offer: 'olsun' added the offered item (28.11
    // copy-env: TR-020, TR-306). Only an explicit add / yes word accepts then.
    const afterNo = textAfterNegation(raw) ?? text;
    const isStepAnswer = ctx.message.kind === 'TEXT' && (this.isPickupIntent(afterNo) || this.isDeliveryIntent(afterNo));
    const explicitYes = this.matchesKeyword(text, ['ekle', 'evet']) || foldedWords(text).some((w) => ['add', 'yes', 'yep', 'yeah'].includes(w));
    // A pin or a delivery-type answer here answers the NEXT step: the offer is
    // not taken and the answer is applied ("PAKET OLSUN", "pickup, my husband
    // passes by", a location — TR-020, TR-306, TR-375, EN-216, EN-390).
    const stepPin = ctx.message.kind === 'LOCATION';
    if (!buttonId && (stepPin || (ctx.message.kind === 'TEXT' && isStepAnswer && !explicitYes))) {
      const order = await this.getActiveOrder(ctx);
      if (order && upsellMeta.upsellItemId) {
        await upsellService.logEvent(
          tenantId, conversationId, order.id,
          upsellMeta.upsellItemId, upsellMeta.upsellItemName,
          false, upsellMeta.upsellSource || 'rule',
        );
      }
      await prisma.conversation.update({ where: { id: conversationId }, data: { flowSubState: null, flowMetadata: null } });
      ctx.conversation.flowSubState = null;
      return this.handleDeliveryTypeSelection(ctx);
    }
    // "bir büyük ayran ekleyin" names ANOTHER product: a cart change, not the
    // offer (28.11 rerun TR-228 added the offered Napolitan instead).
    let namesOther = false;
    if (!buttonId && ctx.message.kind === 'TEXT' && foldedWords(raw).length > 1 && upsellMeta.upsellItemName) {
      const m = await this.findMenuMatch(ctx, raw);
      namesOther = !!m.name && foldTr(m.name) !== foldTr(String(upsellMeta.upsellItemName));
    }
    if (namesOther && !rejected) {
      const order = await this.getActiveOrder(ctx);
      if (order && upsellMeta.upsellItemId) {
        await upsellService.logEvent(
          tenantId, conversationId, order.id,
          upsellMeta.upsellItemId, upsellMeta.upsellItemName,
          false, upsellMeta.upsellSource || 'rule',
        );
      }
      await prisma.conversation.update({ where: { id: conversationId }, data: { flowSubState: null, flowMetadata: null } });
      ctx.conversation.flowSubState = null;
      return this.handleOrderReview(ctx);
    }
    // "ok total?" is a question, not a yes (EN-371 added the offer)
    const asksSomething = raw.includes('?') || (textHasQuestionSignal(raw) && !explicitYes);
    const accepted = buttonId
      ? buttonId === 'upsell_accept'
      : !rejected && !asksSomething && (!isStepAnswer || explicitYes) &&
        (this.matchesKeyword(text, ['ekle']) || foldedWords(text).includes('add') ||
          (!confirmsOrder &&
            (this.matchesKeyword(text, ['evet', 'tamam', 'olsun']) ||
              foldedWords(text).some((w) => ['yes', 'okay', 'ok', 'yep', 'yeah'].includes(w)))));

    if (accepted && upsellMeta.upsellItemId) {
      // Add upsell item to order
      const order = await this.getActiveOrder(ctx);
      if (order) {
        await prisma.orderItem.create({
          data: {
            orderId: order.id,
            menuItemId: upsellMeta.upsellItemId,
            menuItemName: upsellMeta.upsellItemName,
            qty: 1,
            unitPrice: upsellMeta.upsellPrice,
          },
        });

        // Update order total
        const newTotal = Number(order.totalPrice) + upsellMeta.upsellPrice;
        await prisma.order.update({
          where: { id: order.id },
          data: { totalPrice: newTotal },
        });

        // The new total is said (28.11: a confirmed order must never carry a total the customer did not hear)
        await this.sendText(ctx, `${upsellMeta.upsellItemName} sepete eklendi!\nGüncel toplam: ${newTotal.toFixed(2)} TL`);

        // Log upsell event
        await upsellService.logEvent(
          tenantId, conversationId, order.id,
          upsellMeta.upsellItemId, upsellMeta.upsellItemName,
          true, upsellMeta.upsellSource || 'rule',
        );
      }
    } else if (rejected) {
      // Log rejection
      const order = await this.getActiveOrder(ctx);
      if (order && upsellMeta.upsellItemId) {
        await upsellService.logEvent(
          tenantId, conversationId, order.id,
          upsellMeta.upsellItemId, upsellMeta.upsellItemName,
          false, upsellMeta.upsellSource || 'rule',
        );
      }
    } else {
      // Neither yes nor no ("cash", "pick up", a pin, "yes confirm" again): the
      // offer is simply not taken and the message goes on to the next step.
      // It used to answer "Lutfen butonlardan birini secin." to EVERY message,
      // so the order never moved again (28.11 copy-env run).
      const order = await this.getActiveOrder(ctx);
      if (order && upsellMeta.upsellItemId) {
        await upsellService.logEvent(
          tenantId, conversationId, order.id,
          upsellMeta.upsellItemId, upsellMeta.upsellItemName,
          false, upsellMeta.upsellSource || 'rule',
        );
      }
      await prisma.conversation.update({
        where: { id: conversationId },
        data: { flowSubState: null, flowMetadata: null },
      });
      ctx.conversation.flowSubState = null;
      const choice = textAfterNegation(raw) ?? text;
      if (ctx.message.kind === 'TEXT' && (this.isPickupIntent(choice) || this.isDeliveryIntent(choice))) {
        return this.handleDeliveryTypeSelection(ctx);
      }
      // A cart change written instead of an answer ("wait, make the ayran two",
      // "pepsiyi çıkar", "change the cazip to margherita") is handled as at the
      // summary: it used to be dropped and the delivery question came next
      // (28.11 copy-env: 10 scenarios). The logged refusal keeps the offer
      // from coming back on the next confirm.
      if (
        ctx.message.kind === 'TEXT' &&
        raw.trim() &&
        ((await this.confirmTextNamesItem(ctx, raw)) || this.matchesKeyword(text, REMOVE_KEYWORDS))
      ) {
        return this.handleOrderReview(ctx);
      }
      return this.proceedToDeliveryTypeSelection(ctx);
    }

    // Clear sub-state and continue with the delivery type (Gel Al / Paket Servis).
    // It went straight to the address step, so a pickup customer who saw an
    // offer was never asked and got the delivery address question.
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { flowSubState: null, flowMetadata: null },
    });
    ctx.conversation.flowSubState = null;

    return this.proceedToDeliveryTypeSelection(ctx);
  }

  /**
   * Proceed to address/location flow after order review (and optional upsell)
   */
  // ==================== REORDER / FAVORITES ====================

  private async handleReorderRequest(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation } = ctx;

    const favorites = await reorderService.getFavorites(tenantId, conversation.customerPhone, 10);

    if (favorites.length === 0) {
      await this.sendText(ctx, TEMPLATES.noFavoritesYet);
      return 'IDLE';
    }

    const sections = reorderService.buildFavoritesListSections(favorites);

    await whatsappService.sendListMessage(
      tenantId,
      conversationId,
      TEMPLATES.favoritesListHeader(favorites.length),
      TEMPLATES.favoritesListButton,
      sections,
      TEMPLATES.favoritesListHeaderText,
    );

    await prisma.conversation.update({
      where: { id: conversationId },
      data: { flowSubState: 'REORDER_LIST_SHOWN' },
    });

    return 'IDLE';
  }

  private async handleReorderSelection(
    ctx: FlowContext,
    listReplyId: string,
  ): Promise<ConversationPhase> {
    const { tenantId, conversationId } = ctx;
    const menuItemId = listReplyId.replace('reorder_', '');

    // Clear sub-state
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { flowSubState: null },
    });

    try {
      const result = await reorderService.addFavoriteToOrder(
        tenantId, conversationId, menuItemId, 1,
      );

      await inboxService.updateConversationPhase(
        tenantId, conversationId, 'ORDER_COLLECTING', result.orderId,
      );

      await this.sendText(ctx, TEMPLATES.orderItemAdded(result.itemName, 1));
      await this.sendText(ctx, 'Yanında başka bir şey ister misiniz?');

      return 'ORDER_COLLECTING';
    } catch (error) {
      logger.error({ error, tenantId, menuItemId }, 'Failed to add favorite to order');
      await this.sendText(ctx, 'Bu ürün şu anda müsait değil. Başka bir ürün denemek ister misiniz?');
      return 'IDLE';
    }
  }

  /**
   * Show delivery type selection buttons (Gel Al / Paket Servis)
   */
  /** The delivery type the customer stated in this order's messages (one clear type), else null. */
  private async deliveryTypeSaidForOrder(ctx: FlowContext, order: { createdAt?: Date | string }): Promise<'PICKUP' | 'DELIVERY' | null> {
    try {
      const since = order.createdAt ? new Date(new Date(order.createdAt).getTime() - 10 * 60 * 1000) : new Date(Date.now() - 60 * 60 * 1000);
      const msgs = await prisma.message.findMany({
        where: { tenantId: ctx.tenantId, conversationId: ctx.conversationId, direction: 'IN', kind: 'TEXT', createdAt: { gte: since } },
        orderBy: { createdAt: 'asc' },
        select: { text: true, payloadJson: true },
        take: 40,
      });
      const types = new Set<string>();
      for (const m of msgs as any[]) {
        if (!m.text || m.payloadJson?.interactive) continue;
        if (textHasQuestionSignal(m.text)) continue;
        const t = statedDeliveryType(m.text);
        if (t) types.add(t);
      }
      return types.size === 1 ? ([...types][0] as 'PICKUP' | 'DELIVERY') : null;
    } catch {
      return null;
    }
  }

  private async proceedToDeliveryTypeSelection(ctx: FlowContext): Promise<ConversationPhase> {
    // Sepet olusmadan verilen kurye talimati ("cocuk cikip alacak") onaylanan
    // siparise burada yazilir; tekrar cagrilirsa bir sey yapmaz (liste temizlenir).
    const onaylanan = await this.getActiveOrder(ctx);
    if (onaylanan) await this.applyPreDraftDeliveryNotes(ctx, onaylanan);
    // The customer already said how ("2 pesto. deliver.", "gel alcam", "paket
    // servis lütfen") while ordering: applied, never asked again (it used to be
    // a note and the question came anyway — TR-375, TR-500, EN-216). Only one
    // clear type across this order's messages; a question is no statement.
    const said = onaylanan ? await this.deliveryTypeSaidForOrder(ctx, onaylanan) : null;
    if (said) {
      const choice = said === 'PICKUP' ? 'gel al' : 'paket servis';
      return this.handleDeliveryTypeSelection({ ...ctx, message: { ...ctx.message, kind: 'TEXT', text: choice }, payload: {} as any });
    }
    await whatsappService.sendInteractiveButtons(
      ctx.tenantId,
      ctx.conversationId,
      'Siparişinizi nasıl almak istersiniz?',
      [
        { id: 'delivery_type_pickup', title: 'Gel Al' },
        { id: 'delivery_type_delivery', title: 'Paket Servis' },
      ],
    );
    return 'DELIVERY_TYPE_SELECTION';
  }

  /**
   * DELIVERY_TYPE_SELECTION: Customer chooses Gel Al (pickup) or Paket Servis (delivery)
   */
  private async handleDeliveryTypeSelection(ctx: FlowContext): Promise<ConversationPhase> {
    const { message, payload } = ctx;
    const raw = (message.text || '').trim();
    const text = normalizeTr(raw);
    const buttonId = payload.interactive?.buttonReply?.id;

    const order = await this.getActiveOrder(ctx);
    if (!order || order.items.length === 0) {
      await this.sendText(ctx, TEMPLATES.orderEmpty);
      return 'IDLE';
    }

    // Answer to our "X siparisinize eklensin mi?" question
    const addAnswer = await this.interceptMidFlowAddAnswer(ctx, 'DELIVERY_TYPE_SELECTION');
    if (addAnswer) return addAnswer;

    // "Yanlis oldu" right after a cart change at this step: undo it (never the NLU).
    const undone = await this.interceptMidFlowUndo(ctx, 'DELIVERY_TYPE_SELECTION');
    if (undone) return undone;

    // Cancel: short phrases plus everyday "iptal edin" / "vazgectim" wording.
    // Never a bare word-prefix match: that cancelled the whole order for any
    // text containing "istemiyorum" or a word starting "sil".
    if (await this.isStepCancelIntent(ctx, raw)) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    const answered = await this.tryAnswerPaymentQuestion(ctx, raw, 'DELIVERY_TYPE_SELECTION');
    if (answered) return answered;

    // Only what follows the last "no" word chooses: "gel al istemiyorum" is no
    // Gel Al (it used to select it), "paket istemiyorum gel al" is. Same rule
    // as SuperPersonel.
    const choiceText = textAfterNegation(raw) ?? text;
    const isPickup = buttonId === 'delivery_type_pickup' || this.isPickupIntent(choiceText);
    if (isPickup) {
      return this.switchToPickup(ctx, order);
    }

    // The customer answered with an address instead of pressing "Paket Servis".
    // Park it and continue to the address step: the pin stays the preferred
    // option there, with a one-tap "continue with this address".
    if (!buttonId && message.kind === 'TEXT' && raw) {
      const cls = classifyAddressText(raw);
      if ((cls.kind === 'full' || cls.kind === 'landmark') && !hasAddSignal(raw)) {
        await prisma.order.update({
          where: { id: order.id },
          data: { deliveryType: 'DELIVERY', deliveryAddress: this.joinParked(order.deliveryAddress, raw) },
        });
        return this.proceedToAddressFlow(ctx);
      }
      if (cls.kind === 'directions') {
        await this.appendOrderNote(order, `Teslimat notu: ${raw}`);
        // "kapiya getirin" / "kapiya birakin" is also the delivery choice itself.
        if (this.isDeliveryIntent(text) || foldTr(raw).includes('kapiya')) {
          await prisma.order.update({ where: { id: order.id }, data: { deliveryType: 'DELIVERY' } });
          await this.sendText(ctx, 'Teslimat notunuzu aldım.');
          return this.proceedToAddressFlow(ctx);
        }
        await this.sendText(ctx, 'Teslimat notunuzu aldım.');
        return this.proceedToDeliveryTypeSelection(ctx);
      }
    }

    // A pin sent at this step can only mean Paket Servis (28.11: the pin got
    // "Gel Al veya Paket Servis seçin" and was lost).
    if (message.kind === 'LOCATION' && payload.location?.latitude && payload.location?.longitude) {
      await prisma.order.update({ where: { id: order.id }, data: { deliveryType: 'DELIVERY' } });
      return this.processLocationPin(ctx);
    }

    const isDelivery = buttonId === 'delivery_type_delivery' || this.isDeliveryIntent(choiceText);
    if (isDelivery) {
      // Paket Servis selected. A pickup discount from an earlier Gel Al choice
      // does not carry over to delivery (back from pickup at the payment step).
      const pickupDiscount =
        (order as any).deliveryType === 'PICKUP' && order.discountPercent && Number(order.discountAmount) > 0
          ? Number(order.discountAmount)
          : 0;
      await prisma.order.update({
        where: { id: order.id },
        data: {
          deliveryType: 'DELIVERY',
          ...(pickupDiscount
            ? { discountPercent: null, discountAmount: null, totalPrice: Number(order.totalPrice) + pickupDiscount }
            : {}),
        },
      });
      // Continue to address flow
      return this.proceedToAddressFlow(ctx);
    }

    // Mid-flow cart edit ("bir de kola ekle") — explicit edits only
    if (text) {
      const mid = await this.tryMidFlowAddition(ctx, 'DELIVERY_TYPE_SELECTION');
      if (mid.nextPhase) return mid.nextPhase;
      if (mid.handled) {
        return this.proceedToDeliveryTypeSelection(ctx);
      }
    }

    // Could not understand — re-send buttons
    await whatsappService.sendInteractiveButtons(
      ctx.tenantId,
      ctx.conversationId,
      'Lütfen "Gel Al" veya "Paket Servis" seçeneklerinden birini seçin:',
      [
        { id: 'delivery_type_pickup', title: 'Gel Al' },
        { id: 'delivery_type_delivery', title: 'Paket Servis' },
      ],
    );
    return 'DELIVERY_TYPE_SELECTION';
  }

  /**
   * Check if text indicates pickup intent
   */
  private isPickupIntent(text: string): boolean {
    const pickupKeywords = ['gel al', 'gelal', 'gelip', 'kendim', 'yerinde', 'gel alayim', 'geliyorum', 'gelin al',
      // English
      'pick up', 'pickup', 'pick it up', 'collect', 'take away', 'takeaway', 'come and get', 'come get', 'come by', 'self pick',
      'come and take', 'take it ourselves', 'take it myself', 'passes by', 'pass by'];
    return pickupKeywords.some((kw) => text.includes(kw));
  }

  /**
   * Check if text indicates delivery intent
   */
  private isDeliveryIntent(text: string): boolean {
    const deliveryKeywords = ['paket', 'adrese', 'eve', 'teslimat', 'getirin', 'gonderin', 'kurye',
      // English
      'deliver', 'dlvry', 'dlv', 'bring', 'send it', 'to my'];
    return deliveryKeywords.some((kw) => text.includes(kw));
  }

  private async proceedToAddressFlow(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId } = ctx;

    // A pin the customer already sent for this order (before Onayla, or while
    // the old gate held the chat) is used — never asked again. In production
    // the customer sent it, heard "we will use it at the delivery step", and was
    // then asked for it anyway (High Five, 12.09).
    const pinGeo = await this.getFreshGeoCheck(ctx);
    if (pinGeo?.isWithinServiceArea) {
      await this.sendText(ctx, TEMPLATES.pinReused);
      return this.processGeoResult(ctx, pinGeo);
    }
    if (pinGeo && !pinGeo.isWithinServiceArea) {
      // Same three ways forward as an out-of-area pin at this step.
      return this.sendOutOfAreaOptions(ctx, pinGeo);
    }

    // An address the customer typed earlier is offered back — never asked twice.
    const order = await this.getActiveOrder(ctx);
    const parked: string | null = order?.deliveryAddress || null;

    // Check for saved addresses before requesting location
    if (await this.sendSavedAddressList(ctx, parked)) {
      return 'ADDRESS_SELECTION';
    }

    if (parked) {
      await whatsappService.sendLocationRequest(
        tenantId,
        conversationId,
        TEMPLATES.locationRequestWithParked(parked),
      );
      const tmpl = TEMPLATES.typedAddressContinueButtons;
      await whatsappService.sendInteractiveButtons(tenantId, conversationId, tmpl.body, tmpl.buttons);
      return 'LOCATION_REQUEST';
    }

    await whatsappService.sendLocationRequest(
      tenantId,
      conversationId,
      TEMPLATES.locationRequest,
    );
    return 'LOCATION_REQUEST';
  }

  /**
   * LOCATION_REQUEST: waiting for a location pin — or a written address.
   *
   * The pin is preferred but not mandatory: a customer who does not want to
   * share one continues with a written address that staff verifies. Free text
   * here is classified locally; only an explicit cart edit reaches the NLU.
   * WHY: "Hayalim kent e gidecek", "Yanlis oldu" and "Size cok yakin nasil
   * yani" each added a 2'li Pizza Menu in production, and the only way out of
   * an out-of-area pin was "farkli konum gonderin veya iptal yazin".
   */
  private async handleLocationRequest(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, message, payload } = ctx;

    // Location message received
    if (message.kind === 'LOCATION' && payload.location?.latitude && payload.location?.longitude) {
      return this.processLocationPin(ctx);
    }

    const raw = (message.text || '').trim();
    const text = normalizeTr(raw);
    const buttonId = payload.interactive?.buttonReply?.id;

    // 1. Buttons first: a button reply arrives as TEXT whose text is the title.
    const addAnswer = await this.interceptMidFlowAddAnswer(ctx, 'LOCATION_REQUEST');
    if (addAnswer) return addAnswer;
    if (buttonId === 'oos_pickup' || buttonId === 'delivery_type_pickup') {
      const order = await this.getActiveOrder(ctx);
      if (!order || order.items.length === 0) {
        await this.sendText(ctx, TEMPLATES.orderEmpty);
        return 'IDLE';
      }
      return this.switchToPickup(ctx, order, { fromOutOfArea: buttonId === 'oos_pickup' });
    }
    if (buttonId === 'oos_new_location') {
      await whatsappService.sendLocationRequest(tenantId, conversationId, TEMPLATES.locationRequest);
      return 'LOCATION_REQUEST';
    }
    // "aslında gel al yapalım" / "I'll just come and pick it up": a switch to
    // Gel Al, never an address (it was saved as the address, 28.11 run).
    if (!buttonId && message.kind === 'TEXT' && raw && (await this.typedPickupSwitch(ctx, raw))) {
      const order = await this.getActiveOrder(ctx);
      if (order && order.items.length > 0) return this.switchToPickup(ctx, order);
    }
    if (buttonId === 'oos_type_address' || buttonId === 'use_typed_address') {
      const order = await this.getActiveOrder(ctx);
      if (order?.deliveryAddress) {
        return this.acceptTypedAddress(ctx, order.deliveryAddress, {
          outOfAreaGeo: await this.getFreshOutOfAreaGeo(ctx),
        });
      }
      await this.sendText(ctx, TEMPLATES.typedAddressPrompt);
      return 'LOCATION_REQUEST';
    }

    // 2. Other message kinds
    if (message.kind === 'IMAGE') {
      await this.sendText(ctx, 'Görseli okuyamıyorum. Konumunuzu paylaşabilir ya da açık adresinizi yazabilirsiniz.');
      return 'LOCATION_REQUEST';
    }
    if (message.kind === 'VOICE') {
      const transcribed = await this.transcribeVoice(ctx);
      if (transcribed) {
        const voiceCtx = { ...ctx, message: { ...message, kind: 'TEXT' as const, text: transcribed } };
        return (await this.answerMenuRequest(voiceCtx, 'LOCATION_REQUEST')) ?? this.handleLocationRequest(voiceCtx);
      }
      await this.sendText(ctx, 'Sesli mesajınızı anlayamadım. Konumunuzu paylaşabilir ya da açık adresinizi yazabilirsiniz.');
      return 'LOCATION_REQUEST';
    }
    if (message.kind !== 'TEXT' || !raw) {
      await this.sendText(ctx, TEMPLATES.reminderSendLocation);
      return 'LOCATION_REQUEST';
    }

    // 3. "Yanlis oldu" / "geri al": undo the last cart change — before cancel and any NLU.
    const undone = await this.interceptMidFlowUndo(ctx, 'LOCATION_REQUEST');
    if (undone) return undone;

    // 4. Cancel ("iptal edin", "vazgectim"). Must run before the written-address
    // catch-all below, or "siparisi iptal etmek istiyorum" becomes the address.
    // "konum atmak istemiyorum" is not a cancel.
    if (await this.isStepCancelIntent(ctx, raw)) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    const order = await this.getActiveOrder(ctx);
    if (!order || order.items.length === 0) {
      await this.sendText(ctx, TEMPLATES.orderEmpty);
      return 'IDLE';
    }

    // 5. Explicit switch to pickup. Not isPickupIntent: its 'gelip' also matches
    // directions like "cocuk gelip alacak".
    const folded = foldTr(raw);
    if (['gel al', 'gelal', 'gelip alirim', 'gelip alacagim', 'kendim alirim', 'gel alayim'].some((p) => folded.includes(p))) {
      return this.switchToPickup(ctx, order);
    }

    // 6. Payment question ("IBAN ve odeyecegim miktari yazar misiniz")
    const answered = await this.tryAnswerPaymentQuestion(ctx, raw, 'LOCATION_REQUEST');
    if (answered) return answered;

    // 7. The customer does not want to (or cannot) share a pin
    if (isLocationRefusal(raw)) {
      await this.sendText(ctx, TEMPLATES.typedAddressPrompt);
      return 'LOCATION_REQUEST';
    }

    // 8. Complaint about an out-of-area pin ("size cok yakin nasil yani")
    const oosGeo = await this.getFreshOutOfAreaGeo(ctx);
    const cls = classifyAddressText(raw);
    if (oosGeo && cls.kind === 'none' && isAreaComplaint(raw)) {
      return this.sendOutOfAreaComplaint(ctx, oosGeo);
    }

    // 9. Explicit cart edit ("bir de kola ekle")
    const mid = await this.tryMidFlowAddition(ctx, 'LOCATION_REQUEST');
    if (mid.nextPhase) return mid.nextPhase;
    if (mid.handled) {
      await this.sendText(ctx, TEMPLATES.reminderSendLocation);
      return 'LOCATION_REQUEST';
    }

    // 10. A written address / delivery directions
    if (cls.kind === 'full' || cls.kind === 'landmark') {
      return this.acceptTypedAddress(ctx, raw, { outOfAreaGeo: oosGeo });
    }
    if (cls.kind === 'directions') {
      await this.appendOrderNote(order, `Teslimat notu: ${raw}`);
      await this.sendText(ctx, TEMPLATES.deliveryNoteSaved);
      return 'LOCATION_REQUEST';
    }
    // Everything else that reads like an address. The location request itself
    // invites a written address, so this IS the reply to our question: small-
    // town addresses carry no street keyword ("Kepez 25 kat 2", "Dilaverler
    // koyu 12") and used to get the same reminder forever.
    const askedForAddress = await this.hasAskedForAddress(ctx, order);
    if (cls.kind === 'vague' || (cls.kind === 'none' && this.isPlausibleAddressReply(raw))) {
      const evidence =
        cls.kind === 'none' && (/\d/.test(raw) || cls.hasDetail || foldedWords(raw).length >= 3);
      if (askedForAddress || evidence) {
        return this.acceptTypedAddress(ctx, raw, { outOfAreaGeo: oosGeo });
      }
      // Ask ONCE for the missing detail, but never block: "Bu adresle devam"
      // works as is, and the next reply is accepted (the ask carries the marker).
      await prisma.order.update({
        where: { id: order.id },
        data: { deliveryAddress: this.joinParked(order.deliveryAddress, raw) },
      });
      await whatsappService.sendInteractiveButtons(
        tenantId,
        conversationId,
        TEMPLATES.typedAddressDetailAsk(raw),
        TEMPLATES.typedAddressContinueButtons.buttons,
      );
      return 'LOCATION_REQUEST';
    }

    // 11. Fallback: always offer both ways forward, never "written address not accepted".
    if (oosGeo) {
      return this.sendOutOfAreaOptions(ctx, oosGeo);
    }
    await this.sendText(ctx, TEMPLATES.reminderSendLocation);
    return 'LOCATION_REQUEST';
  }

  /**
   * PAYMENT_METHOD_SELECTION: Buttons sent, waiting for Nakit/Kart selection.
   */
  private async handlePaymentMethodSelection(ctx: FlowContext): Promise<ConversationPhase> {
    const { message, payload } = ctx;
    const raw = (message.text || '').trim();
    const text = normalizeTr(raw);

    // Interactive button reply
    const buttonId = payload.interactive?.buttonReply?.id;

    const addAnswer = await this.interceptMidFlowAddAnswer(ctx, 'PAYMENT_METHOD_SELECTION');
    if (addAnswer) return addAnswer;

    const undone = await this.interceptMidFlowUndo(ctx, 'PAYMENT_METHOD_SELECTION');
    if (undone) return undone;

    // "kapida kart gecer mi?" is a question. It used to submit a CASH order
    // through the 'kapida' cash keyword.
    if (!buttonId) {
      const answered = await this.tryAnswerPaymentQuestion(ctx, raw, 'PAYMENT_METHOD_SELECTION');
      if (answered) return answered;
    }

    // "can you deliver instead?" / "yok ya gel al yapalım": a delivery-type
    // change at the payment step. It used to re-send the payment buttons
    // (28.11 copy-env: 9 scenarios). The choice is re-run at the delivery-type
    // step, which applies it (pickup → payment at the counter, delivery → pin).
    if (!buttonId && message.kind === 'TEXT' && raw) {
      const want = await this.typedDeliveryTypeChange(ctx, raw, paymentChoiceText(raw));
      if (want) {
        await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, 'DELIVERY_TYPE_SELECTION');
        ctx.conversation.phase = 'DELIVERY_TYPE_SELECTION';
        const choice = want === 'PICKUP' ? 'gel al' : 'paket servis';
        const next = await this.handleDeliveryTypeSelection({ ...ctx, message: { ...message, text: choice } });
        // The dispatcher writes the phase only when it differs from the phase
        // the message arrived in (PAYMENT_METHOD_SELECTION): a switch back to
        // the payment step must be written here, or the chat stays at the
        // delivery-type step and "nakit" is refused (TR-008, TR-059, TR-107).
        await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, next);
        return next;
      }
    }

    // The typed choice: only what follows the last "no" word ("nakit istemiyorum"
    // placed a CASH order, "nakit değil kartla" too), and never 'kart' of "menü
    // kartı" (it started an online card payment). Same rule as SuperPersonel.
    const choiceText = paymentChoiceText(raw);

    // "kart kapida" / "kart kasada" is card at the door, not cash.
    if (
      buttonId === 'pay_card_door' ||
      (!buttonId && this.matchesKeyword(choiceText, CARD_KEYWORDS) && this.matchesKeyword(choiceText, ['kapida', 'kasada', 'door', 'on delivery', 'on arrival']))
    ) {
      return this.handleCardDoorPayment(ctx);
    }

    // The answer to "Kartla kapıda mı, online mı?" (review 29.11): a bare place
    // word ("kapıda", "kapıda olsun", "at the door") is the CARD at the door —
    // it used to hit the cash keyword "kapıda" and submit a CASH order.
    if (
      !buttonId &&
      this.flowMetaValue(ctx, 'cardWhereAsked') === ctx.conversation.activeOrderId &&
      this.matchesKeyword(choiceText, ['kapida', 'kasada', 'door', 'counter', 'kapiya']) &&
      !this.matchesKeyword(choiceText, ['nakit', 'cash'])
    ) {
      return this.handleCardDoorPayment(ctx);
    }

    if (buttonId === 'pay_cash' || this.matchesKeyword(choiceText, CASH_KEYWORDS)) {
      return this.handleCashPayment(ctx);
    }

    // Online payment already failed for this order and the customer was told
    // "pay cash or card at the door / counter": a typed "kart" is that card,
    // not another online attempt (an explicit "online" still retries).
    if (
      !buttonId &&
      this.matchesKeyword(choiceText, CARD_KEYWORDS) &&
      !/\b(online|link|internet)/.test(choiceText) &&
      this.onlinePaymentMarkedUnavailable(ctx, ctx.conversation.activeOrderId)
    ) {
      return this.handleCardDoorPayment(ctx);
    }

    // A bare "kart" / "card" (owner default 29.11, holdout: 13 of 55 faults): most
    // customers mean card AT THE DOOR / COUNTER, but it started an online link.
    // Online payment not set up → it is the card at the door; set up → ONE
    // question with two buttons; asked already for this order → card at the door.
    // "kapıda değil kartla" / "not at the door" refuses the door: that is the online card.
    const doorRefused = /\b(kapida|kasada|door|counter)\s+(degil|olmasin|istemiyorum)|\bnot\s+(at\s+the\s+)?(door|counter)/.test(deaccentTr(raw));
    if (
      !buttonId &&
      !doorRefused &&
      this.matchesKeyword(choiceText, CARD_KEYWORDS) &&
      !/\b(online|link|internet|internetten)/.test(choiceText)
    ) {
      const orderId = ctx.conversation.activeOrderId;
      if (!(await this.onlinePaymentConfigured(ctx.tenantId)) || this.flowMetaValue(ctx, 'cardWhereAsked') === orderId) {
        return this.handleCardDoorPayment(ctx);
      }
      await this.writeFlowMeta(ctx.conversationId, { cardWhereAsked: orderId ?? undefined });
      const order = await this.getActiveOrder(ctx);
      const q = order?.deliveryType === 'PICKUP' ? TEMPLATES.cardWhereQuestionPickup : TEMPLATES.cardWhereQuestion;
      await whatsappService.sendInteractiveButtons(ctx.tenantId, ctx.conversationId, q.body, q.buttons);
      return 'PAYMENT_METHOD_SELECTION';
    }

    if (buttonId === 'pay_card_online' || buttonId === 'pay_card' || this.matchesKeyword(choiceText, CARD_KEYWORDS)) {
      return this.handleCardPayment(ctx);
    }

    // A misspelt cash ("cahs", "nkt"): after every real choice, short texts only
    if (!buttonId && misspeltPaymentChoice(choiceText) === 'CASH') {
      return this.handleCashPayment(ctx);
    }

    // Cancel: short phrases plus everyday "iptal edin" / "vazgectim"
    if (await this.isStepCancelIntent(ctx, raw)) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    // Mid-flow cart edit before paying — explicit edits only
    if (text) {
      const mid = await this.tryMidFlowAddition(ctx, 'PAYMENT_METHOD_SELECTION');
      if (mid.nextPhase) return mid.nextPhase;
      if (mid.handled) {
        await this.sendPaymentButtons(ctx);
        return 'PAYMENT_METHOD_SELECTION';
      }
    }

    // Re-send payment buttons
    await this.sendPaymentButtons(ctx);
    return 'PAYMENT_METHOD_SELECTION';
  }

  /**
   * PAYMENT_PENDING: Waiting for iyzico callback or user action.
   * Adim 11: Odeme zaman asimi kontrolu eklendi
   */
  private async handlePaymentPending(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, message, conversation } = ctx;
    const text = normalizeTr(message.text || '');

    const answered = await this.tryAnswerPaymentQuestion(ctx, message.text || '', 'PAYMENT_PENDING');
    if (answered) return answered;

    // Same reading as the payment step (review 29.11): only what follows the
    // last "no" chooses ("nakit değil kartla" is no cash), and card + a place
    // word is the card at the door ("kapıda kartla öderim" was CASH here).
    const choice = paymentChoiceText(message.text || '');
    if (this.matchesKeyword(choice, CARD_KEYWORDS) && this.matchesKeyword(choice, ['kapida', 'kasada', 'door', 'on delivery', 'on arrival'])) {
      return this.handleCardDoorPayment(ctx);
    }

    // Switch to cash
    if (this.matchesKeyword(choice, CASH_KEYWORDS)) {
      return this.handleCashPayment(ctx);
    }

    // Retry card payment
    if (this.matchesKeyword(choice, CARD_KEYWORDS)) {
      return this.handleCardPayment(ctx);
    }

    // Cancel: short phrases plus everyday "iptal edin" / "vazgectim"
    if (await this.isStepCancelIntent(ctx, message.text || '')) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    // Check for payment link and timeout
    const pendingPayment = conversation.activeOrderId
      ? await orderPaymentService.getPendingPayment(tenantId, conversation.activeOrderId)
      : null;

    if (pendingPayment?.checkoutFormUrl) {
      // Adim 11: Odeme linki suresi dolmus mu kontrol et
      if (this.isPaymentLinkExpired(pendingPayment)) {
        // Odeme linki suresi dolmus - tekrar secim yap
        await this.sendText(ctx, TEMPLATES.paymentLinkExpired);
        await this.sendPaymentButtons(ctx);
        return 'PAYMENT_METHOD_SELECTION';
      }

      await this.sendText(ctx, TEMPLATES.reminderPayment(pendingPayment.checkoutFormUrl));
    } else {
      await this.sendPaymentButtons(ctx);
      return 'PAYMENT_METHOD_SELECTION';
    }

    return 'PAYMENT_PENDING';
  }

  /** A checkout link older than PAYMENT_LINK_EXPIRY_MS (30 min) is no longer usable. */
  private isPaymentLinkExpired(pending: { createdAt?: Date | string | null }): boolean {
    const createdAt = pending.createdAt ? new Date(pending.createdAt).getTime() : 0;
    return !!createdAt && Date.now() - createdAt > PAYMENT_LINK_EXPIRY_MS;
  }

  /**
   * ORDER_CONFIRMED: Order done. New message starts fresh.
   */
  private async handleOrderConfirmed(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation, message, payload } = ctx;
    const subState = conversation.flowSubState;

    // Handle survey sub-states
    if (subState === 'SURVEY_RATING') {
      return this.handleSurveyRating(ctx);
    }
    if (subState === 'SURVEY_COMMENT') {
      return this.handleSurveyComment(ctx);
    }
    if (subState === 'BROADCAST_OPT_IN_ASKED') {
      return this.handleBroadcastOptInResponse(ctx);
    }

    // Payment change pending: customer sent a payment link, waiting for iyzico callback
    if (subState === 'PAYMENT_CHANGE_PENDING') {
      const text = normalizeTr(message.text || '');
      // Cancel payment change — revert to cash
      if (this.matchesCancelKeyword(text) || this.matchesKeyword(text, CASH_KEYWORDS)) {
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: null },
        });
        await this.sendText(ctx, 'Online ödeme iptal edildi. Mevcut ödeme yönteminiz geçerlidir.');
        return 'ORDER_CONFIRMED';
      }
      // Remind about payment link
      const orderId = conversation.activeOrderId;
      if (orderId) {
        const pendingPayment = await orderPaymentService.getPendingPayment(tenantId, orderId);
        if (pendingPayment?.checkoutFormUrl) {
          await this.sendText(ctx, TEMPLATES.reminderPayment(pendingPayment.checkoutFormUrl));
          return 'ORDER_CONFIRMED';
        }
      }
      // No pending payment found — clear sub-state
      await prisma.conversation.update({
        where: { id: conversationId },
        data: { flowSubState: null },
      });
    }

    const text = normalizeTr(message.text || '');

    // If customer tries to cancel — check order status first
    // Customer cancels a placed order from the chat (owner decision 28.11):
    // still waiting for the restaurant AND not yet sent to the POS → the
    // panel's reject path (refund for a card payment + customer notice);
    // already at the POS or being prepared → never from here, call the
    // restaurant. It used to set CANCELLED directly (no refund, no POS).
    // The payment step clears activeOrderId, so the order is also found by
    // conversation.
    const cancelled = text ? await this.tryCancelPlacedOrder(ctx) : null;
    if (cancelled) return cancelled;

    // Otherwise reset to IDLE and process as new order / greeting
    await inboxService.updateConversationPhase(tenantId, conversationId, 'IDLE', null);
    ctx.conversation.phase = 'IDLE';
    return this.handleIdle(ctx);
  }

  /**
   * Handle survey rating response (1-5 stars)
   */
  private async handleSurveyRating(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation, payload } = ctx;
    const text = normalizeTr(ctx.message.text || '');
    const buttonId = payload.interactive?.buttonReply?.id;

    // Parse rating from button or text
    let rating: number | null = null;

    if (buttonId?.startsWith('survey_')) {
      rating = parseInt(buttonId.replace('survey_', ''), 10);
    } else if (text) {
      // Try to parse number from text (1-5)
      const num = parseInt(text, 10);
      if (num >= 1 && num <= 5) {
        rating = num;
      }
    }

    if (!rating) {
      // Unrecognized — remind
      await this.sendText(ctx, 'Lütfen 1-5 arası bir puan verin veya butonlardan seçim yapın.');
      return 'ORDER_CONFIRMED';
    }

    // Parse survey metadata
    let surveyMeta: any = {};
    try {
      surveyMeta = JSON.parse(conversation.flowMetadata || '{}');
    } catch { /* ignore */ }

    // Create survey record
    const survey = await surveyService.createSurvey(
      tenantId,
      conversationId,
      surveyMeta.surveyOrderId || '',
      conversation.customerPhone,
      conversation.customerName,
      rating,
    );

    if (rating <= 2) {
      // Bad rating — ask for comment
      await prisma.conversation.update({
        where: { id: conversationId },
        data: {
          flowSubState: 'SURVEY_COMMENT',
          flowMetadata: JSON.stringify({ ...surveyMeta, surveyId: survey.id }),
        },
      });
      await this.sendText(ctx, TEMPLATES.surveyAskComment);
      return 'ORDER_CONFIRMED';
    }

    // Good/neutral rating — thank and maybe ask broadcast opt-in
    if (rating >= 4) {
      await this.sendText(ctx, TEMPLATES.surveyThanksGood);
    } else {
      await this.sendText(ctx, TEMPLATES.surveyThanksNeutral);
    }

    return this.tryAskBroadcastOptIn(ctx);
  }

  /**
   * Handle survey comment (free text after bad rating)
   */
  private async handleSurveyComment(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation } = ctx;
    const text = (ctx.message.text || '').trim();

    if (!text) {
      await this.sendText(ctx, 'Lütfen yazılı mesaj gönderin.');
      return 'ORDER_CONFIRMED';
    }

    // Parse survey metadata
    let surveyMeta: any = {};
    try {
      surveyMeta = JSON.parse(conversation.flowMetadata || '{}');
    } catch { /* ignore */ }

    // Save comment
    if (surveyMeta.surveyId) {
      await surveyService.addComment(surveyMeta.surveyId, text);
    }

    // Thank and maybe ask broadcast opt-in
    await this.sendText(ctx, TEMPLATES.surveyThanksBad);

    return this.tryAskBroadcastOptIn(ctx);
  }

  // ==================== BROADCAST OPT-IN ====================

  /**
   * After survey completes, ask for broadcast opt-in if eligible.
   * If not eligible, just clear sub-state and stay in ORDER_CONFIRMED.
   */
  private async tryAskBroadcastOptIn(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation } = ctx;

    try {
      const { broadcastService } = await import('./broadcast.service');
      const shouldAsk = await broadcastService.askOptIn(
        tenantId, conversationId, conversation.customerPhone,
      );

      if (shouldAsk) {
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: 'BROADCAST_OPT_IN_ASKED', flowMetadata: null },
        });

        await whatsappService.sendInteractiveButtons(
          tenantId,
          conversationId,
          TEMPLATES.broadcastOptInAsk,
          TEMPLATES.broadcastOptInButtons.buttons,
        );
        return 'ORDER_CONFIRMED';
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to ask broadcast opt-in');
    }

    // Clear sub-state
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { flowSubState: null, flowMetadata: null },
    });
    return 'ORDER_CONFIRMED';
  }

  private async handleBroadcastOptInResponse(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation, payload } = ctx;
    const text = normalizeTr(ctx.message.text || '');
    const buttonId = payload.interactive?.buttonReply?.id;

    // Campaign consent is a legal record: the "Evet, istiyorum" button or a
    // plain typed yes ("evet", "isterim", "kabul ediyorum") — never the loose
    // CONFIRM list, which (folded) took "Süper, teşekkürler", "yemekler çok
    // güzeldi" or "iyi günler" right after the survey as consent. A no wins
    // over a yes ("süper ama istemiyorum" is an opt-out); a pressed button
    // decides alone.
    // A plain "hayır" / "yok sağol" is an opt-out too (it got the reminder).
    const rejected = buttonId
      ? buttonId === 'broadcast_no'
      : this.matchesCancelKeyword(text) || isExplicitRefusalReply(ctx.message.text || '');
    const accepted = buttonId
      ? buttonId === 'broadcast_yes'
      : !rejected && isExplicitConsentReply(ctx.message.text || '');

    if (accepted || rejected) {
      try {
        const { broadcastService } = await import('./broadcast.service');
        await broadcastService.handleOptInResponse(tenantId, conversation.customerPhone, accepted);
      } catch (err) {
        logger.warn({ err }, 'Broadcast opt-in response failed');
      }

      if (accepted) {
        await this.sendText(ctx, TEMPLATES.broadcastOptInConfirmed);
      } else {
        await this.sendText(ctx, TEMPLATES.broadcastOptOutConfirmed);
      }

      await prisma.conversation.update({
        where: { id: conversationId },
        data: { flowSubState: null, flowMetadata: null },
      });
      return 'ORDER_CONFIRMED';
    }

    // Unrecognized response — remind
    await this.sendText(ctx, 'Lütfen butonlardan birini seçin.');
    return 'ORDER_CONFIRMED';
  }

  /**
   * AGENT_HANDOFF: Agent handoff state. Allow user to restart by sending a new message.
   * In a real scenario an agent would resolve this; for chatbot testing we auto-recover.
   */
  private async handleAgentHandoff(ctx: FlowContext): Promise<ConversationPhase> {
    const text = normalizeTr(ctx.message.text || '');

    // Any text message resets to IDLE and gets processed as a new interaction
    if (ctx.message.kind === 'TEXT' && text) {
      logger.info(
        { tenantId: ctx.tenantId, conversationId: ctx.conversationId },
        'Recovering from AGENT_HANDOFF - resetting to IDLE',
      );
      // Reset phase to IDLE first
      await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, 'IDLE', null);
      ctx.conversation.phase = 'IDLE';
      // Process the message as if we're in IDLE
      return this.handleIdle(ctx);
    }

    return 'AGENT_HANDOFF';
  }

  // ==================== PAYMENT HELPERS ====================

  private async handleCashPayment(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation } = ctx;
    const orderId = conversation.activeOrderId;

    if (!orderId) {
      await this.sendText(ctx, TEMPLATES.orderEmpty);
      return 'IDLE';
    }

    // Check if pickup order for correct payment location text
    const order = await this.getActiveOrder(ctx);
    const isPickup = order?.deliveryType === 'PICKUP';

    // Record cash payment
    await orderPaymentService.recordCashPayment(tenantId, orderId, conversationId);

    // Move to PENDING_CONFIRMATION (waiting for restaurant approval)
    const pendingOrder = await orderService.setPendingConfirmation(tenantId, orderId, {
      paymentMethod: 'CASH',
    });

    const locationText = isPickup ? 'Kasada nakit' : 'Kapıda nakit';
    await this.sendText(
      ctx,
      `*Siparişiniz alındı!*\n\n` +
      `Sipariş No: #${pendingOrder.orderNumber || 0}\n` +
      this.orderAmountLines(Number(pendingOrder.totalPrice), order) +
      `Ödeme: ${locationText}\n` +
      `Restoran onayınız bekleniyor...`,
    );
    await inboxService.updateConversationPhase(tenantId, conversationId, 'ORDER_CONFIRMED', null);
    return 'ORDER_CONFIRMED';
  }

  private async handleCardDoorPayment(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation } = ctx;
    const orderId = conversation.activeOrderId;

    if (!orderId) {
      await this.sendText(ctx, TEMPLATES.orderEmpty);
      return 'IDLE';
    }

    // Check if pickup order for correct payment location text
    const order = await this.getActiveOrder(ctx);
    const isPickup = order?.deliveryType === 'PICKUP';

    // Record as cash-like payment (no online processing needed)
    await orderPaymentService.recordCashPayment(tenantId, orderId, conversationId);

    const pendingOrder = await orderService.setPendingConfirmation(tenantId, orderId, {
      paymentMethod: 'CREDIT_CARD',
    });

    const locationText = isPickup ? 'Kasada kredi kartı' : 'Kapıda kredi kartı';
    await this.sendText(
      ctx,
      `*Siparişiniz alındı!*\n\n` +
      `Sipariş No: #${pendingOrder.orderNumber || 0}\n` +
      this.orderAmountLines(Number(pendingOrder.totalPrice), order) +
      `Ödeme: ${locationText}\n` +
      `Restoran onayınız bekleniyor...`,
    );
    await inboxService.updateConversationPhase(tenantId, conversationId, 'ORDER_CONFIRMED', null);
    return 'ORDER_CONFIRMED';
  }

  private async handleCardPayment(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation } = ctx;
    const orderId = conversation.activeOrderId;

    if (!orderId) {
      await this.sendText(ctx, TEMPLATES.orderEmpty);
      return 'IDLE';
    }

    try {
      const payment = await orderPaymentService.initiateCardPayment(
        tenantId,
        orderId,
        conversationId,
        conversation.customerPhone,
      );

      if (payment.checkoutFormUrl) {
        if (this.onlinePaymentMarkedUnavailable(ctx, orderId)) {
          await this.writeFlowMeta(conversationId, { onlinePaymentUnavailable: undefined }).catch(() => undefined);
        }
        await this.sendText(ctx, TEMPLATES.paymentLinkSent(payment.checkoutFormUrl));
        return 'PAYMENT_PENDING';
      }
      logger.error({ tenantId, orderId }, 'Payment link missing from the iyzico checkout response');
    } catch (error) {
      // The reason (e.g. "iyzico is not configured for this tenant, enter the
      // keys in Settings") is for the log and the staff, never the customer.
      const errMsg = error instanceof Error ? error.message : String(error);
      logger.error({ error: errMsg, tenantId, orderId }, 'Failed to create payment link');
    }

    return this.offerPaymentWithoutOnline(ctx, orderId);
  }

  /**
   * «Sipariş tutarı» of the "Siparişiniz alındı" message; with a told courier
   * fee on a delivery (review 29.11) also «Teslimat ücreti» and «Genel toplam»
   * — the customer hears what the courier will collect. Pickup or no fee: the
   * amount line only (unchanged).
   */
  private orderAmountLines(total: number, order: { deliveryType?: string | null; deliveryFee?: unknown } | null): string {
    const fee = order && order.deliveryType !== 'PICKUP' && order.deliveryFee != null ? Number(order.deliveryFee) : 0;
    let lines = `Sipariş tutarı: ${total.toFixed(2)} TL\n`;
    if (Number.isFinite(fee) && fee > 0) {
      lines += `Teslimat ücreti: ${fee.toFixed(2)} TL\n` + `Genel toplam: ${(total + fee).toFixed(2)} TL\n`;
    }
    return lines;
  }

  /**
   * The courier fee the customer was just told is kept on the order and sent
   * to the POS (29.11): without it OtOrder applies its own default fee and the
   * kitchen / courier total differs from what the bot said. Never blocks.
   */
  private async recordToldDeliveryFee(orderId: string | null | undefined, fee: number | null | undefined): Promise<void> {
    if (!orderId || fee == null || !Number.isFinite(Number(fee)) || Number(fee) < 0) return;
    await prisma.order
      .update({ where: { id: orderId }, data: { deliveryFee: Number(fee) } })
      .catch((error) => logger.warn({ error, orderId }, 'Told delivery fee not recorded'));
  }

  /** Online card payment is set up for the tenant (iyzico keys present). */
  private async onlinePaymentConfigured(tenantId: string): Promise<boolean> {
    const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { iyzicoApiKey: true, iyzicoSecretKey: true } });
    return !!(t?.iyzicoApiKey && t?.iyzicoSecretKey);
  }

  /** One flowMetadata value (turn-start snapshot). */
  private flowMetaValue(ctx: FlowContext, key: string): unknown {
    try {
      return JSON.parse(ctx.conversation.flowMetadata || '{}')?.[key];
    } catch {
      return undefined;
    }
  }

  /** This order's online card link already failed in this conversation (flowMetadata, turn-start snapshot). */
  private onlinePaymentMarkedUnavailable(ctx: FlowContext, orderId: string | null | undefined): boolean {
    if (!orderId) return false;
    try {
      const meta = JSON.parse(ctx.conversation.flowMetadata || '{}');
      return !!meta && meta.onlinePaymentUnavailable === orderId;
    } catch {
      return false;
    }
  }

  /**
   * The online card link could not be created (iyzico not set up, or an iyzico
   * error). The customer gets a plain "online payment is off" and the payment
   * choice again without the online button; the staff get one short notice per
   * order (no customer name / phone). The order stays at the payment step.
   */
  private async offerPaymentWithoutOnline(ctx: FlowContext, orderId: string): Promise<ConversationPhase> {
    const { tenantId, conversationId } = ctx;
    const order = await this.getActiveOrder(ctx);
    const isPickup = order?.deliveryType === 'PICKUP';

    if (!this.onlinePaymentMarkedUnavailable(ctx, orderId)) {
      await this.writeFlowMeta(conversationId, { onlinePaymentUnavailable: orderId }).catch((error) =>
        logger.warn({ error, tenantId, conversationId }, 'Could not record the online payment failure'),
      );
      const label = order?.orderNumber ? `#${order.orderNumber}` : `#${orderId.slice(-8)} (taslak)`;
      try {
        await orderService.notifyStaff(
          tenantId,
          `Online ödeme bağlantısı oluşturulamadı (iyzico ayarı eksik ya da hata) — sipariş ${label}`,
          `Online ödeme hatası ${label}`,
        );
      } catch (error) {
        logger.warn({ error, tenantId, orderId }, 'Online payment failure staff notice failed');
      }
    }

    await this.sendText(ctx, isPickup ? TEMPLATES.onlinePaymentUnavailablePickup : TEMPLATES.onlinePaymentUnavailable);
    await this.sendPaymentButtons(ctx, { online: false });
    return 'PAYMENT_METHOD_SELECTION';
  }

  // ==================== ADDRESS COLLECTION (Adim 4b) ====================

  /**
   * ADDRESS_COLLECTION: Customer types their delivery address, then confirms.
   * Sub-state: if Order.deliveryAddress is null → waiting for address text,
   *            if set → waiting for confirmation (evet/hayir).
   */
  private async handleAddressCollection(ctx: FlowContext): Promise<ConversationPhase> {
    const { message, payload } = ctx;
    const raw = (message.text || '').trim();
    const text = normalizeTr(raw);
    const buttonId = payload.interactive?.buttonReply?.id;

    // Cancel at any point: a typed address such as "Silahtar Sok. No 4" used to
    // cancel the order via the 'sil' keyword, and "iptal edin" was later saved
    // as the address — isStepCancelIntent handles both.
    if (text && (await this.isStepCancelIntent(ctx, raw))) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    const order = await this.getActiveOrder(ctx);
    if (!order) {
      await this.sendText(ctx, TEMPLATES.orderEmpty);
      return 'IDLE';
    }

    if (!buttonId && message.kind === 'TEXT' && raw && (await this.typedPickupSwitch(ctx, raw))) {
      return this.switchToPickup(ctx, order);
    }

    // Must run before the address capture below, or the question becomes the address.
    const answered = await this.tryAnswerPaymentQuestion(ctx, raw, 'ADDRESS_COLLECTION');
    if (answered) return answered;

    // A pin at this step: the geo check wins over a written-address flag.
    if (message.kind === 'LOCATION' && payload.location?.latitude && payload.location?.longitude) {
      if (this.isTypedAddressOrder(order)) {
        await prisma.order.update({
          where: { id: order.id },
          data: { notes: this.stripTypedAddressNote(order.notes) },
        });
      }
      return this.processLocationPin(ctx);
    }

    if (!order.deliveryAddress) {
      // --- Sub-state: waiting for address text ---
      if (message.kind !== 'TEXT' || !text) {
        await this.sendText(ctx, 'Lütfen teslimat adresinizi metin olarak yazın.');
        return 'ADDRESS_COLLECTION';
      }
      if (isUndoLastChangeIntent(raw) === 'undo') {
        const undone = await this.handleMidFlowUndo(ctx, 'ADDRESS_COLLECTION', 'undo');
        if (undone) return undone;
      }
      if (classifyAddressText(raw).kind === 'directions') {
        await this.appendOrderNote(order, `Teslimat notu: ${raw}`);
        await this.sendText(ctx, `Teslimat notunuzu aldım.\n\n${TEMPLATES.addressRequest}`);
        return 'ADDRESS_COLLECTION';
      }
      // "tamam yaziyorum", "bir saniye", a question: the address is still coming.
      if (!this.isPlausibleAddressReply(raw)) {
        await this.sendText(ctx, TEMPLATES.addressRequest);
        return 'ADDRESS_COLLECTION';
      }
      const address = raw.substring(0, 400);
      await prisma.order.update({
        where: { id: order.id },
        data: { deliveryAddress: address },
      });

      // Ask for confirmation with buttons
      await this.sendText(ctx, TEMPLATES.addressConfirmation(address));
      const tmpl = TEMPLATES.addressConfirmButtons;
      await whatsappService.sendInteractiveButtons(
        ctx.tenantId, ctx.conversationId, tmpl.body, tmpl.buttons,
      );
      return 'ADDRESS_COLLECTION';
    } else {
      // --- Sub-state: waiting for confirmation (button or text) ---
      // Not the loose keyword match: "tamam ama daire 5" is a correction. But
      // "tamam dogru", "adres dogru", "Tamamdir" are a yes — isConfirmIntent alone
      // (only 'i' folded) missed them and the free-text branch below appended
      // "tamam dogru" to the address.
      // A "no" first, and never a yes with a "no" word: 'dogru' is a strong
      // confirm word, so "hayır doğru değil" / "doğru değil" kept the address.
      // Never a yes that is itself an address: "Süper sitesi 5", "Doğru sokak
      // 12" (a strong word + at most 3 words) confirmed the OLD address.
      const typedReject = !buttonId && isAddressRejectReply(raw);
      if (
        buttonId === 'address_confirm' ||
        (!buttonId &&
          !typedReject &&
          !hasNegation(raw) &&
          !/\d/.test(raw) &&
          classifyAddressText(raw).kind === 'none' &&
          (this.isConfirmIntent(deaccentTr(raw)) || isAddressConfirmReply(raw)))
      ) {
        if (this.isTypedAddressOrder(order)) {
          // A written address has no coordinates/store, which a SavedAddress
          // requires — skip the save prompt and go straight to payment.
          await prisma.conversation.update({
            where: { id: ctx.conversationId },
            data: { flowSubState: null },
          });
          await this.sendText(ctx, 'Adresinizi aldık. Şimdi ödeme yöntemini seçelim.');
          await this.sendPaymentButtons(ctx);
          return 'PAYMENT_METHOD_SELECTION';
        }
        // Address confirmed → ask if they want to save it
        await prisma.conversation.update({
          where: { id: ctx.conversationId },
          data: { flowSubState: 'WAITING_SAVE_CONFIRM' },
        });
        const saveTmpl = TEMPLATES.askSaveAddressButtons;
        await whatsappService.sendInteractiveButtons(
          ctx.tenantId, ctx.conversationId, saveTmpl.body, saveTmpl.buttons,
        );
        return 'ADDRESS_SAVE_PROMPT';
      }

      if (
        buttonId === 'address_retry' ||
        this.matchesKeyword(text, EDIT_KEYWORDS) ||
        typedReject
      ) {
        // User wants to re-enter address ("hayir", "dogru degil", "yanlis adres")
        await prisma.order.update({
          where: { id: order.id },
          data: { deliveryAddress: null },
        });
        await this.sendText(ctx, TEMPLATES.addressRetry);
        return 'ADDRESS_COLLECTION';
      }

      // Free text while the confirmation buttons are open: a delivery note, an
      // undo, or more address detail ("B blok daire 4") — never ignored.
      if (message.kind === 'TEXT' && raw && !buttonId && !textHasQuestionSignal(raw)) {
        if (isUndoLastChangeIntent(raw) === 'undo') {
          const undone = await this.handleMidFlowUndo(ctx, 'ADDRESS_COLLECTION', 'undo');
          if (undone) return undone;
        }
        const tmpl = TEMPLATES.addressConfirmButtons;
        if (classifyAddressText(raw).kind === 'directions') {
          await this.appendOrderNote(order, `Teslimat notu: ${raw}`);
          await this.sendText(ctx, 'Teslimat notunuzu aldım.');
          await whatsappService.sendInteractiveButtons(ctx.tenantId, ctx.conversationId, tmpl.body, tmpl.buttons);
          return 'ADDRESS_COLLECTION';
        }
        // Only real detail extends the address: a number, a street / site /
        // block word, or a longer description. A stored non-address reply
        // ("tamam yaziyorum") is replaced instead of extended. The leading
        // yes / but words are not address ("evet ama daire 5" → "daire 5"), and
        // a complete new address ("Güzelyalı mah 12. sok no 5") replaces the
        // old one instead of being glued to it. Same rule as SuperPersonel.
        const detail = stripAddressAck(raw);
        const detailCls = classifyAddressText(detail);
        const hasDetail =
          /\d/.test(detail) || detailCls.kind !== 'none' || detailCls.hasDetail || foldedWords(detail).length >= 3;
        if (detail && hasDetail && !this.isChatter(detail) && !isAddressWaitReply(detail)) {
          const base = this.isPlausibleAddressReply(order.deliveryAddress || '') ? order.deliveryAddress : null;
          const updated = isStandaloneAddress(detail) ? detail.substring(0, 400) : this.joinParked(base, detail);
          await prisma.order.update({ where: { id: order.id }, data: { deliveryAddress: updated } });
          await this.sendText(ctx, TEMPLATES.addressConfirmation(updated));
          await whatsappService.sendInteractiveButtons(ctx.tenantId, ctx.conversationId, tmpl.body, tmpl.buttons);
          return 'ADDRESS_COLLECTION';
        }
      }

      // Unrecognized → re-send buttons
      const tmpl = TEMPLATES.addressConfirmButtons;
      await whatsappService.sendInteractiveButtons(
        ctx.tenantId, ctx.conversationId, tmpl.body, tmpl.buttons,
      );
      return 'ADDRESS_COLLECTION';
    }
  }

  // ==================== ADDRESS SELECTION ====================

  /**
   * ADDRESS_SELECTION: Saved addresses list shown, waiting for selection.
   */
  private async handleAddressSelection(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, message, payload } = ctx;
    const raw = (message.text || '').trim();
    const text = normalizeTr(raw);

    // Handle list reply (interactive)
    const listReplyId = payload.interactive?.listReply?.id;

    const addAnswer = await this.interceptMidFlowAddAnswer(ctx, 'ADDRESS_SELECTION');
    if (addAnswer) return addAnswer;

    const undone = await this.interceptMidFlowUndo(ctx, 'ADDRESS_SELECTION');
    if (undone) return undone;

    // Cancel: short phrases plus everyday "iptal edin" / "vazgectim"
    if (await this.isStepCancelIntent(ctx, raw)) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }

    const answered = await this.tryAnswerPaymentQuestion(ctx, raw, 'ADDRESS_SELECTION');
    if (answered) return answered;

    if (listReplyId === 'use_parked_address') {
      const order = await this.getActiveOrder(ctx);
      if (order?.deliveryAddress) {
        return this.acceptTypedAddress(ctx, order.deliveryAddress);
      }
      await whatsappService.sendLocationRequest(tenantId, conversationId, TEMPLATES.locationRequest);
      return 'LOCATION_REQUEST';
    }

    if (listReplyId === 'new_address') {
      // User wants to enter a new address
      await whatsappService.sendLocationRequest(
        tenantId,
        conversationId,
        TEMPLATES.locationRequest,
      );
      return 'LOCATION_REQUEST';
    }

    if (listReplyId?.startsWith('saved_addr_')) {
      const addressId = listReplyId.replace('saved_addr_', '');
      const savedAddr = await savedAddressService.getById(tenantId, addressId);

      if (!savedAddr) {
        await this.sendText(ctx, TEMPLATES.savedAddressInvalid);
        await whatsappService.sendLocationRequest(tenantId, conversationId, TEMPLATES.locationRequest);
        return 'LOCATION_REQUEST';
      }

      // Re-validate geo: store might be closed or out of range now
      const geoResult = await geoService.checkServiceArea(tenantId, {
        lat: savedAddr.lat,
        lng: savedAddr.lng,
      });
      await inboxService.updateConversationGeoCheck(tenantId, conversationId, geoResult, {
        lat: savedAddr.lat,
        lng: savedAddr.lng,
      });

      if (!geoResult.isWithinServiceArea) {
        // Same ways forward as an out-of-area pin (Gel Al / another pin / written address)
        return this.sendOutOfAreaOptions(ctx, geoResult, TEMPLATES.savedAddressOutOfArea(savedAddr.name));
      }

      // Check minimum basket
      const order = await this.getActiveOrder(ctx);
      if (order && geoResult.deliveryRule) {
        const orderTotal = Number(order.totalPrice);
        const minBasket = Number(geoResult.deliveryRule.minBasket);
        if (orderTotal < minBasket) {
          await this.sendText(ctx, TEMPLATES.locationMinBasketNotMet(minBasket, orderTotal));
          return 'ORDER_COLLECTING';
        }
      }

      // Set delivery address and store on order
      if (order) {
        await prisma.order.update({
          where: { id: order.id },
          data: {
            deliveryAddress: savedAddr.address,
            storeId: geoResult.nearestStore?.id || savedAddr.storeId,
            notes: this.stripTypedAddressNote(order.notes),
          },
        });
      }

      const storeName = geoResult.nearestStore?.name || 'En yakın şube';
      const deliveryFee = geoResult.deliveryRule ? Number(geoResult.deliveryRule.deliveryFee) : 0;
      await this.recordToldDeliveryFee(order?.id, deliveryFee);
      await this.sendText(ctx, TEMPLATES.locationConfirmed(storeName, deliveryFee, geoResult.distance));

      // Skip address collection — go straight to payment
      await this.sendPaymentButtons(ctx);
      return 'PAYMENT_METHOD_SELECTION';
    }

    if (message.kind === 'TEXT' && raw && !listReplyId) {
      if (isLocationRefusal(raw)) {
        await this.sendText(ctx, TEMPLATES.typedAddressPrompt);
        return 'LOCATION_REQUEST';
      }

      const cls = classifyAddressText(raw);

      // Text fallback — might be typing "yeni" etc.
      if (text.includes('yeni') && cls.kind === 'none') {
        await whatsappService.sendLocationRequest(tenantId, conversationId, TEMPLATES.locationRequest);
        return 'LOCATION_REQUEST';
      }

      // Mid-flow cart edit while picking an address — explicit edits only
      const mid = await this.tryMidFlowAddition(ctx, 'ADDRESS_SELECTION');
      if (mid.nextPhase) return mid.nextPhase;
      if (mid.handled) {
        return this.proceedToAddressFlow(ctx);
      }

      if (cls.kind === 'full' || cls.kind === 'landmark') {
        return this.acceptTypedAddress(ctx, raw);
      }
    }

    // Unrecognized — resend list
    const current = await this.getActiveOrder(ctx);
    if (await this.sendSavedAddressList(ctx, current?.deliveryAddress ?? null)) {
      return 'ADDRESS_SELECTION';
    }
    await whatsappService.sendLocationRequest(tenantId, conversationId, TEMPLATES.locationRequest);
    return 'LOCATION_REQUEST';
  }

  // ==================== ADDRESS SAVE PROMPT ====================

  /**
   * ADDRESS_SAVE_PROMPT: Ask if customer wants to save the address, then collect name.
   */
  private async handleAddressSavePrompt(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, message, conversation, payload } = ctx;
    const text = normalizeTr(message.text || '');
    const buttonId = payload.interactive?.buttonReply?.id;

    // A payment question here must not be stored as the address name.
    const answered = await this.tryAnswerPaymentQuestion(ctx, message.text || '', 'ADDRESS_SAVE_PROMPT');
    if (answered) return answered;

    const subState = conversation.flowSubState || 'WAITING_SAVE_CONFIRM';

    if (subState === 'WAITING_SAVE_CONFIRM') {
      // A "no" is never a yes: folded CONFIRM 'dogru' is also in "hayır doğru
      // adres kaydetme", which went on to name and save the address. The verb
      // itself answers too: "kaydet" is a yes, "tamam kaydetme" a no.
      const raw = message.text || '';
      const saveVerb = saveVerbReply(raw);
      if (
        buttonId === 'save_address_yes' ||
        (saveVerb !== 'no' &&
          !hasNegation(raw) &&
          !this.matchesCancelKeyword(text) &&
          (saveVerb === 'yes' || this.saysConfirmWord(text)))
      ) {
        // The name in the same message ("yes save it as home", "evet ev olarak
        // kaydet"): saved at once — asking again made the next "cash" the
        // address name (EN-344).
        const inline = /\b(?:save it as|save as|call it|name it|as)\s+(?:my\s+|the\s+)?([a-z\u00c0-\u024f]{2,20})\b/i.exec(raw) ||
          /\b([a-zçğıöşüA-ZÇĞİÖŞÜ]{2,20})\s+olarak\s+kaydet/i.exec(raw);
        const inlineName = inline?.[1]?.trim();
        const NAME_MAP: Record<string, string> = { home: 'Ev', house: 'Ev', work: 'İş', office: 'Ofis', ev: 'Ev', is: 'İş', iş: 'İş', ofis: 'Ofis' };
        if (inlineName && !['it', 'is', 'the', 'my', 'a'].includes(inlineName.toLowerCase())) {
          const name = NAME_MAP[inlineName.toLocaleLowerCase('tr')] ?? inlineName.charAt(0).toLocaleUpperCase('tr') + inlineName.slice(1);
          return this.saveAddressAndProceed(ctx, name);
        }
        // User wants to save — ask for name with buttons
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: 'WAITING_ADDRESS_NAME' },
        });
        const nameTmpl = TEMPLATES.askAddressNameButtons;
        await whatsappService.sendInteractiveButtons(
          tenantId, conversationId, nameTmpl.body, nameTmpl.buttons,
        );
        return 'ADDRESS_SAVE_PROMPT';
      }

      if (
        buttonId === 'save_address_no' ||
        this.matchesCancelKeyword(text) ||
        this.matchesKeyword(text, EDIT_KEYWORDS) ||
        saveVerb === 'no' ||
        hasNegation(raw)
      ) {
        // "hayir" or cancel — skip saving, go to payment
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: null },
        });
        await this.sendText(ctx, TEMPLATES.addressNotSaved);
        await this.sendPaymentButtons(ctx);
        return 'PAYMENT_METHOD_SELECTION';
      }

      // Unrecognized — re-send buttons
      const saveTmpl = TEMPLATES.askSaveAddressButtons;
      await whatsappService.sendInteractiveButtons(
        tenantId, conversationId, saveTmpl.body, saveTmpl.buttons,
      );
      return 'ADDRESS_SAVE_PROMPT';
    }

    if (subState === 'WAITING_ADDRESS_NAME') {
      // Handle button selections for address name
      let name = '';
      if (buttonId === 'addr_name_ev') {
        name = 'Ev';
      } else if (buttonId === 'addr_name_is') {
        name = 'İş';
      } else if (buttonId === 'addr_name_diger') {
        // "Diger" selected — ask to type a custom name
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: 'WAITING_ADDRESS_NAME_CUSTOM' },
        });
        await this.sendText(ctx, 'Adres için bir isim yazın (örnek: _Annemin Evi_, _Ofis_):');
        return 'ADDRESS_SAVE_PROMPT';
      } else if (message.kind === 'TEXT' && text) {
        name = (message.text || '').trim();
      } else {
        const nameTmpl = TEMPLATES.askAddressNameButtons;
        await whatsappService.sendInteractiveButtons(
          tenantId, conversationId, nameTmpl.body, nameTmpl.buttons,
        );
        return 'ADDRESS_SAVE_PROMPT';
      }

      if (!name) {
        const nameTmpl = TEMPLATES.askAddressNameButtons;
        await whatsappService.sendInteractiveButtons(
          tenantId, conversationId, nameTmpl.body, nameTmpl.buttons,
        );
        return 'ADDRESS_SAVE_PROMPT';
      }

      return this.saveAddressAndProceed(ctx, name);
    }

    if (subState === 'WAITING_ADDRESS_NAME_CUSTOM') {
      if (message.kind !== 'TEXT' || !text) {
        await this.sendText(ctx, 'Lütfen adres için bir isim yazın:');
        return 'ADDRESS_SAVE_PROMPT';
      }
      const customName = (message.text || '').trim();
      return this.saveAddressAndProceed(ctx, customName);
    }

    // Unknown sub-state — go to payment
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { flowSubState: null },
    });
    await this.sendPaymentButtons(ctx);
    return 'PAYMENT_METHOD_SELECTION';
  }

  // ==================== GEO HELPERS ====================

  private async processGeoResult(
    ctx: FlowContext,
    geoCheck: GeoCheckResult,
  ): Promise<ConversationPhase> {
    if (!geoCheck.isWithinServiceArea) {
      // Never a dead end: Gel Al, another pin, or a written address.
      return this.sendOutOfAreaOptions(ctx, geoCheck);
    }

    // Check minimum basket
    const order = await this.getActiveOrder(ctx);
    if (order && geoCheck.deliveryRule) {
      const orderTotal = Number(order.totalPrice);
      const minBasket = Number(geoCheck.deliveryRule.minBasket);

      if (orderTotal < minBasket) {
        await this.sendText(ctx, TEMPLATES.locationMinBasketNotMet(minBasket, orderTotal));
        return 'ORDER_COLLECTING';
      }
    }

    // A verified pin replaces an earlier written-address flag.
    if (order && this.isTypedAddressOrder(order)) {
      await prisma.order.update({
        where: { id: order.id },
        data: { notes: this.stripTypedAddressNote(order.notes) },
      });
    }

    // Location confirmed - show delivery info and payment buttons
    const storeName = geoCheck.nearestStore?.name || 'En yakın şube';
    const deliveryFee = geoCheck.deliveryRule ? Number(geoCheck.deliveryRule.deliveryFee) : 0;
    await this.recordToldDeliveryFee(order?.id, deliveryFee);

    await this.sendText(ctx, TEMPLATES.locationConfirmed(storeName, deliveryFee, geoCheck.distance));

    // If the customer already gave an address earlier (before confirming), it
    // was parked on the order — bring it back here for confirmation instead of
    // asking them to type it again.
    if (order?.deliveryAddress) {
      await this.sendText(ctx, TEMPLATES.addressConfirmation(order.deliveryAddress));
      const tmpl = TEMPLATES.addressConfirmButtons;
      await whatsappService.sendInteractiveButtons(
        ctx.tenantId, ctx.conversationId, tmpl.body, tmpl.buttons,
      );
      return 'ADDRESS_COLLECTION';
    }

    // Ask for open text address before payment
    await this.sendText(ctx, TEMPLATES.addressRequest);

    return 'ADDRESS_COLLECTION';
  }

  // ==================== ADDITION VALIDATION ====================

  private async validateAdditionItems(
    ctx: FlowContext,
    draftOrder: any,
  ): Promise<string | null> {
    if (!draftOrder.parentOrderId) return null;

    const parentOrder = await prisma.order.findFirst({
      where: { id: draftOrder.parentOrderId, tenantId: ctx.tenantId },
      select: { status: true, orderNumber: true },
    });

    if (!parentOrder) return 'Ana sipariş bulunamadı. Lütfen yeni sipariş verin.';

    // DELIVERED or CANCELLED -> cannot add
    if (parentOrder.status === 'DELIVERED' || parentOrder.status === 'CANCELLED') {
      return TEMPLATES.additionNotAllowed(parentOrder.orderNumber || 0);
    }

    // READY -> only isReadyFood items allowed
    if (parentOrder.status === 'READY') {
      const itemMenuIds = draftOrder.items.map((i: any) => i.menuItemId);
      if (itemMenuIds.length === 0) return null;

      const menuItems = await prisma.menuItem.findMany({
        where: { id: { in: itemMenuIds }, tenantId: ctx.tenantId },
        select: { id: true, name: true, isReadyFood: true },
      });

      const nonReadyItems = menuItems.filter((mi) => !mi.isReadyFood);
      if (nonReadyItems.length > 0) {
        const names = nonReadyItems.map((i) => i.name).join(', ');
        return TEMPLATES.additionReadyFoodOnly(names);
      }
    }

    // CONFIRMED or PREPARING -> all items allowed
    return null;
  }

  // ==================== SMART FALLBACK (Adim 8) ====================

  /**
   * Fallback when the NLU produced no order action.
   *
   * Previously this dumped a "here is how you type an order" tutorial (the
   * 11x "Anlayamadim, eklemek istediginiz urunu..." defect). Now every such
   * message goes through the conversational answer layer, which sees the FULL
   * menu (with descriptions) and answers the actual question. A canned line is
   * only used when the model is unreachable.
   */
  private async sendSmartFallback(
    ctx: FlowContext,
    text: string,
    fallbackText?: string,
  ): Promise<void> {
    const rawText = (ctx.message.text || text || '').trim();

    // Pure greeting / thanks: short human reply, greeting template at most once
    // per conversation (see rule "Selamlama sablonu en fazla bir kez").
    const words = text.split(/\s+/).filter((w) => w.length > 1);
    if (words.length <= 3 && this.matchesKeyword(text, THANKS_KEYWORDS)) {
      await this.sendText(ctx, 'Rica ederim, afiyet olsun.');
      return;
    }
    if (words.length <= 3 && this.matchesKeyword(text, GREETING_KEYWORDS)) {
      await this.sendGreetingOnce(ctx, 'Buyurun, sizi dinliyorum.');
      return;
    }

    const answered = await this.answerConversationally(ctx, rawText);
    if (answered) return;

    // Model unreachable. If the extractor produced its own useful line
    // (a suggestion list, an option question), prefer it over a canned reply.
    if (fallbackText) {
      await this.sendText(ctx, fallbackText);
      return;
    }

    // Otherwise: polite, context-aware, never a raw error and never a
    // "type this" tutorial.
    const order = await this.getActiveOrder(ctx);
    if (order && order.items.length > 0) {
      await this.sendText(ctx, 'Bunu şu an net çıkaramadım. Siparişinize eklemek istediğiniz başka bir şey var mı?');
    } else {
      await this.sendText(ctx, 'Bunu şu an net çıkaramadım. Bugün canın ne çekiyor, yardımcı olayım?');
    }
  }

  // ==================== CONVERSATIONAL ANSWER LAYER ====================

  /**
   * Does this message also carry a question, on top of whatever order action
   * it performed? ("bi kola ekle, icinde seker var mi")
   *
   * Deliberately narrow: only an explicit question mark, a standalone Turkish
   * question particle (mi/mi/mu/mu — folded to mi/mu) or an unambiguous
   * question phrase counts. Bare "ne"/"kac" are NOT included, because
   * "2 kola kac tane" style order text would trip them and every ordinary
   * order turn would pay an extra LLM round-trip.
   */
  private hasQuestionSignal(rawText: string): boolean {
    return textHasQuestionSignal(rawText);
  }

  /**
   * The order action already happened and the cart was shown. If the SAME
   * message also asked something, answer that too — rule "aynı mesajda hem
   * ürün hem soru varsa ikisi de karşılanmalı".
   *
   * Gated by hasQuestionSignal so a plain "2 kola" order never pays the extra
   * 5-9s model call.
   */
  private async answerSideQuestion(ctx: FlowContext, rawText: string): Promise<void> {
    if (!this.hasQuestionSignal(rawText)) return;
    // Silent on failure: the cart summary has already been delivered, so an
    // extra apology line here would just be noise.
    await this.answerConversationally(ctx, rawText, { answerOnly: true });
  }

  /**
   * Ask the conversational answer layer (full menu + descriptions + cart +
   * recent turns) and send its reply. Returns true when something was sent.
   *
   * Handles the scope guard: general chit-chat gets ONE polite redirect per
   * conversation; the second attempt gets a single closing line and nothing
   * more is generated in that lane.
   *
   * `answerOnly` suppresses the off-topic redirect/closing lines. Used when an
   * order action ALREADY succeeded for this message: telling a customer who
   * just filled their cart "I am only the order assistant" would be absurd,
   * and it would burn an off-topic strike on a legitimate order turn.
   */
  private async answerConversationally(
    ctx: FlowContext,
    rawText: string,
    opts?: { answerOnly?: boolean },
  ): Promise<boolean> {
    if (!rawText || !conversationAnswerService.isAvailable()) return false;

    try {
      const strikes = await this.countOffTopicStrikes(ctx);
      const cart = await this.buildCartContext(ctx);

      const result = await conversationAnswerService.answer({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        userText: rawText,
        cart: cart.lines,
        cartTotal: cart.total,
        priceObjection: this.detectPriceObjection(normalizeTr(rawText)),
        offTopicStrikes: strikes,
      });

      if (!result) return false;

      // An order action already succeeded for this message — say nothing
      // rather than redirecting/closing the customer down.
      if (opts?.answerOnly && result.kind !== 'answer') return false;

      // Second off-topic attempt in the same conversation: stop producing.
      if (result.kind === 'closed' && strikes >= 2) {
        return true; // silence — the closing line was already spent
      }

      await this.sendText(ctx, result.text);
      return true;
    } catch (error) {
      logger.warn({ error, conversationId: ctx.conversationId }, 'Conversational answer failed');
      return false;
    }
  }

  /** Current draft cart as plain lines for the answer prompt. */
  private async buildCartContext(
    ctx: FlowContext,
  ): Promise<{ lines: CartLine[] | null; total: number | null }> {
    try {
      const order = await this.getDraftOrder(ctx);
      if (!order || order.items.length === 0) return { lines: null, total: null };
      return {
        lines: order.items.map((item: any) => ({
          name: item.menuItemName,
          qty: item.qty,
          unitPrice: Number(item.unitPrice),
          notes: item.notes,
        })),
        total: Number(order.totalPrice),
      };
    } catch {
      return { lines: null, total: null };
    }
  }

  /**
   * How many off-topic redirects were already sent in this conversation.
   * Counted from the outbound message history so it survives restarts and does
   * not fight with flowSubState/flowMetadata (which the order flow owns).
   */
  private async countOffTopicStrikes(ctx: FlowContext): Promise<number> {
    try {
      const [redirects, closings] = await Promise.all([
        prisma.message.count({
          where: {
            conversationId: ctx.conversationId,
            tenantId: ctx.tenantId,
            direction: 'OUT',
            ...textContainsAny(OFF_TOPIC_FIRST_MARKER, LEGACY_OFF_TOPIC_FIRST_MARKER),
          },
        }),
        prisma.message.count({
          where: {
            conversationId: ctx.conversationId,
            tenantId: ctx.tenantId,
            direction: 'OUT',
            ...textContainsAny(OFF_TOPIC_FINAL_MARKER, LEGACY_OFF_TOPIC_FINAL_MARKER),
          },
        }),
      ]);
      return redirects + closings;
    } catch {
      return 0;
    }
  }

  /**
   * Send the greeting template AT MOST ONCE per conversation. Every later
   * greeting-shaped message gets the short alternative instead — this is what
   * kills the 87x "Merhaba! Hosgeldiniz" spam.
   */
  private async sendGreetingOnce(ctx: FlowContext, alternative: string): Promise<void> {
    let alreadySent = false;
    try {
      const found = await prisma.message.findFirst({
        where: {
          conversationId: ctx.conversationId,
          tenantId: ctx.tenantId,
          direction: 'OUT',
          ...textContainsAny(GREETING_MARKER, LEGACY_GREETING_MARKER),
        },
        select: { id: true },
      });
      alreadySent = !!found;
    } catch {
      alreadySent = false;
    }

    await this.sendText(ctx, alreadySent ? alternative : TEMPLATES.greeting);
  }

  // ==================== FLOW-ORDER GUARDS (payment / address) ====================

  /**
   * The order of the flow is fixed:
   *   cart -> CONFIRM -> delivery type -> [address] -> payment method -> [link]
   * A payment question or an address given before its turn is still answered
   * or kept — never ignored and never turned into a product.
   *
   * IMPORTANT: this NEVER short-circuits the order flow. It is called only in
   * pre-confirm phases and only decides whether an extra reply is sent;
   * products in the same message are still extracted by the NLU.
   * Returns true when something was sent.
   */
  private async sendPreConfirmNotice(
    ctx: FlowContext,
    _text: string,
    rawText: string,
    opts?: { skipOpenQuestion?: boolean },
  ): Promise<boolean> {
    const phase = (ctx.conversation.phase as ConversationPhase) || 'IDLE';
    const paymentPhase: ConversationPhase =
      phase === 'ORDER_COLLECTING' || phase === 'ORDER_REVIEW' ? phase : 'IDLE';
    if (await this.tryAnswerPaymentQuestion(ctx, rawText, paymentPhase)) return true;

    const cls = classifyAddressText(rawText);
    if (cls.kind === 'none' || cls.kind === 'vague') return false;
    // "1 Villa Pizza" can look like a site name: only a full street address
    // wins over a menu-name match.
    if (cls.kind !== 'full' && (await this.menuMatchInCurrentText(ctx, rawText))) return false;

    try {
      const order = await this.getDraftOrder(ctx);
      if (!order) {
        // A special request still waiting for its product ("Yarim mi Tam mi?"):
        // repeat THAT question, not a generic "what would you like to order?" —
        // the customer already said what they want (High Five, 12.09).
        const open = opts?.skipOpenQuestion
          ? null
          : await nluOrchestratorService.getOpenSpecialRequestQuestion(ctx.tenantId, ctx.conversationId);
        if (cls.kind === 'directions') {
          // Sepet yokken verilen kurye talimati kaybolmasin (High Five 12.09: "Konuma
          // geldiginizde cocuk cikip alacak"): saklanir, siparis onaylaninca nota yazilir.
          await this.pushPreDraftDeliveryNote(ctx.conversationId, rawText.trim());
        }
        const lead =
          cls.kind === 'directions'
            ? 'Teslimat notunuzu aldım, siparişinize ekleyeceğim.'
            : 'Adresinizi teslimat adımında alacağım.';
        await this.sendText(ctx, `${lead} ${open ?? 'Önce ne sipariş etmek istediğinizi yazar mısınız?'}`);
        return true;
      }
      if (cls.kind === 'directions') {
        await this.appendOrderNote(order, `Teslimat notu: ${rawText.trim()}`);
        await this.sendText(ctx, 'Teslimat notunuzu aldım, teslimat adımında kullanacağım.');
        return true;
      }
      // Do not lose the address: park it on the draft so the address step can
      // offer it back for confirmation.
      if (!order.deliveryAddress) {
        await prisma.order.update({
          where: { id: order.id },
          data: { deliveryAddress: rawText.trim().substring(0, 400) },
        });
      }
    } catch (error) {
      logger.warn({ error, conversationId: ctx.conversationId }, 'Failed to park early address');
    }
    await this.sendText(ctx, 'Adres bilginizi not aldım, teslimat adımında kullanacağım.');
    return true;
  }

  /** Detects price pushback so the answer layer switches to the empathetic,
   *  no-bargaining tone (price stays fixed, a cheaper item may be suggested). */
  private detectPriceObjection(rawText: string): boolean {
    const text = deaccentTr(rawText);
    const phrases = [
      'pahali', 'tuzlu', 'indirim', 'ucuz', 'fazla degil mi', 'cok para',
      'uygun bir sey', 'butcem', 'hesapli', 'kampanya var mi',
    ];
    return phrases.some((p) => text.includes(p));
  }

  // ==================== MENU REQUEST ====================

  /**
   * A typed plain "show me the menu" (isMenuRequest). Button and list replies
   * never count: their title arrives as the text, and an option or product row
   * may be called "Menu".
   */
  private isMenuRequestMessage(ctx: FlowContext): boolean {
    const { message, payload } = ctx;
    if (message.kind !== 'TEXT') return false;
    if (payload.interactive?.buttonReply || payload.interactive?.listReply) return false;
    return isMenuRequest(message.text || '');
  }

  /**
   * The menu answer to a plain menu request, typed or a transcribed voice note
   * (the phase to stay in), or null when the handler of `phase` must take the
   * text: it is no menu request, or it answers the open step (menuTextAnswersStep).
   */
  private async answerMenuRequest(ctx: FlowContext, phase: ConversationPhase): Promise<ConversationPhase | null> {
    if (!this.isMenuRequestMessage(ctx)) return null;
    if (await this.menuTextAnswersStep(ctx, phase)) return null;
    return this.handleMenuRequest(ctx, phase);
  }

  /**
   * A menu request that is really the answer to the open question, so the
   * step handler takes it:
   *   - OPTION_SELECTION: the typed text is the name of an option the item can
   *     still take ("Menü" in Tek / Menü) — only a tapped row was safe before;
   *   - an NLU clarification offering a "... Menü" product ("Dürüm mü, Menü
   *     mü?") answered with the bare word ("menü"): it goes to the NLU. An
   *     explicit request ("menüyü göster") still gets the menu.
   */
  private async menuTextAnswersStep(ctx: FlowContext, phase: ConversationPhase): Promise<boolean> {
    if (phase !== 'ORDER_COLLECTING') return false;
    const sub = ctx.conversation.flowSubState || null;
    if (sub === 'OPTION_SELECTION') return this.isTypedOpenOption(ctx);
    if (sub && sub !== 'SEAMLESS_ADDITION') return false;
    if (!isBareMenuMention(ctx.message.text || '')) return false;
    const last = await this.findLastBotMessage(ctx);
    if (!last?.text) return false;
    const p = (last.payloadJson as any) || {};
    if (p.interactive || p.type === 'location_request') return false; // a cart summary, a list: not a clarification
    const ws = foldedWords(last.text);
    const isQuestion = last.text.includes('?') || ws.some((w) => w === 'mi' || w === 'mu');
    return isQuestion && ws.some((w) => w.startsWith('menu'));
  }

  /**
   * OPTION_SELECTION: the text is the name of an option the open item can still
   * take — the same lookup and match (normalizeTr equality, group not full) the
   * handler selects with.
   */
  private async isTypedOpenOption(ctx: FlowContext): Promise<boolean> {
    try {
      const orderId = ctx.conversation.activeOrderId;
      if (!orderId) return false;
      const target = await this.findLineNeedingOptions(orderId);
      const orderItem =
        target?.orderItem ??
        (await prisma.orderItem.findFirst({
          where: { orderId },
          orderBy: { createdAt: 'desc' },
        }));
      if (!orderItem) return false;
      const menuItem =
        target?.menuItem ??
        (await prisma.menuItem.findUnique({
          where: { id: orderItem.menuItemId },
          include: { optionGroups: { include: { group: { include: { options: true } } } } },
        }));
      if (!menuItem) return false;
      const text = normalizeTr(ctx.message.text || '');
      const current = (orderItem.optionsJson as any[]) || [];
      return menuItem.optionGroups.some(
        (og) =>
          current.filter((co: any) => co.groupName === og.group.name).length <
            (og.group.maxSelect || og.group.minSelect || 1) &&
          og.group.options.some((o) => normalizeTr(o.name) === text),
      );
    } catch (error) {
      logger.warn({ error, conversationId: ctx.conversationId }, 'Failed to match a typed option');
      return false;
    }
  }

  /**
   * Menu request in any phase (menu contract, 27.09). Returns the phase to stay in.
   *   - survey / campaign-consent sub-states: closed without recording anything
   *   - free states (IDLE, ADDITION_PROMPT, ORDER_CONFIRMED, AGENT_HANDOFF,
   *     unknown, a review whose draft is gone): the menu with the usual footer,
   *     phase IDLE; outside working hours the hours text instead, as in IDLE
   *   - ORDER_COLLECTING without a sub-state: the menu with the usual footer,
   *     then an open special-request question
   *   - every step that waits for an answer: the menu WITHOUT the "anything you
   *     like?" footer, a short bridge, then the step's own question again with
   *     its buttons. Phase, sub-state and flowMetadata stay; nothing is written
   *     (no order change, address, rating, consent), the flow never advances.
   */
  private async handleMenuRequest(ctx: FlowContext, phase: ConversationPhase): Promise<ConversationPhase> {
    const { tenantId, conversationId } = ctx;
    // ctx.conversation, not the turn-start record: the inactivity reset above
    // restores the sub-state on a refreshed copy.
    let sub: string | null = ctx.conversation.flowSubState || null;

    if (sub && MENU_CLOSES_SUB_STATES.includes(sub)) {
      await prisma.conversation.update({
        where: { id: conversationId },
        data: { flowSubState: null, flowMetadata: null },
      });
      ctx.conversation.flowSubState = null;
      ctx.conversation.flowMetadata = null;
      sub = null;
    }

    // A payment change whose link is gone is stale; its handler drops it too.
    if (phase === 'ORDER_CONFIRMED' && sub === 'PAYMENT_CHANGE_PENDING') {
      const orderId = ctx.conversation.activeOrderId;
      const pending = orderId ? await orderPaymentService.getPendingPayment(tenantId, orderId) : null;
      if (!pending?.checkoutFormUrl) sub = null;
    }

    let pendingStep = this.isMenuPendingStep(phase, sub);
    // A review with no draft left has no summary to show again (a bare bridge
    // would dangle): answered as a free state, which also drops the dead phase.
    if (pendingStep && phase === 'ORDER_REVIEW' && !(await this.getActiveOrder(ctx))?.items?.length) {
      pendingStep = false;
    }

    if (pendingStep) {
      await this.sendMenu(ctx, null);
      await this.sendText(ctx, TEMPLATES.menuResumeBridge);
      return this.repromptCurrentStep(ctx, phase, { resumeOpenQuestion: true });
    }

    if (phase === 'ORDER_COLLECTING') {
      await this.sendMenu(ctx, TEMPLATES.menuMediaFooter);
      // Only the open special-request question (repromptCurrentStep, no sub-state).
      return this.repromptCurrentStep(ctx, 'ORDER_COLLECTING');
    }

    // Free state. A leftover sub-state (REORDER_LIST_SHOWN, a stale one) is dropped.
    if (ctx.conversation.flowSubState) {
      await prisma.conversation.update({
        where: { id: conversationId },
        data: { flowSubState: null },
      });
      ctx.conversation.flowSubState = null;
    }
    if (phase !== 'IDLE') {
      // Same reset as handleOrderConfirmed / handleAgentHandoff / handleAdditionPrompt.
      await inboxService.updateConversationPhase(tenantId, conversationId, 'IDLE', null);
      ctx.conversation.phase = 'IDLE';
      ctx.conversation.activeOrderId = null;
    }
    // Closed (working hours): the hours text, as IDLE answers every message then.
    if (!(await this.replyClosedOrBusy(ctx))) {
      await this.sendMenu(ctx, TEMPLATES.menuMediaFooter);
    }
    return 'IDLE';
  }

  /** (phase, sub-state) pairs whose handler waits for an answer to a question. */
  private isMenuPendingStep(phase: ConversationPhase, sub: string | null): boolean {
    switch (phase) {
      case 'ORDER_COLLECTING':
        return sub === 'OPTION_SELECTION' || sub === 'SEAMLESS_ADDITION';
      case 'ORDER_REVIEW':
      case 'DELIVERY_TYPE_SELECTION':
      case 'LOCATION_REQUEST':
      case 'ADDRESS_SELECTION':
      case 'ADDRESS_COLLECTION':
      case 'ADDRESS_SAVE_PROMPT':
      case 'PAYMENT_METHOD_SELECTION':
      case 'PAYMENT_PENDING':
        return true;
      case 'ORDER_CONFIRMED':
        return sub === 'PAYMENT_CHANGE_PENDING';
      default:
        return false;
    }
  }

  /** Menu media, or the no-media note. `footer` null: a step question follows instead. */
  private async sendMenu(ctx: FlowContext, footer: string | null): Promise<void> {
    const sent = await this.sendMenuMedia(ctx, footer);
    if (!sent) {
      await this.sendText(ctx, TEMPLATES.menuNotAvailable);
    }
  }

  /** "X siparisinize eklensin mi?" again, while that question is still open at this step. */
  private async resendPendingMidFlowAdd(ctx: FlowContext, phase: ConversationPhase): Promise<boolean> {
    const pending = (await this.readFlowMeta(ctx.conversationId)).pendingMidFlowAdd;
    const fresh =
      !!pending && typeof pending.text === 'string' && Date.now() - Date.parse(pending.at) < MID_FLOW_UNDO_TTL_MS;
    if (!fresh || (pending.phase && pending.phase !== phase)) return false;
    const match = await this.findMenuMatch(ctx, pending.text);
    if (!match.name) return false;
    await whatsappService.sendInteractiveButtons(
      ctx.tenantId,
      ctx.conversationId,
      TEMPLATES.midFlowAddAsk(match.name),
      TEMPLATES.midFlowAddButtons,
    );
    return true;
  }

  /** The open upsell, rebuilt from flowMetadata (the offer text itself is not stored). */
  private async resendUpsellOffer(ctx: FlowContext): Promise<boolean> {
    let meta: any = {};
    try {
      meta = JSON.parse(ctx.conversation.flowMetadata || '{}') || {};
    } catch { /* ignore */ }
    const price = Number(meta.upsellPrice);
    if (!meta.upsellItemName || !Number.isFinite(price)) return false;
    await whatsappService.sendInteractiveButtons(
      ctx.tenantId,
      ctx.conversationId,
      TEMPLATES.upsellReask(meta.upsellItemName, price),
      TEMPLATES.upsellButtons(price).buttons,
    );
    return true;
  }

  /**
   * The bot's last message before THIS customer message that can be a question:
   * a TEXT row (never a DB-only SYSTEM note), not the menu dump, the inactivity
   * lines or an order-status notice sent meanwhile ("Siparisiniz onaylandi!").
   */
  private async findLastBotMessage(ctx: FlowContext): Promise<{ text: string | null; payloadJson: unknown } | null> {
    const { tenantId, conversationId, message } = ctx;
    const skip = new Set<string>([
      TEMPLATES.menuMediaIntro,
      TEMPLATES.menuMediaFooter,
      TEMPLATES.menuNotAvailable,
      TEMPLATES.menuResumeBridge,
      TEMPLATES.inactivityWarning,
      ...LEGACY_INACTIVITY_WARNINGS,
      TEMPLATES.inactivityResumed,
      // Rows stored before the 28.11.2026 spelling fix.
      LEGACY_TEXTS.menuMediaIntro,
      LEGACY_TEXTS.menuMediaFooter,
      LEGACY_TEXTS.menuNotAvailable,
      LEGACY_TEXTS.menuResumeBridge,
      LEGACY_TEXTS.inactivityResumed,
      // Rows stored before the 29.11 «var mı» fix.
      LEGACY_MIXED_TEXTS.menuMediaFooter,
      // Person request replies and the busy notice are no question of a step
      // (review 29.11 A11): the step's own question is re-sent, not these.
      HUMAN_FORWARDED_REPLY,
      HUMAN_FORWARDED_SHORT,
      HUMAN_CLOSED_REPLY,
      HUMAN_BUSY_NOTICE,
    ]);
    try {
      const inAt = message.createdAt ? new Date(message.createdAt) : null;
      const recent = await prisma.message.findMany({
        where: {
          conversationId,
          tenantId,
          direction: 'OUT',
          kind: 'TEXT',
          senderUserId: null,
          ...(inAt && !Number.isNaN(inAt.getTime()) ? { createdAt: { lt: inAt } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
      });
      return (
        recent.find((m: any) => {
          const p = (m.payloadJson as any) || {};
          return (
            !!m.text &&
            m.kind === 'TEXT' &&
            !p.imageUrl &&
            !p.documentUrl &&
            !skip.has(m.text) &&
            !ORDER_NOTICE_PATTERNS.some((re) => re.test(m.text))
          );
        }) ?? null
      );
    } catch (error) {
      logger.warn({ error, conversationId }, 'Failed to read the last bot message');
      return null;
    }
  }

  /**
   * Re-send the bot's last message before THIS customer message, with its
   * buttons / list. Only for questions stored nowhere else (an NLU
   * clarification, a list whose data is gone). Returns false when there is
   * nothing to re-send.
   */
  private async resendLastBotQuestion(ctx: FlowContext): Promise<boolean> {
    const { tenantId, conversationId } = ctx;
    try {
      const last = await this.findLastBotMessage(ctx);
      if (!last?.text) return false;
      const interactive = ((last.payloadJson as any) || {}).interactive;
      if (Array.isArray(interactive?.buttons) && interactive.buttons.length > 0) {
        await whatsappService.sendInteractiveButtons(tenantId, conversationId, last.text, interactive.buttons);
      } else if (interactive?.type === 'list' && Array.isArray(interactive.sections)) {
        await whatsappService.sendListMessage(tenantId, conversationId, last.text, 'Seçenekler', interactive.sections);
      } else if ((last.payloadJson as any)?.type === 'location_request') {
        await whatsappService.sendLocationRequest(tenantId, conversationId, last.text);
      } else {
        await this.sendText(ctx, last.text);
      }
      return true;
    } catch (error) {
      logger.warn({ error, conversationId }, 'Failed to re-send the last bot question');
      return false;
    }
  }

  // ==================== MIN BASKET WARNING (Adim 9) ====================

  /**
   * Adim 9: Erken minimum sepet uyarisi
   * Draft guncellendikten sonra tenant'in min sepet tutarini kontrol eder
   */
  private async checkMinBasketWarning(ctx: FlowContext, orderId: string): Promise<void> {
    try {
      const order = await prisma.order.findUnique({
        where: { id: orderId },
        select: { totalPrice: true, tenantId: true },
      });

      if (!order) return;

      // En dusuk minimum sepet tutarini bul
      const minBasketInfo = await this.getMinBasketInfo(ctx.tenantId);
      if (!minBasketInfo) return;

      const orderTotal = Number(order.totalPrice);
      if (orderTotal < minBasketInfo.minBasket) {
        await this.sendText(
          ctx,
          `Not: Minimum sipariş tutarı ${minBasketInfo.minBasket.toFixed(2)} TL. Mevcut sepetiniz: ${orderTotal.toFixed(2)} TL`,
        );
      }
    } catch (error) {
      // Sessiz hata - uyari gonderemezse problem degil
      logger.debug({ error }, 'Min basket check failed (non-critical)');
    }
  }

  /**
   * Get minimum basket amount from DeliveryRule
   */
  private async getMinBasketInfo(tenantId: string): Promise<{ minBasket: number } | null> {
    const rule = await prisma.deliveryRule.findFirst({
      where: {
        store: { tenantId, isActive: true },
      },
      orderBy: { minBasket: 'asc' },
      select: { minBasket: true },
    });

    if (!rule) return null;
    const minBasket = Number(rule.minBasket);
    return minBasket > 0 ? { minBasket } : null;
  }

  // ==================== SHARED HELPERS ====================

  private async sendText(ctx: FlowContext, text: string): Promise<void> {
    await whatsappService.sendText(ctx.tenantId, ctx.conversationId, text);
  }

  private formatWorkingHours(wh: any): string {
    const dayLabels: Record<string, string> = {
      mon: 'Pazartesi', tue: 'Salı', wed: 'Çarşamba', thu: 'Perşembe',
      fri: 'Cuma', sat: 'Cumartesi', sun: 'Pazar',
    };
    const closedDays: string[] = Array.isArray(wh.closed) ? wh.closed : [];
    const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    return days.map(d => {
      const s = wh[d];
      if (closedDays.includes(d) || s?.closed === true) return `${dayLabels[d]}: Kapalı`;
      if (s?.allDay === true || (s?.open && s.open === s.close)) return `${dayLabels[d]}: 24 Saat Açık`;
      if (s?.open && s?.close) return `${dayLabels[d]}: ${s.open} - ${s.close}`;
      return `${dayLabels[d]}: -`;
    }).join('\n');
  }

  private getNextOpenDay(wh: any, currentDay: string): string {
    const dayLabels: Record<string, string> = {
      mon: 'Pazartesi', tue: 'Salı', wed: 'Çarşamba', thu: 'Perşembe',
      fri: 'Cuma', sat: 'Cumartesi', sun: 'Pazar',
    };
    const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const closedDays: string[] = Array.isArray(wh.closed) ? wh.closed : [];
    const startIdx = days.indexOf(currentDay);
    for (let i = 1; i <= 7; i++) {
      const nextDay = days[(startIdx + i) % 7];
      const s = wh[nextDay];
      if (closedDays.includes(nextDay) || s?.closed === true) continue;
      if (s?.allDay === true) return `Bir sonraki açılış: ${dayLabels[nextDay]} (24 saat açık)`;
      if (s?.open) return `Bir sonraki açılış: ${dayLabels[nextDay]} ${s.open}`;
    }
    return '';
  }

  private async sendOrderConfirmButtons(ctx: FlowContext, summaryText: string): Promise<void> {
    const tmpl = TEMPLATES.orderConfirmButtons;
    await whatsappService.sendInteractiveButtons(
      ctx.tenantId,
      ctx.conversationId,
      summaryText,
      tmpl.buttons,
    );
  }

  private async sendOptionSelectionList(ctx: FlowContext, selection: OptionSelectionRequest): Promise<void> {
    const rows = selection.options.map((o) => ({
      id: o.id,
      title: o.name.substring(0, 24),
      description: o.priceDelta > 0 ? `+${o.priceDelta} ₺` : undefined,
    }));

    await whatsappService.sendListMessage(
      ctx.tenantId,
      ctx.conversationId,
      optionSelectionPrompt(selection.itemName, selection.stepNumber, selection.groupName),
      'Seçenekler',
      [{ title: selection.groupName, rows }],
    );
  }

  /**
   * The payment choice. The online card button is left out once this order's
   * online link failed (offerPaymentWithoutOnline), or when `online: false`.
   */
  private async sendPaymentButtons(ctx: FlowContext, opts: { online?: boolean } = {}): Promise<void> {
    // Check if this is a pickup order to adjust button labels
    const order = await this.getActiveOrder(ctx);
    const isPickup = order?.deliveryType === 'PICKUP';
    // No online button when online payment is not set up for the tenant (29.11)
    const online =
      opts.online ??
      (!this.onlinePaymentMarkedUnavailable(ctx, ctx.conversation.activeOrderId) && (await this.onlinePaymentConfigured(ctx.tenantId)));
    const keep = (b: { id: string }) => online || b.id !== 'pay_card_online';

    if (isPickup) {
      // Pickup: kasada (at the counter)
      await whatsappService.sendInteractiveButtons(
        ctx.tenantId,
        ctx.conversationId,
        'Ödeme yöntemini seçin:',
        [
          { id: 'pay_cash', title: 'Nakit (kasada)' },
          { id: 'pay_card_door', title: 'Kart (kasada)' },
          { id: 'pay_card_online', title: 'Online Kredi Kartı' },
        ].filter(keep),
      );
    } else {
      // Delivery: kapida (at the door)
      const tmpl = TEMPLATES.paymentMethodButtons;
      await whatsappService.sendInteractiveButtons(
        ctx.tenantId,
        ctx.conversationId,
        tmpl.body,
        tmpl.buttons.filter(keep),
      );
    }
  }

  private async saveAddressAndProceed(ctx: FlowContext, name: string): Promise<ConversationPhase> {
    const { tenantId, conversationId, conversation } = ctx;

    const customerLat = conversation.customerLat;
    const customerLng = conversation.customerLng;
    const nearestStoreId = conversation.nearestStoreId;

    const order = await this.getActiveOrder(ctx);
    const address = order?.deliveryAddress || '';

    if (customerLat && customerLng && nearestStoreId && address && name) {
      await savedAddressService.create(tenantId, conversation.customerPhone, {
        name,
        address,
        lat: customerLat,
        lng: customerLng,
        storeId: nearestStoreId,
      });
      await this.sendText(ctx, TEMPLATES.addressSaved(name));
    } else {
      logger.warn({ tenantId, conversationId }, 'Missing geo data for address save');
      await this.sendText(ctx, TEMPLATES.addressNotSaved);
    }

    await prisma.conversation.update({
      where: { id: conversationId },
      data: { flowSubState: null },
    });
    await this.sendPaymentButtons(ctx);
    return 'PAYMENT_METHOD_SELECTION';
  }

  private async getActiveOrder(ctx: FlowContext) {
    const orderId = ctx.conversation.activeOrderId;
    if (!orderId) return null;

    return prisma.order.findFirst({
      where: { id: orderId, tenantId: ctx.tenantId, status: 'DRAFT' },
      include: { items: true },
    });
  }

  /**
   * A choice changed inside a configured pack after the summary ("swap the
   * cazip for a margherita", "ikinci menüde su yerine ayran olsun"). Applied
   * here, deterministically: through the NLU the pack came back as `keep`,
   * which never applies option selections, and the reply said "noted" while
   * the cart stayed the same (28.11.2026 copy-env runs, 55 scenarios).
   * Returns true when the cart changed and the new summary was sent.
   */
  private async tryConfiguredOptionSwap(ctx: FlowContext, raw: string): Promise<boolean> {
    if (ctx.message.kind !== 'TEXT' || !raw.trim()) return false;
    try {
      const order = await this.getDraftOrder(ctx);
      const items = (order?.items ?? []) as any[];
      if (!order || items.length === 0 || !items.some((i) => Array.isArray(i.optionsJson) && i.optionsJson.length > 0)) {
        return false;
      }
      const menus = new Map<string, any>();
      for (const it of items) {
        if (!menus.has(it.menuItemId)) {
          menus.set(
            it.menuItemId,
            await prisma.menuItem.findUnique({
              where: { id: it.menuItemId },
              include: { optionGroups: { include: { group: { include: { options: true } } } } },
            }),
          );
        }
      }
      const lines: SwapLine[] = items.map((it) => ({
        options: Array.isArray(it.optionsJson) ? (it.optionsJson as any[]) : [],
        groups: ((menus.get(it.menuItemId)?.optionGroups ?? []) as any[]).map((og) => ({
          name: og.group.name,
          options: (og.group.options ?? []).map((o: any) => ({ name: o.name, priceDelta: Number(o.priceDelta) || 0 })),
        })),
      }));
      // The slot changed / chosen last ("hayır köri olsun" right after a change
      // means that slot — TR-060, EN-360)
      let hint: { lineIdx: number; optionIdx: number } | null = null;
      try {
        const last = JSON.parse((await redis.get(`conv:lastslot:${ctx.conversationId}`)) || 'null');
        const li = last ? items.findIndex((i) => i.id === last.itemId) : -1;
        if (li >= 0) hint = { lineIdx: li, optionIdx: Number(last.optionIdx) };
      } catch {
        hint = null;
      }
      const swaps = parseConfiguredOptionSwap(raw, lines, hint);
      if (!swaps) return false;

      const byLine = new Map<number, typeof swaps>();
      for (const sw of swaps) byLine.set(sw.lineIdx, [...(byLine.get(sw.lineIdx) ?? []), sw]);
      for (const [idx, list] of byLine) {
        const it = items[idx];
        const opts = [...(it.optionsJson as any[])].map((o) => ({ ...o }));
        let unit = Number(it.unitPrice);
        for (const sw of list) {
          const prev = opts[sw.optionIdx];
          unit += sw.to.priceDelta - (Number(prev?.priceDelta) || 0);
          opts[sw.optionIdx] = { ...prev, groupName: sw.groupName, optionName: sw.to.name, priceDelta: sw.to.priceDelta };
        }
        await prisma.orderItem.update({ where: { id: it.id }, data: { optionsJson: opts, unitPrice: unit } });
        it.optionsJson = opts;
        it.unitPrice = unit;
      }
      const total = items.reduce((sum, it) => sum + Number(it.unitPrice) * it.qty, 0);
      await prisma.order.update({ where: { id: order.id }, data: { totalPrice: total } });
      (order as any).totalPrice = total;
      const lastSwap = swaps[swaps.length - 1];
      await redis
        .set(`conv:lastslot:${ctx.conversationId}`, JSON.stringify({ itemId: items[lastSwap.lineIdx].id, optionIdx: lastSwap.optionIdx }), 'EX', 1800)
        .catch(() => undefined);
      logger.info(
        { tenantId: ctx.tenantId, conversationId: ctx.conversationId, swaps: swaps.map((x) => `${x.from}>${x.to.name}`) },
        'Pack choice changed after summary',
      );
      await this.sendOrderConfirmButtons(ctx, `Güncellendi! Güncel siparişiniz:\n\n${this.buildOrderSummary(order)}`);
      return true;
    } catch (err) {
      logger.warn({ err, conversationId: ctx.conversationId }, 'Pack choice change failed — falling back to NLU');
      return false;
    }
  }

  /**
   * An optional extra named for a cart line at the summary ("add extra cheddar
   * on the acili", "hıfaiiye cheddar yok vazgeçtim"). The menu has it as an
   * optional group (+60 TL); through the NLU it became a note or "we don't
   * have that" (28.11.2026 copy-env: 14 scenarios). See nlu/option-swap.
   */
  private async tryOptionalExtraToggle(ctx: FlowContext, raw: string): Promise<boolean> {
    if (ctx.message.kind !== 'TEXT' || !raw.trim()) return false;
    try {
      const order = await this.getDraftOrder(ctx);
      const items = (order?.items ?? []) as any[];
      if (!order || items.length === 0) return false;
      const menus = new Map<string, any>();
      for (const it of items) {
        if (!menus.has(it.menuItemId)) {
          menus.set(
            it.menuItemId,
            await prisma.menuItem.findUnique({
              where: { id: it.menuItemId },
              include: { optionGroups: { include: { group: { include: { options: true } } } } },
            }),
          );
        }
      }
      const lines: ToggleLine[] = items.map((it) => ({
        name: it.menuItemName,
        qty: it.qty,
        options: Array.isArray(it.optionsJson) ? (it.optionsJson as any[]) : [],
        optionalGroups: ((menus.get(it.menuItemId)?.optionGroups ?? []) as any[])
          .filter((og) => !og.group.required)
          .map((og) => ({
            name: og.group.name,
            options: (og.group.options ?? []).map((o: any) => ({ name: o.name, priceDelta: Number(o.priceDelta) || 0 })),
          })),
      }));
      if (!lines.some((l) => l.optionalGroups.length > 0)) return false;
      const tg = parseOptionalToggle(raw, lines, { allowSplit: true });
      if (!tg) return false;
      const it = items[tg.lineIdx];
      // "meat fivelardan birine ekstra cheddar": one unit of a 2x line gets the
      // extra — the line goes down by 1, a new 1x line carries the extra
      // (TR-370, EN-282, TR-412)
      if (tg.split && tg.mode === 'add' && it.qty > 1) {
        const base = Array.isArray(it.optionsJson) ? [...(it.optionsJson as any[])] : [];
        await prisma.orderItem.update({ where: { id: it.id }, data: { qty: it.qty - 1 } });
        const created = await prisma.orderItem.create({
          data: {
            orderId: order.id,
            menuItemId: it.menuItemId,
            menuItemName: it.menuItemName,
            qty: 1,
            unitPrice: Number(it.unitPrice) + tg.option.priceDelta,
            optionsJson: [...base, { groupName: tg.groupName, optionName: tg.option.name, priceDelta: tg.option.priceDelta }],
            extrasJson: it.extrasJson ?? Prisma.JsonNull,
            notes: it.notes ?? null,
          },
        });
        it.qty -= 1;
        items.push(created);
        const total = items.reduce((sum, x) => sum + Number(x.unitPrice) * x.qty, 0);
        await prisma.order.update({ where: { id: order.id }, data: { totalPrice: total } });
        (order as any).items = items;
        (order as any).totalPrice = total;
        await this.sendOrderConfirmButtons(ctx, `Güncellendi! Güncel siparişiniz:\n\n${this.buildOrderSummary(order)}`);
        return true;
      }
      let opts = Array.isArray(it.optionsJson) ? [...(it.optionsJson as any[])] : [];
      let unit = Number(it.unitPrice);
      if (tg.mode === 'add') {
        opts.push({ groupName: tg.groupName, optionName: tg.option.name, priceDelta: tg.option.priceDelta });
        unit += tg.option.priceDelta;
      } else {
        const idx = opts.map((o) => o.optionName).lastIndexOf(tg.option.name);
        if (idx < 0) return false;
        unit -= Number(opts[idx].priceDelta) || 0;
        opts = opts.filter((_o, k) => k !== idx);
      }
      await prisma.orderItem.update({
        where: { id: it.id },
        data: { optionsJson: opts.length > 0 ? opts : Prisma.JsonNull, unitPrice: unit },
      });
      it.optionsJson = opts.length > 0 ? opts : null;
      it.unitPrice = unit;
      const total = items.reduce((sum, x) => sum + Number(x.unitPrice) * x.qty, 0);
      await prisma.order.update({ where: { id: order.id }, data: { totalPrice: total } });
      (order as any).totalPrice = total;
      logger.info({ conversationId: ctx.conversationId, mode: tg.mode, option: tg.option.name, line: it.menuItemName }, 'Optional extra toggled at summary');
      await this.sendOrderConfirmButtons(ctx, `Güncellendi! Güncel siparişiniz:\n\n${this.buildOrderSummary(order)}`);
      return true;
    } catch (err) {
      logger.warn({ err, conversationId: ctx.conversationId }, 'Optional extra toggle failed — falling back to NLU');
      return false;
    }
  }

  /**
   * Current draft order, looked up by conversation rather than by the possibly
   * stale activeOrderId snapshot on ctx.conversation. Used by the answer layer
   * and the flow-order guards, which run right after the NLU may have created
   * or replaced the draft in this same turn.
   */
  private async getDraftOrder(ctx: FlowContext) {
    const byId = await this.getActiveOrder(ctx);
    if (byId) return byId;

    return prisma.order.findFirst({
      where: { tenantId: ctx.tenantId, conversationId: ctx.conversationId, status: 'DRAFT' },
      orderBy: { createdAt: 'desc' },
      include: { items: true },
    });
  }

  /**
   * Seamless addition: transfer draft items to active order, handle payment delta
   */
  private async handleSeamlessAddition(
    ctx: FlowContext,
    activeOrder: any,
    draftOrderId: string,
  ): Promise<ConversationPhase> {
    const { tenantId, conversationId } = ctx;

    const draft = await prisma.order.findFirst({
      where: { id: draftOrderId, tenantId },
      include: { items: true },
    });

    if (!draft || draft.items.length === 0) {
      // CATCH-ALL FIX: nothing to add is not a reason to greet again.
      if (!(await this.answerConversationally(ctx, ctx.message.text || ''))) {
        await this.sendText(ctx, 'Siparişinize eklenecek bir şey bulamadım. Ne eklemek istersiniz?');
      }
      return 'IDLE';
    }

    // Validate: READY status only allows isReadyFood items
    if (activeOrder.status === 'READY') {
      const itemMenuIds = draft.items.map((i: any) => i.menuItemId);
      const menuItems = await prisma.menuItem.findMany({
        where: { id: { in: itemMenuIds }, tenantId },
        select: { id: true, name: true, isReadyFood: true },
      });
      const nonReadyItems = menuItems.filter((mi) => !mi.isReadyFood);
      if (nonReadyItems.length > 0) {
        const names = nonReadyItems.map((i) => i.name).join(', ');
        await this.sendText(ctx, TEMPLATES.additionReadyFoodOnly(names));
        await prisma.orderItem.deleteMany({ where: { orderId: draftOrderId } });
        await prisma.order.delete({ where: { id: draftOrderId } });
        return 'IDLE';
      }
    }

    const itemsToAdd = draft.items.map((item: any) => ({
      menuItemId: item.menuItemId,
      menuItemName: item.menuItemName,
      qty: item.qty,
      unitPrice: Number(item.unitPrice),
      optionsJson: item.optionsJson,
      extrasJson: item.extrasJson,
      notes: item.notes,
    }));

    const additionTotal = itemsToAdd.reduce(
      (sum, i) => sum + i.unitPrice * i.qty, 0
    );

    // Add items to the active order
    const updatedOrder = await orderService.addItemsToOrder(
      tenantId, activeOrder.id, itemsToAdd
    );

    // Clean up draft
    await prisma.orderItem.deleteMany({ where: { orderId: draftOrderId } });
    await prisma.order.delete({ where: { id: draftOrderId } });

    const addedItemsSummary = itemsToAdd
      .map(i => `${i.qty}x ${i.menuItemName}`)
      .join(', ');

    // Check if original payment was online credit card
    const wasOnline = await this.wasOriginalPaymentOnline(tenantId, activeOrder.id);

    if (wasOnline) {
      try {
        const payment = await orderPaymentService.initiateAdditionPayment(
          tenantId, activeOrder.id, conversationId,
          ctx.conversation.customerPhone,
          additionTotal,
          itemsToAdd.map(i => ({ menuItemName: i.menuItemName, qty: i.qty, unitPrice: i.unitPrice })),
        );
        await this.sendText(ctx, TEMPLATES.seamlessAdditionPaymentNeeded(
          activeOrder.orderNumber || 0,
          addedItemsSummary,
          additionTotal,
          payment.checkoutFormUrl || '',
          updatedOrder.totalPrice,
        ));
      } catch (err) {
        logger.warn({ err, tenantId, orderId: activeOrder.id }, 'Addition payment failed, notifying without payment link');
        await this.sendText(ctx, TEMPLATES.seamlessAdditionConfirmed(
          activeOrder.orderNumber || 0,
          addedItemsSummary,
          additionTotal,
          updatedOrder.totalPrice,
        ));
      }
    } else {
      await this.sendText(ctx, TEMPLATES.seamlessAdditionConfirmed(
        activeOrder.orderNumber || 0,
        addedItemsSummary,
        additionTotal,
        updatedOrder.totalPrice,
      ));
    }

    await inboxService.updateConversationPhase(
      tenantId, conversationId, 'ORDER_CONFIRMED', null,
    );
    return 'ORDER_CONFIRMED';
  }

  /**
   * Payment change: customer wants to switch from cash/card-at-door to online payment
   */
  private async handlePaymentChangeRequest(
    ctx: FlowContext,
    activeOrder: any,
  ): Promise<ConversationPhase> {
    const { tenantId, conversationId } = ctx;

    // Already paid online — nothing to change
    const wasOnline = await this.wasOriginalPaymentOnline(tenantId, activeOrder.id);
    if (wasOnline) {
      await this.sendText(ctx, 'Siparişiniz zaten online ödeme ile onaylandı.');
      return 'ORDER_CONFIRMED';
    }

    try {
      const payment = await orderPaymentService.initiateCardPayment(
        tenantId,
        activeOrder.id,
        conversationId,
        ctx.conversation.customerPhone,
      );

      if (payment.checkoutFormUrl) {
        const total = Number(activeOrder.totalPrice);
        await this.sendText(
          ctx,
          TEMPLATES.paymentChangeLinkSent(
            activeOrder.orderNumber || 0,
            total,
            payment.checkoutFormUrl,
          ),
        );

        // Mark sub-state so handleOrderConfirmed knows we're waiting for payment
        await prisma.conversation.update({
          where: { id: conversationId },
          data: { flowSubState: 'PAYMENT_CHANGE_PENDING' },
        });
        await inboxService.updateConversationPhase(
          tenantId, conversationId, 'ORDER_CONFIRMED', activeOrder.id,
        );
        return 'ORDER_CONFIRMED';
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn({ err: errMsg, tenantId, orderId: activeOrder.id }, 'Payment change link creation failed');
    }

    await this.sendText(ctx, 'Online ödeme linki oluşturulamadı. Mevcut ödeme yönteminiz geçerli olmaya devam edecektir.');
    return 'ORDER_CONFIRMED';
  }

  private async wasOriginalPaymentOnline(tenantId: string, orderId: string): Promise<boolean> {
    const payment = await prisma.orderPayment.findFirst({
      where: { tenantId, orderId, method: 'CREDIT_CARD', status: 'SUCCESS' },
    });
    return !!payment;
  }

  /**
   * Mid-flow cart edit while the customer is on a post-confirm step
   * (DELIVERY_TYPE_SELECTION, LOCATION_REQUEST, ADDRESS_SELECTION,
   * PAYMENT_METHOD_SELECTION).
   *
   * Only an EXPLICIT edit that names a menu item reaches the NLU. Everything
   * else (addresses, directions, complaints, payment questions) is handled by
   * the step itself: sending those to the NLU added a "2'li Pizza Menu" for
   * "Hayalim kent e gidecek" and again for "Yanlis oldu" (High Five, 30.08).
   * A real change is recorded so "geri al" / "yanlis oldu" can undo it.
   */
  private async tryMidFlowAddition(
    ctx: FlowContext,
    phase: ConversationPhase,
  ): Promise<{ handled: boolean; nextPhase?: ConversationPhase }> {
    const { tenantId, conversationId, message, payload } = ctx;
    const raw = (message.text || '').trim();
    if (message.kind !== 'TEXT' || !raw || !message.id) return { handled: false };
    if (payload.interactive?.buttonReply?.id || payload.interactive?.listReply?.id) return { handled: false };

    const match = await this.findMenuMatch(ctx, raw);
    if (!isExplicitMidFlowEdit(raw, match.matched)) {
      // A product named without clear add wording: ask. Never add it silently,
      // and never drop it and re-send the step prompt as if nothing was said.
      if (match.name && isMidFlowItemMention(raw, match.matched)) {
        await this.writeFlowMeta(conversationId, {
          pendingMidFlowAdd: { text: raw.substring(0, 300), phase, at: new Date().toISOString() },
        });
        await whatsappService.sendInteractiveButtons(
          tenantId,
          conversationId,
          TEMPLATES.midFlowAddAsk(match.name),
          TEMPLATES.midFlowAddButtons,
        );
        return { handled: true, nextPhase: phase };
      }
      logger.info({ tenantId, conversationId, phase, menuMatch: match.matched }, 'Mid-flow text not treated as order edit');
      return { handled: false };
    }
    return this.runMidFlowEdit(ctx, phase, raw);
  }

  /** Run an explicit cart edit through the NLU after the order was confirmed (recorded for undo). */
  private async runMidFlowEdit(
    ctx: FlowContext,
    phase: ConversationPhase,
    raw: string,
  ): Promise<{ handled: boolean; nextPhase?: ConversationPhase }> {
    const { tenantId, conversationId, message } = ctx;

    // Capture everything about the cart BEFORE the NLU runs — nothing read from
    // `beforeOrder` afterwards may be trusted to still describe the old cart.
    const beforeOrder = await this.getDraftOrder(ctx);
    const before = beforeOrder ? this.snapshotCart(beforeOrder) : [];
    const beforeSig = beforeOrder ? this.cartSignature(before, beforeOrder.notes) : '';
    const beforeTotal = beforeOrder ? Number(beforeOrder.totalPrice) : 0;
    const beforeNotes: string | null = beforeOrder?.notes ?? null;

    // Past review a category listing may answer, but never takes a pack out of the cart.
    const result = await nluOrchestratorService.processMessage(
      tenantId, conversationId, message.id, normalizeTr(raw), { allowCartChange: false },
    );
    // LLM unavailable: the step re-prompts itself — never go silent here.
    if (result.needsAgentHandoff) return { handled: false };

    const afterOrder = result.draftOrderId
      ? await prisma.order.findFirst({
          where: { id: result.draftOrderId, tenantId, status: 'DRAFT' },
          include: { items: true },
        })
      : await this.getDraftOrder(ctx);

    // The customer is past review: an NLU pass must never silently empty the order.
    if (beforeOrder && before.length > 0 && (!afterOrder || afterOrder.items.length === 0)) {
      const restored = await this.recreateDraft(ctx, { ...beforeOrder, totalPrice: beforeTotal, notes: beforeNotes }, before, phase);
      logger.warn({ tenantId, conversationId, phase }, 'Mid-flow NLU emptied the cart — draft restored');
      await this.sendText(ctx, `Hangi ürünü çıkaralım? Lütfen ürün adını yazın.\n\n${this.buildOrderSummary(restored)}`);
      return { handled: true };
    }

    // A newly named bundle with required options: run the option list. The old
    // code dropped it and left a bundle without options in the cart.
    if (result.pendingOptionSelection && result.draftOrderId) {
      await prisma.conversation.update({
        where: { id: conversationId },
        data: { flowSubState: 'OPTION_SELECTION', activeOrderId: result.draftOrderId },
      });
      ctx.conversation.activeOrderId = result.draftOrderId;
      await this.sendOptionSelectionList(ctx, result.pendingOptionSelection);
      return { handled: true, nextPhase: 'ORDER_COLLECTING' };
    }

    // A real change (not `itemsExtracted`, which is also true for keep-only extractions)
    if (afterOrder && result.draftOrderId && result.confirmationMessage) {
      // createDraftOrder recomputes the total from the lines, which silently
      // dropped a pickup discount granted earlier.
      if (afterOrder.discountPercent && afterOrder.discountPercent > 0) {
        const subtotal = afterOrder.items.reduce((s: number, i: any) => s + Number(i.unitPrice) * i.qty, 0);
        const discountAmount = Math.round(subtotal * afterOrder.discountPercent) / 100;
        await prisma.order.update({
          where: { id: afterOrder.id },
          data: { totalPrice: subtotal - discountAmount, discountAmount },
        });
        (afterOrder as any).totalPrice = subtotal - discountAmount;
      }

      const afterSig = this.cartSignature(this.snapshotCart(afterOrder), afterOrder.notes);
      if (beforeOrder && afterOrder.id === beforeOrder.id && afterSig !== beforeSig) {
        await this.pushMidFlowChange(conversationId, {
          v: 1,
          orderId: afterOrder.id,
          phase,
          messageId: message.id,
          at: new Date().toISOString(),
          before,
          beforeTotal,
          beforeNotes,
          afterSignature: afterSig,
        });
      } else if (beforeOrder && afterOrder.id !== beforeOrder.id) {
        logger.warn(
          { tenantId, conversationId, before: beforeOrder.id, after: afterOrder.id },
          'Mid-flow edit touched a different draft — not recorded for undo',
        );
      }
      if (ctx.conversation.activeOrderId !== afterOrder.id) {
        await inboxService.updateConversationPhase(tenantId, conversationId, phase, afterOrder.id);
        ctx.conversation.activeOrderId = afterOrder.id;
      }
      await this.sendText(
        ctx,
        `Güncellendi! Güncel siparişiniz:\n\n${this.buildOrderSummary(afterOrder)}\n\n${TEMPLATES.midFlowUndoHint}`,
      );
      return { handled: true };
    }

    if (result.clarificationQuestion && !result.weakClarification) {
      await this.sendText(ctx, result.clarificationQuestion);
      return { handled: true };
    }

    return { handled: false };
  }

  /**
   * Answer to "X siparisinize eklensin mi?": the buttons, or a bare evet/hayir
   * while that question is open. Returns null when the message is not an answer.
   */
  private async interceptMidFlowAddAnswer(ctx: FlowContext, phase: ConversationPhase): Promise<ConversationPhase | null> {
    const { message, payload, conversationId } = ctx;
    const buttonId = payload.interactive?.buttonReply?.id;
    let answer: 'yes' | 'no' | null = buttonId === 'mid_add_yes' ? 'yes' : buttonId === 'mid_add_no' ? 'no' : null;
    if (!answer) {
      if (message.kind !== 'TEXT' || buttonId || payload.interactive?.listReply?.id) return null;
      const ws = foldedWords(message.text || '');
      if (ws.length === 0 || ws.length > 2) return null;
      if (ws.every((w) => ['evet', 'ekle', 'ekleyin', 'olur', 'tamam', 'lutfen'].includes(w))) answer = 'yes';
      else if (ws.every((w) => ['hayir', 'istemiyorum', 'eklemeyin', 'gerek', 'yok'].includes(w))) answer = 'no';
      else return null;
    }

    const meta = await this.readFlowMeta(conversationId);
    const pending = meta.pendingMidFlowAdd;
    const fresh =
      !!pending && typeof pending.text === 'string' && Date.now() - Date.parse(pending.at) < MID_FLOW_UNDO_TTL_MS;
    if (!fresh) {
      // A plain "evet" with no open question belongs to the step itself.
      if (!buttonId) return null;
      if (pending) await this.writeFlowMeta(conversationId, { pendingMidFlowAdd: undefined });
      return this.repromptCurrentStep(ctx, phase);
    }
    // Yazili "tamam/olur/evet" yalniz sorunun SORULDUGU adimda cevaptir. Musteri
    // soruyu gecip pin/adres/odeme adimina ilerlediyse sonraki "tamam" o adimin
    // cevabidir; eskiden 30 dk icindeki her "tamam" urunu sessizce ekliyordu.
    if (!buttonId && pending.phase && pending.phase !== phase) {
      await this.writeFlowMeta(conversationId, { pendingMidFlowAdd: undefined });
      return null;
    }
    await this.writeFlowMeta(conversationId, { pendingMidFlowAdd: undefined });

    if (answer === 'no') {
      await this.sendText(ctx, TEMPLATES.midFlowAddDeclined);
      return this.repromptCurrentStep(ctx, phase);
    }
    const mid = await this.runMidFlowEdit(ctx, phase, pending.text);
    if (mid.nextPhase) return mid.nextPhase;
    if (!mid.handled) {
      await this.sendText(ctx, 'Bu ürünü siparişinize ekleyemedim. Eklemek istediğiniz ürünün adını yazar mısınız?');
    }
    return this.repromptCurrentStep(ctx, phase);
  }

  /**
   * A bundle with required options: interactive list + OPTION_SELECTION, then
   * answer a payment question from the SAME message. "2'li pizza menu istiyorum.
   * IBAN ve odeyecegim miktari yazar misiniz" got only the list (High Five, 30.08).
   */
  private async startOptionSelection(
    ctx: FlowContext,
    result: { draftOrderId?: string; pendingOptionSelection?: OptionSelectionRequest },
  ): Promise<ConversationPhase | null> {
    if (!result.pendingOptionSelection) return null;
    const activeOrderId = result.draftOrderId || ctx.conversation.activeOrderId;
    await prisma.conversation.update({
      where: { id: ctx.conversationId },
      data: { flowSubState: 'OPTION_SELECTION', activeOrderId },
    });
    ctx.conversation.activeOrderId = activeOrderId;
    ctx.conversation.flowSubState = 'OPTION_SELECTION';
    // The message that opened the pack also names its picks and the model left
    // them out («four cheese» answering our «2'li Gurme Pizza + Tatlı» offer:
    // the pack opened at step 1 and Dört Peynirli was lost — holdout2 HEN-110).
    // Only for a line with no pick yet and never for a question: the same
    // message is then read as the step's answer.
    if (activeOrderId && (await this.openingMessageNamesPicks(ctx, activeOrderId))) {
      // the step's own phase (ORDER_REVIEW once the pack is complete — review 30.11)
      return this.handleOrderCollecting(ctx);
    }
    await this.sendOptionSelectionList(ctx, result.pendingOptionSelection);
    await this.tryAnswerPaymentQuestion(ctx, ctx.message.text || '', 'ORDER_COLLECTING');
    return null;
  }

  private async openingMessageNamesPicks(ctx: FlowContext, orderId: string): Promise<boolean> {
    const raw = ctx.message.text || '';
    if (ctx.message.kind !== 'TEXT' || !raw.trim() || ctx.payload.interactive?.listReply || ctx.payload.interactive?.buttonReply) return false;
    const open = await this.findLineNeedingOptions(orderId);
    if (!open?.missing) return false;
    if (((open.orderItem.optionsJson as any[]) || []).length > 0) return false;
    const opts = open.missing.options.map((o) => ({ name: o.name, group: open.missing!.groupName }));
    if (hasNegation(raw) || isQuestionNotPick(raw, { options: opts })) return false;
    // the step reads it with parseOptionEdit: only what it would ADD counts
    // («2'li gurme pizza instead, dört peynirli» — second review 30.11)
    const picks = parseOptionEdit(raw, opts).add;
    if (picks.length === 0) return false;
    // «1 dört peynirli ve 1 tane 2'li gurme pizza»: the pick name is also a line
    // of its own from this message — a separate pizza, not the pack's first one.
    const lines = await prisma.orderItem.findMany({ where: { orderId } });
    // matched like a pick, not by equal text: «Dört Peynirli Pizza» line vs the «Dört Peynirli» option
    const own = (Array.isArray(lines) ? lines : []).filter((l: any) => l.id !== open.orderItem.id).map((l: any) => String(l.menuItemName || ''));
    return !picks.some((p) => own.some((n) => parseOptionPicks(n, [{ name: p }]).length > 0));
  }

  /** Re-send the option list for the bundle line that still misses a required option. */
  /**
   * The first order line (in cart order) whose required option steps are not
   * all chosen yet, with its menu item, its 1-based position among the lines
   * of the same product and the first open step. Null when every line is
   * complete or the lines cannot be read (callers then use the newest line).
   */
  private async findLineNeedingOptions(orderId: string): Promise<{
    orderItem: Prisma.OrderItemGetPayload<object>;
    menuItem: MenuItemWithGroups;
    position: number;
    missing: { groupName: string; selected: number; options: Array<{ id: string; name: string; priceDelta: number }> } | null;
  } | null> {
    try {
      const lines = await prisma.orderItem.findMany({ where: { orderId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
      if (!Array.isArray(lines) || lines.length === 0) return null;
      const menus = new Map<string, MenuItemWithGroups | null>();
      const seen = new Map<string, number>();
      for (const line of lines) {
        seen.set(line.menuItemId, (seen.get(line.menuItemId) ?? 0) + 1);
        if (!menus.has(line.menuItemId)) {
          menus.set(
            line.menuItemId,
            await prisma.menuItem.findUnique({
              where: { id: line.menuItemId },
              include: { optionGroups: { include: { group: { include: { options: true } } } } },
            }),
          );
        }
        const menuItem = menus.get(line.menuItemId);
        if (!menuItem?.optionGroups) continue;
        const current = (line.optionsJson as any[]) || [];
        for (const og of menuItem.optionGroups) {
          if (!og.group.required) continue;
          const selected = current.filter((co: any) => co.groupName === og.group.name).length;
          if (selected < (og.group.minSelect || 1)) {
            return {
              orderItem: line,
              menuItem,
              position: seen.get(line.menuItemId)!,
              missing: {
                groupName: og.group.name,
                selected,
                options: og.group.options.map((o) => ({
                  id: `opt_${o.name.substring(0, 20).replace(/\s/g, '_')}`,
                  name: o.name,
                  priceDelta: Number(o.priceDelta),
                })),
              },
            };
          }
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Pack change while its choices are asked (see nlu/pack-switch). Returns the
   * next phase when the line was switched, else null.
   */
  private async tryPackSwitchDuringOptions(
    ctx: FlowContext,
    orderId: string,
    raw: string,
    opts: { line?: any; fromSummary?: boolean } = {},
  ): Promise<ConversationPhase | null> {
    try {
      const folded = foldTr(raw);
      if (textHasQuestionSignal(raw) && !/\b(change|switch|degistir\w*|gecelim|gecebilir\w*|make it|cevir\w*)\b/.test(folded)) return null;
      const target = opts.line ? null : await this.findLineNeedingOptions(orderId);
      const line =
        opts.line ?? target?.orderItem ?? (await prisma.orderItem.findFirst({ where: { orderId }, orderBy: { createdAt: 'desc' } }));
      if (!line) return null;
      const current = await prisma.menuItem.findUnique({ where: { id: line.menuItemId } });
      if (!current) return null;
      const packs = await prisma.menuItem.findMany({
        where: { tenantId: ctx.tenantId, versionId: (current as any).versionId, isActive: true },
        select: { id: true, name: true, basePrice: true },
      });
      const next = findPackSwitch(raw, line.menuItemName, packs as Array<{ id: string; name: string; basePrice: any }>);
      if (!next) return null;
      const nextItem = await prisma.menuItem.findUnique({
        where: { id: next.id },
        include: { optionGroups: { include: { group: { include: { options: true } } } } },
      });
      if (!nextItem) return null;

      // Keep the picks the new pack has room for: the same group by its base
      // name ("Efsane Pizza Seçimi (2x)" = "(3x)"), the same option, or the
      // same product in the other size ("İtaliano Yarım" → "İtaliano Tam") —
      // picks were all dropped before (TR-408, TR-413, TR-122, TR-007).
      const groupBase = (n: string) => foldTr(n).replace(/\s*\(\d+x\)\s*$/, '').trim();
      const sizeBase = (n: string) => foldTr(n).replace(/\s+(yarim|tam)$/, '').trim();
      const kept: Array<{ groupName: string; optionName: string; priceDelta: number }> = [];
      for (const co of ((line.optionsJson as any[]) || [])) {
        const og =
          nextItem.optionGroups.find((g) => g.group.name === co.groupName) ??
          nextItem.optionGroups.find((g) => groupBase(g.group.name) === groupBase(co.groupName)) ??
          nextItem.optionGroups.find((g) => g.group.options.some((o) => sizeBase(o.name) === sizeBase(co.optionName)));
        const opt =
          og?.group.options.find((o) => o.name === co.optionName) ??
          og?.group.options.find((o) => sizeBase(o.name) === sizeBase(co.optionName));
        if (!og || !opt) continue;
        const cap = og.group.maxSelect || og.group.minSelect || 1;
        if (kept.filter((k) => k.groupName === og.group.name).length >= cap) continue;
        kept.push({ groupName: og.group.name, optionName: opt.name, priceDelta: Number(opt.priceDelta) });
      }
      // The pack's current (discounted) price, as when the NLU adds it
      const unitPrice =
        computeEffectivePrice(Number(nextItem.basePrice), nextItem as any) + kept.reduce((sum, k) => sum + k.priceDelta, 0);
      await prisma.orderItem.update({
        where: { id: line.id },
        data: {
          menuItemId: nextItem.id,
          menuItemName: nextItem.name,
          unitPrice,
          optionsJson: kept.length > 0 ? kept : Prisma.JsonNull,
        },
      });
      const allItems = await prisma.orderItem.findMany({ where: { orderId } });
      await prisma.order.update({
        where: { id: orderId },
        data: { totalPrice: allItems.reduce((sum, i) => sum + Number(i.unitPrice) * i.qty, 0) },
      });
      logger.info({ conversationId: ctx.conversationId, from: line.menuItemName, to: nextItem.name, kept: kept.length }, 'Pack switched during option step');
      await this.sendText(ctx, `Tamam, paketi *${nextItem.name}* olarak değiştirdim.`);

      if (opts.fromSummary) {
        // From the summary: the steps the new pack still needs are asked
        const still = await this.findLineNeedingOptions(orderId);
        if (still?.missing) {
          await prisma.conversation.update({ where: { id: ctx.conversationId }, data: { flowSubState: 'OPTION_SELECTION' } });
          ctx.conversation.flowSubState = 'OPTION_SELECTION';
          ctx.conversation.activeOrderId = orderId;
          await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, 'ORDER_COLLECTING', orderId);
          await this.resendOptionSelectionList(ctx);
          return 'ORDER_COLLECTING';
        }
      } else if (await this.resendOptionSelectionList(ctx)) return 'ORDER_COLLECTING';
      await prisma.conversation.update({ where: { id: ctx.conversationId }, data: { flowSubState: null, flowMetadata: null } });
      ctx.conversation.flowSubState = null;
      // The line is already changed: from here on never fall back to the NLU
      try {
        const order = await prisma.order.findFirst({ where: { id: orderId, tenantId: ctx.tenantId }, include: { items: true } });
        await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, 'ORDER_REVIEW', orderId);
        if (order) await this.sendOrderConfirmButtons(ctx, this.buildOrderSummary(order));
      } catch (err) {
        logger.warn({ err, conversationId: ctx.conversationId }, 'Pack switched; summary could not be sent');
      }
      return 'ORDER_REVIEW';
    } catch (err) {
      logger.warn({ err, conversationId: ctx.conversationId }, 'Pack switch failed');
      return null;
    }
  }

  private async resendOptionSelectionList(ctx: FlowContext): Promise<boolean> {
    try {
      const orderId = ctx.conversation.activeOrderId;
      if (!orderId) return false;
      const target = await this.findLineNeedingOptions(orderId);
      const orderItem =
        target?.orderItem ??
        (await prisma.orderItem.findFirst({
          where: { orderId },
          orderBy: { createdAt: 'desc' },
        }));
      if (!orderItem) return false;
      const menuItem =
        target?.menuItem ??
        (await prisma.menuItem.findUnique({
          where: { id: orderItem.menuItemId },
          include: { optionGroups: { include: { group: { include: { options: true } } } } },
        }));
      if (!menuItem) return false;
      const current = (orderItem.optionsJson as any[]) || [];
      for (const og of menuItem.optionGroups) {
        if (!og.group.required) continue;
        const selected = current.filter((co: any) => co.groupName === og.group.name).length;
        if (selected < (og.group.minSelect || 1)) {
          await this.sendOptionSelectionList(ctx, {
            itemName: menuItem.name,
            groupName: og.group.name.replace(/ \(\d+x\)/, ''),
            stepNumber: selected + 1,
            options: og.group.options.map((o) => ({
              id: `opt_${o.name.substring(0, 20).replace(/\s/g, '_')}`,
              name: o.name,
              priceDelta: Number(o.priceDelta),
            })),
          });
          return true;
        }
      }
      return false;
    } catch (error) {
      logger.warn({ error, conversationId: ctx.conversationId }, 'Failed to re-send option list');
      return false;
    }
  }

  // ==================== MID-FLOW UNDO ====================

  private snapshotCart(order: any): CartSnapshotLine[] {
    return (order.items || []).map((i: any) => ({
      menuItemId: i.menuItemId,
      menuItemName: i.menuItemName,
      qty: i.qty,
      unitPrice: Number(i.unitPrice),
      optionsJson: i.optionsJson ?? null,
      extrasJson: i.extrasJson ?? null,
      notes: i.notes ?? null,
    }));
  }

  /**
   * Content signature of a cart. Row ids and timestamps are excluded on purpose
   * (they change on every NLU pass), and so is the written-address staff flag.
   */
  private cartSignature(lines: CartSnapshotLine[], orderNotes: string | null | undefined): string {
    const optKey = (o: any) =>
      Array.isArray(o) ? o.map((x: any) => `${x.groupName}:${x.optionName}`).sort().join('|') : '';
    return (
      lines
        .map((l) => `${l.menuItemId}|${optKey(l.optionsJson)}|${l.qty}|${l.unitPrice.toFixed(2)}|${l.notes || ''}|${JSON.stringify(l.extrasJson ?? null)}`)
        .sort()
        .join('\n') + `#${this.stripTypedAddressNote(orderNotes) || ''}`
    );
  }

  /** Fresh read — ctx.conversation.flowMetadata is a turn-start snapshot. */
  private async readFlowMeta(conversationId: string): Promise<Record<string, any>> {
    try {
      const c = await prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { flowMetadata: true },
      });
      const parsed = JSON.parse(c?.flowMetadata || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  /** Merge into flowMetadata; other flows' keys (inactivity, parent order...) are preserved. */
  private async writeFlowMeta(conversationId: string, patch: Record<string, unknown>): Promise<void> {
    const meta: Record<string, unknown> = { ...(await this.readFlowMeta(conversationId)), ...patch };
    for (const k of Object.keys(meta)) {
      const v = meta[k];
      if (v === undefined || (Array.isArray(v) && v.length === 0)) delete meta[k];
    }
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { flowMetadata: Object.keys(meta).length > 0 ? JSON.stringify(meta) : null },
    });
  }

  /** Sepet olusmadan gelen teslimat talimatlari (en fazla 3, 2 saat saklanir). */
  private async pushPreDraftDeliveryNote(conversationId: string, note: string): Promise<void> {
    const ttlMs = 2 * 60 * 60 * 1000;
    try {
      const meta = await this.readFlowMeta(conversationId);
      const list = (Array.isArray(meta.preDraftDeliveryNotes) ? meta.preDraftDeliveryNotes : []).filter(
        (n: any) => n && typeof n.text === 'string' && Date.now() - Date.parse(n.at) < ttlMs,
      );
      const text = note.substring(0, 200);
      if (!list.some((n: any) => n.text === text)) list.push({ text, at: new Date().toISOString() });
      await this.writeFlowMeta(conversationId, { preDraftDeliveryNotes: list.slice(-3) });
    } catch (error) {
      logger.warn({ error, conversationId }, 'Failed to store pre-draft delivery note');
    }
  }

  /** Saklanan talimatlari taslak siparise "Teslimat notu:" olarak yazar ve temizler. */
  private async applyPreDraftDeliveryNotes(ctx: FlowContext, order: any): Promise<void> {
    const ttlMs = 2 * 60 * 60 * 1000;
    try {
      const meta = await this.readFlowMeta(ctx.conversationId);
      if (!Array.isArray(meta.preDraftDeliveryNotes)) return;
      const list = meta.preDraftDeliveryNotes.filter(
        (n: any) => n && typeof n.text === 'string' && Date.now() - Date.parse(n.at) < ttlMs,
      );
      await this.writeFlowMeta(ctx.conversationId, { preDraftDeliveryNotes: undefined });
      for (const n of list) {
        if (!String(order?.notes || '').includes(n.text)) {
          await this.appendOrderNote(order, `Teslimat notu: ${n.text}`);
        }
      }
    } catch (error) {
      logger.warn({ error, conversationId: ctx.conversationId }, 'Failed to apply pre-draft delivery notes');
    }
  }

  private async pushMidFlowChange(conversationId: string, rec: MidFlowChangeRecord): Promise<void> {
    try {
      const meta = await this.readFlowMeta(conversationId);
      const list: MidFlowChangeRecord[] = (Array.isArray(meta.midFlowChanges) ? meta.midFlowChanges : []).filter(
        (r: MidFlowChangeRecord) => r && r.orderId === rec.orderId && Date.now() - Date.parse(r.at) < MID_FLOW_UNDO_TTL_MS,
      );
      list.push(rec);
      await this.writeFlowMeta(conversationId, { midFlowChanges: list.slice(-MID_FLOW_UNDO_MAX) });
    } catch (error) {
      logger.warn({ error, conversationId }, 'Failed to record mid-flow change');
    }
  }

  private async interceptMidFlowUndo(ctx: FlowContext, phase: ConversationPhase): Promise<ConversationPhase | null> {
    const { message, payload } = ctx;
    if (message.kind !== 'TEXT' || payload.interactive?.buttonReply?.id || payload.interactive?.listReply?.id) {
      return null;
    }
    const kind = isUndoLastChangeIntent(message.text || '');
    if (!kind) return null;
    return this.handleMidFlowUndo(ctx, phase, kind);
  }

  /**
   * Undo the last recorded mid-flow cart change. Returns null when the message
   * is not handled ('soft' with no change right before it → the caller's
   * normal branches run). Never runs the NLU, never cancels the order.
   */
  private async handleMidFlowUndo(
    ctx: FlowContext,
    phase: ConversationPhase,
    kind: 'undo' | 'soft',
  ): Promise<ConversationPhase | null> {
    const { tenantId, conversationId, message } = ctx;
    const draft = await this.getActiveOrder(ctx);
    if (!draft || draft.items.length === 0) {
      if (kind === 'soft') return null;
      await this.sendText(ctx, TEMPLATES.orderEmpty);
      return 'IDLE';
    }

    const meta = await this.readFlowMeta(conversationId);
    const all: MidFlowChangeRecord[] = Array.isArray(meta.midFlowChanges) ? meta.midFlowChanges : [];
    const live = all.filter(
      (r) => r && r.orderId === draft.id && Date.now() - Date.parse(r.at) < MID_FLOW_UNDO_TTL_MS,
    );
    const rec = live[live.length - 1];

    if (kind === 'soft') {
      // A bare "istemiyorum" only undoes a change made by the immediately previous message.
      if (!rec) return null;
      const prevIn = await prisma.message.findFirst({
        where: { conversationId, tenantId, direction: 'IN', id: { not: message.id } },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (!prevIn || prevIn.id !== rec.messageId) return null;
    }

    const currentSig = this.cartSignature(this.snapshotCart(draft), draft.notes);
    if (!rec || rec.before.length === 0 || currentSig !== rec.afterSignature) {
      if (live.length !== all.length) await this.writeFlowMeta(conversationId, { midFlowChanges: live });
      // Nothing we can safely revert (no recent change, or the cart changed
      // since): show the cart and ask.
      await this.sendText(ctx, TEMPLATES.midFlowUndoNothing(this.buildOrderSummary(draft)));
      return this.repromptCurrentStep(ctx, phase);
    }

    // Keep a written-address flag added after the change.
    const flagPart = (draft.notes || '').split(' | ').find((p) => p.startsWith(TYPED_ADDRESS_NOTE));
    const baseNotes = this.stripTypedAddressNote(rec.beforeNotes);
    const notes = flagPart ? (baseNotes ? `${flagPart} | ${baseNotes}` : flagPart) : baseNotes;

    await prisma.$transaction(async (tx) => {
      await tx.orderItem.deleteMany({ where: { orderId: draft.id } });
      await tx.order.update({
        where: { id: draft.id },
        data: {
          // Restoring the stored total also restores a pickup discount.
          totalPrice: rec.beforeTotal,
          notes,
          items: {
            create: rec.before.map((l) => ({
              menuItemId: l.menuItemId,
              menuItemName: l.menuItemName,
              qty: l.qty,
              unitPrice: l.unitPrice,
              optionsJson: l.optionsJson ?? undefined,
              extrasJson: l.extrasJson ?? undefined,
              notes: l.notes,
            })),
          },
        },
      });
    });

    const remaining = live.slice(0, -1);
    await this.writeFlowMeta(conversationId, { midFlowChanges: remaining });
    logger.info(
      { tenantId, conversationId, orderId: draft.id, sourceMessageId: rec.messageId, phase },
      'Mid-flow change undone',
    );

    const restored = await this.getActiveOrder(ctx);
    let reply = TEMPLATES.midFlowUndoDone(this.buildOrderSummary(restored || draft), remaining.length > 0);
    if (kind === 'soft') reply += '\n\nSiparişin tamamını iptal etmek isterseniz *iptal* yazın.';
    await this.sendText(ctx, reply);
    return this.repromptCurrentStep(ctx, phase);
  }

  /** Recreate a draft the NLU deleted, pointing the conversation at it. */
  private async recreateDraft(ctx: FlowContext, source: any, lines: CartSnapshotLine[], phase: ConversationPhase) {
    const restored = await prisma.order.create({
      data: {
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        customerPhone: ctx.conversation.customerPhone,
        status: 'DRAFT',
        totalPrice: Number(source.totalPrice),
        notes: source.notes ?? null,
        deliveryType: source.deliveryType ?? null,
        deliveryAddress: source.deliveryAddress ?? null,
        discountPercent: source.discountPercent ?? null,
        discountAmount: source.discountAmount ?? null,
        storeId: source.storeId ?? null,
        items: {
          // `tenantId` / `sortOrder` are not OrderItem columns (see handleOrderReview)
          create: lines.map((l) => ({
            menuItemId: l.menuItemId,
            menuItemName: l.menuItemName,
            qty: l.qty,
            unitPrice: l.unitPrice,
            optionsJson: l.optionsJson ?? undefined,
            extrasJson: l.extrasJson ?? undefined,
            notes: l.notes,
          })),
        },
      },
      include: { items: true },
    });
    await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, phase, restored.id);
    ctx.conversation.activeOrderId = restored.id;
    return restored;
  }

  /**
   * Re-send the prompt of the step the customer is on. Never advances the flow
   * (no proceedToAddressFlow / processGeoResult / handleOrderConfirm) and writes
   * nothing. `resumeOpenQuestion` (menu request): an open "X eklensin mi?"
   * question is asked again instead of the step prompt, and a delivery address
   * waiting for confirmation is shown again with its buttons.
   */
  private async repromptCurrentStep(
    ctx: FlowContext,
    phase: ConversationPhase,
    opts: { resumeOpenQuestion?: boolean } = {},
  ): Promise<ConversationPhase> {
    const { tenantId, conversationId } = ctx;
    if (opts.resumeOpenQuestion && (await this.resendPendingMidFlowAdd(ctx, phase))) return phase;
    switch (phase) {
      case 'ORDER_COLLECTING': {
        const sub = ctx.conversation.flowSubState;
        if (sub === 'OPTION_SELECTION') {
          if (!(await this.resendOptionSelectionList(ctx))) await this.resendLastBotQuestion(ctx);
        } else if (sub === 'SEAMLESS_ADDITION') {
          // The NLU clarification for the addition is not stored anywhere else.
          await this.resendLastBotQuestion(ctx);
        } else {
          const open = await nluOrchestratorService.getOpenSpecialRequestQuestion(tenantId, conversationId);
          if (open) await this.sendText(ctx, open);
        }
        return 'ORDER_COLLECTING';
      }
      case 'ORDER_REVIEW': {
        if (ctx.conversation.flowSubState === 'UPSELL_OFFERED') {
          if (!(await this.resendUpsellOffer(ctx))) await this.resendLastBotQuestion(ctx);
          return 'ORDER_REVIEW';
        }
        const order = await this.getActiveOrder(ctx);
        if (order && order.items.length > 0) {
          await this.sendOrderConfirmButtons(ctx, this.buildOrderSummary(order));
        }
        return 'ORDER_REVIEW';
      }
      case 'DELIVERY_TYPE_SELECTION':
        return this.proceedToDeliveryTypeSelection(ctx);
      case 'LOCATION_REQUEST': {
        // The same three variants proceedToAddressFlow asks with, without its
        // side effects (a reused pin there runs processGeoResult).
        const oosGeo = await this.getFreshOutOfAreaGeo(ctx);
        if (oosGeo) return this.sendOutOfAreaOptions(ctx, oosGeo);
        const order = await this.getActiveOrder(ctx);
        if (order?.deliveryAddress) {
          await whatsappService.sendLocationRequest(
            tenantId,
            conversationId,
            TEMPLATES.locationRequestWithParked(order.deliveryAddress),
          );
          const tmpl = TEMPLATES.typedAddressContinueButtons;
          await whatsappService.sendInteractiveButtons(tenantId, conversationId, tmpl.body, tmpl.buttons);
          return 'LOCATION_REQUEST';
        }
        await whatsappService.sendLocationRequest(tenantId, conversationId, TEMPLATES.locationRequest);
        return 'LOCATION_REQUEST';
      }
      case 'ADDRESS_SELECTION': {
        const order = await this.getActiveOrder(ctx);
        if (await this.sendSavedAddressList(ctx, order?.deliveryAddress ?? null)) return 'ADDRESS_SELECTION';
        await whatsappService.sendLocationRequest(tenantId, conversationId, TEMPLATES.locationRequest);
        return 'LOCATION_REQUEST';
      }
      case 'ADDRESS_COLLECTION': {
        const order = await this.getActiveOrder(ctx);
        if (order?.deliveryAddress) {
          // After a menu dump "Bu adres dogru mu?" alone no longer says which address.
          if (opts.resumeOpenQuestion) await this.sendText(ctx, TEMPLATES.addressConfirmation(order.deliveryAddress));
          const tmpl = TEMPLATES.addressConfirmButtons;
          await whatsappService.sendInteractiveButtons(tenantId, conversationId, tmpl.body, tmpl.buttons);
        } else {
          await this.sendText(ctx, TEMPLATES.addressRequest);
        }
        return 'ADDRESS_COLLECTION';
      }
      case 'ADDRESS_SAVE_PROMPT': {
        const sub = ctx.conversation.flowSubState || 'WAITING_SAVE_CONFIRM';
        if (sub === 'WAITING_ADDRESS_NAME_CUSTOM') {
          await this.sendText(ctx, 'Lütfen adres için bir isim yazın:');
        } else {
          const tmpl = sub === 'WAITING_ADDRESS_NAME' ? TEMPLATES.askAddressNameButtons : TEMPLATES.askSaveAddressButtons;
          await whatsappService.sendInteractiveButtons(tenantId, conversationId, tmpl.body, tmpl.buttons);
        }
        return 'ADDRESS_SAVE_PROMPT';
      }
      case 'PAYMENT_METHOD_SELECTION':
        await this.sendPaymentButtons(ctx);
        return 'PAYMENT_METHOD_SELECTION';
      case 'PAYMENT_PENDING': {
        const orderId = ctx.conversation.activeOrderId;
        const pending = orderId ? await orderPaymentService.getPendingPayment(tenantId, orderId) : null;
        // An expired link is never handed out again: the method choice, as handlePaymentPending does.
        if (pending?.checkoutFormUrl && !this.isPaymentLinkExpired(pending)) {
          await this.sendText(ctx, TEMPLATES.reminderPayment(pending.checkoutFormUrl));
          return 'PAYMENT_PENDING';
        }
        if (pending?.checkoutFormUrl) await this.sendText(ctx, TEMPLATES.paymentLinkExpired);
        await this.sendPaymentButtons(ctx);
        return 'PAYMENT_METHOD_SELECTION';
      }
      case 'ORDER_CONFIRMED': {
        if (ctx.conversation.flowSubState === 'PAYMENT_CHANGE_PENDING') {
          const orderId = ctx.conversation.activeOrderId;
          const pending = orderId ? await orderPaymentService.getPendingPayment(tenantId, orderId) : null;
          if (pending?.checkoutFormUrl) {
            await this.sendText(ctx, TEMPLATES.reminderPayment(pending.checkoutFormUrl));
          }
        }
        return 'ORDER_CONFIRMED';
      }
      default:
        return phase;
    }
  }

  // ==================== WRITTEN ADDRESS / OUT OF AREA ====================

  /**
   * Did the text name a menu item? Fresh candidate search for THIS text only
   * (no carried-over context candidates).
   */
  private async menuMatchInCurrentText(ctx: FlowContext, rawText: string): Promise<boolean> {
    return (await this.findMenuMatch(ctx, rawText)).matched;
  }

  /** Strong menu match in THIS text (score >= 0.5 or a whole-word name/synonym) and the product's name. */
  private async findMenuMatch(ctx: FlowContext, rawText: string): Promise<{ matched: boolean; name: string | null }> {
    try {
      const cands = await menuCandidateService.findCandidates(ctx.tenantId, rawText);
      const best = cands.slice().sort((a, b) => b.score - a.score)[0];
      if (best && best.score >= 0.5) return { matched: true, name: best.name };
      const named = cands.find((c) => mentionsMenuItemName([c.name], c.synonymsMatched || [], rawText));
      return named ? { matched: true, name: named.name } : { matched: false, name: null };
    } catch {
      return { matched: false, name: null };
    }
  }

  /** New total of the remaining lines, a pickup discount on the order kept (review 30.11). */
  private async writeTotalKeepingDiscount(order: { id: string; discountPercent?: number | null }, rest: any[]): Promise<number> {
    const subtotal = rest.reduce((t: number, l: any) => t + Number(l.unitPrice) * Number(l.qty || 1), 0);
    const pct = Number(order.discountPercent || 0);
    if (pct > 0) {
      const discountAmount = Math.round(subtotal * pct) / 100;
      await prisma.order.update({ where: { id: order.id }, data: { totalPrice: subtotal - discountAmount, discountAmount } });
      return subtotal - discountAmount;
    }
    await prisma.order.update({ where: { id: order.id }, data: { totalPrice: subtotal } });
    return subtotal;
  }

  /**
   * «cancel the yedigun», «yedigünü çıkarın», «take out the water»: the named
   * cart line leaves the cart (or the asked count of it); two lines with that
   * name → ask which one. Unclear wording (swap, add, ingredient, question) →
   * null and the NLU reads it as before. Never a kitchen note.
   */
  private async tryCartRemoval(ctx: FlowContext, phase: ConversationPhase): Promise<ConversationPhase | null> {
    const raw = ctx.message.text || '';
    if (ctx.message.kind !== 'TEXT' || !raw.trim() || ctx.payload.interactive?.buttonReply || ctx.payload.interactive?.listReply) return null;
    const order = await this.getActiveOrder(ctx);
    const items = ((order?.items ?? []) as any[]);
    if (!order || items.length === 0) return null;
    // keyed by position: a line is one row whatever its id
    let r = parseCartRemoval(raw, items.map((i, k) => ({ id: String(k), name: String(i.menuItemName || ''), qty: Number(i.qty || 1) })));
    // the answer to our «Kaç tanesini çıkaralım?» (review 30.11): a bare count or «hepsi / all»
    const meta = await this.readFlowMeta(ctx.conversationId);
    const pend = meta.pendingRemoval as { name?: string; at?: number } | undefined;
    if (pend) {
      await this.writeFlowMeta(ctx.conversationId, { pendingRemoval: undefined });
      const fresh = typeof pend.at === 'number' && Date.now() - pend.at < 30 * 60_000;
      const k = items.findIndex((i) => String(i.menuItemName || '') === pend.name);
      const t = ` ${foldedWords(raw).join(' ')} `;
      const m = /^ (?:(\d{1,2})|(bir|one)|(iki|two)|(uc|three)|(hepsi|hepsini|tumu|tumunu|all|all of them)) ?(tane|tanesini|adet|of them)? $/.exec(t);
      if (!r && fresh && k >= 0 && m) {
        const line = items[k];
        const n = m[1] ? Number(m[1]) : m[2] ? 1 : m[3] ? 2 : m[4] ? 3 : Number(line.qty);
        if (n > 0) {
          const qty = Math.min(n, Number(line.qty));
          r = { kind: 'remove', items: [{ id: String(k), name: String(line.menuItemName), qty, all: qty >= Number(line.qty) }] };
        }
      }
    }
    if (!r) return null;
    if (r.kind === 'ask') {
      if (r.reason === 'howMany') await this.writeFlowMeta(ctx.conversationId, { pendingRemoval: { name: r.names[0], at: Date.now() } });
      await this.sendText(
        ctx,
        r.reason === 'howMany'
          ? 'Sepetinizde bu üründen birden fazla var. Kaç tanesini çıkaralım? Ürün adı ve adediyle yazar mısınız?'
          : 'Sepetinizde bu üründen birden fazla var. Hangisini çıkaralım? Seçimiyle birlikte yazar mısınız?',
      );
      return phase;
    }
    for (const it of r.items) {
      const line = items[Number(it.id)];
      if (!line) continue;
      if (it.all) await prisma.orderItem.delete({ where: { id: line.id } });
      else await prisma.orderItem.update({ where: { id: line.id }, data: { qty: Number(line.qty) - it.qty } });
    }
    const rest = items
      .map((i, k) => {
        const hit = r.items.find((x) => x.id === String(k));
        return hit ? (hit.all ? null : { ...i, qty: Number(i.qty) - hit.qty }) : i;
      })
      .filter(Boolean) as any[];
    for (const it of r.items) await this.sendText(ctx, `Tamam, *${it.name}* sepetten çıkarıldı.`);
    if (rest.length === 0) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, TEMPLATES.orderCancelled);
      return 'IDLE';
    }
    const total = await this.writeTotalKeepingDiscount(order as any, rest);
    const fresh = (await orderService.getOrder(ctx.tenantId, order.id)) ?? ({ ...order, items: rest, totalPrice: total } as any);
    await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, 'ORDER_REVIEW', order.id);
    await this.sendOrderConfirmButtons(ctx, this.buildOrderSummary(fresh));
    return 'ORDER_REVIEW';
  }

  /**
   * An answer the open pack step could not read (30.11, holdout2: 12 of 36
   * failures ended locked in a pack step). First miss: the reason and the
   * step list again. Second miss in a row on the SAME step: the options
   * numbered, with «0. Paketi sepetten çıkar» — a number or a name answers.
   */
  private async optionStepMiss(ctx: FlowContext, kind: 'next' | 'unknown'): Promise<ConversationPhase> {
    const orderId = ctx.conversation.activeOrderId;
    const open = orderId ? await this.findLineNeedingOptions(orderId) : null;
    const key = open?.missing ? `${open.orderItem.id}:${open.missing.groupName}:${open.missing.selected}` : '';
    const meta = await this.readFlowMeta(ctx.conversationId);
    const n = key && meta.optMiss?.key === key ? Number(meta.optMiss.n || 0) + 1 : 1;
    if (key && n >= 2 && open?.missing) {
      const options = open.missing.options.map((o) => o.name);
      await this.writeFlowMeta(ctx.conversationId, { optMiss: { key, n }, optNum: { key, options } });
      const head = `${open.menuItem.name} — ${open.missing.selected + 1}. ${open.missing.groupName.replace(/ \(\d+x\)/, '')}`;
      const lines = options.map((o, i) => `${i + 1}. ${o}`).join('\n');
      await this.sendText(
        ctx,
        kind === 'next'
          ? 'Önce paketteki seçimi tamamlayalım. Numarasını ya da adını yazmanız yeterli:'
          : 'Bu adımı anlayamadım. Numarasını ya da adını yazmanız yeterli:',
      );
      await this.sendText(ctx, `${head}\n${lines}\n0. Paketi sepetten çıkar`);
      return 'ORDER_COLLECTING';
    }
    if (key) await this.writeFlowMeta(ctx.conversationId, { optMiss: { key, n } });
    await this.sendText(
      ctx,
      kind === 'next'
        ? 'Önce paketteki seçimi tamamlayalım, hemen ardından devam ediyoruz.'
        : 'Seçiminizi anlayamadım. Lütfen listeden bir seçenek seçin veya iptal etmek için "iptal" yazın.',
    );
    await this.resendOptionSelectionList(ctx);
    return 'ORDER_COLLECTING';
  }

  /**
   * After the numbered offer: a bare number → that option's name; «0»,
   * «paketi çıkar», «remove the pack» → 'remove'; anything else → null. Only
   * while the offer belongs to the step still open.
   */
  private async numberedStepAnswer(ctx: FlowContext, orderId: string, raw: string): Promise<string | 'remove' | null> {
    const meta = await this.readFlowMeta(ctx.conversationId);
    if (!meta.optNum?.key || !Array.isArray(meta.optNum.options)) return null;
    const open = await this.findLineNeedingOptions(orderId);
    const key = open?.missing ? `${open.orderItem.id}:${open.missing.groupName}:${open.missing.selected}` : '';
    if (key !== meta.optNum.key) return null;
    const f = ` ${foldedWords(raw).join(' ')} `;
    // positive forms only: «paketi çıkarmayın», «silme» never remove (review 30.11)
    if (/^ (0|sifir) $/.test(f) || /^ (paket\w* )?(sepetten )?(cikar|sil|kaldir)(in|iniz|alim|ir misiniz)? $/.test(f) ||
        /^ (please )?(remove|delete|drop) (the |this )?(pack|deal|combo|menu|it)( please)? $/.test(f)) return 'remove';
    const m = /^\s*(\d{1,2})\s*[.)]?\s*$/.exec(raw);
    if (!m) return null;
    const k = Number(m[1]);
    return k >= 1 && k <= meta.optNum.options.length ? String(meta.optNum.options[k - 1]) : null;
  }

  /** «0» / «paketi çıkar» after the numbered offer: the open pack line leaves the cart. */
  private async removeOpenPackLine(ctx: FlowContext, orderId: string): Promise<ConversationPhase> {
    const open = await this.findLineNeedingOptions(orderId);
    await prisma.conversation.update({ where: { id: ctx.conversationId }, data: { flowSubState: null, flowMetadata: null } });
    ctx.conversation.flowSubState = null;
    if (!open) {
      await this.resendOptionSelectionList(ctx);
      return 'ORDER_COLLECTING';
    }
    await prisma.orderItem.delete({ where: { id: open.orderItem.id } });
    const rest = await prisma.orderItem.findMany({ where: { orderId } });
    const lines = Array.isArray(rest) ? rest.filter((l: any) => l.id !== open.orderItem.id) : [];
    if (lines.length === 0) {
      await this.cancelActiveOrder(ctx);
      await this.sendText(ctx, 'Paketi sepetten çıkardım. Sepetiniz şu an boş; istediğiniz ürünü yazabilirsiniz.');
      return 'IDLE';
    }
    const ord = await prisma.order.findFirst({ where: { id: orderId, tenantId: ctx.tenantId }, select: { id: true, discountPercent: true } });
    await this.writeTotalKeepingDiscount(ord ?? { id: orderId }, lines);
    await this.sendText(ctx, 'Paketi sepetten çıkardım.');
    // another pack still misses its picks: its step, not a summary with «Onayla» (review 30.11)
    const next = await this.findLineNeedingOptions(orderId);
    if (next?.missing) {
      await prisma.conversation.update({ where: { id: ctx.conversationId }, data: { flowSubState: 'OPTION_SELECTION' } });
      ctx.conversation.flowSubState = 'OPTION_SELECTION';
      await this.resendOptionSelectionList(ctx);
      return 'ORDER_COLLECTING';
    }
    const order = await orderService.getOrder(ctx.tenantId, orderId);
    if (order) {
      await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, 'ORDER_REVIEW', orderId);
      await this.sendOrderConfirmButtons(ctx, this.buildOrderSummary(order));
      return 'ORDER_REVIEW';
    }
    return 'ORDER_COLLECTING';
  }

  /**
   * The text names a menu product that is NOT one of the open step's options
   * (a strong match only). The open options themselves are read by the step.
   */
  private async otherProductNamed(ctx: FlowContext, orderId: string, raw: string): Promise<boolean> {
    const open = await this.findLineNeedingOptions(orderId);
    if (!open?.missing) return false;
    // only an ADD («and 2 calzomix», «bir de kola», «also a water»), never a
    // bare name that may be a pick («kola» for «Kutu Kola» — review 30.11)
    const ft = ` ${foldedWords(raw).join(' ')} `;
    if (!/ (ve|and|bir de|bi de|birde|ekle\w*|add|also|plus|too|ayrica|ayrıca) /.test(ft) && !/^ \d+ /.test(ft)) return false;
    const optWords = [...new Set(open.menuItem.optionGroups.flatMap((og: any) => og.group.options.flatMap((o: any) => foldedWords(o.name))))].filter((w) => w.length >= 3);
    const near = (a: string, b: string) => a === b || (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a)));
    if (foldedWords(raw).some((w) => w.length >= 3 && optWords.some((o) => near(w, o)))) return false;
    const m = await this.findMenuMatch(ctx, raw);
    if (!m.matched || !m.name) return false;
    const optionNames = open.menuItem.optionGroups.flatMap((og: any) => og.group.options.map((o: any) => foldTr(o.name)));
    if (optionNames.includes(foldTr(m.name))) return false;
    // the pack itself named again is the step, not another product
    return foldTr(m.name) !== foldTr(open.menuItem.name);
  }

  /** The step aside: the message goes the ORDER_COLLECTING way, then the open step is asked again. */
  private async addOutsideOptionStep(ctx: FlowContext, orderId: string): Promise<ConversationPhase> {
    await prisma.conversation.update({ where: { id: ctx.conversationId }, data: { flowSubState: null } });
    ctx.conversation.flowSubState = null;
    const phase = await this.handleOrderCollecting(ctx);
    const still = await this.findLineNeedingOptions(orderId);
    if (still?.missing && ctx.conversation.flowSubState !== 'OPTION_SELECTION') {
      await prisma.conversation.update({ where: { id: ctx.conversationId }, data: { flowSubState: 'OPTION_SELECTION', activeOrderId: orderId } });
      ctx.conversation.flowSubState = 'OPTION_SELECTION';
      ctx.conversation.activeOrderId = orderId;
      await this.resendOptionSelectionList(ctx);
      return 'ORDER_COLLECTING';
    }
    return phase;
  }

  /**
   * The open option a description points at («the pineapple one»), read
   * against the menu descriptions of the products the options name. Only
   * options whose group still has room; null when not exactly one fits.
   */
  private async describedOptionPick(
    tenantId: string,
    menuItem: { versionId?: string | null; optionGroups: Array<{ group: { name: string; required?: boolean | null; minSelect?: number | null; maxSelect?: number | null; options: Array<{ name: string }> } }> },
    currentOptions: any[],
    text: string,
  ): Promise<string | null> {
    const open = menuItem.optionGroups
      // required steps still open only — never an optional paid extra (review 30.11)
      .filter((og) => !!og.group.required && currentOptions.filter((co: any) => co.groupName === og.group.name).length < (og.group.minSelect || 1))
      .flatMap((og) => og.group.options.map((o) => o.name));
    if (open.length === 0) return null;
    let rows: Array<{ name: string; description: string | null }> = [];
    try {
      rows = (await prisma.menuItem.findMany({
        where: { tenantId, ...(menuItem.versionId ? { versionId: menuItem.versionId } : {}), name: { in: open } },
        select: { name: true, description: true },
      })) as Array<{ name: string; description: string | null }>;
    } catch {
      rows = [];
    }
    const desc = new Map((rows || []).map((r) => [foldTr(r.name), r.description]));
    return pickDescribedOption(text, [...new Set(open)].map((name) => ({ name, description: desc.get(foldTr(name)) ?? null })));
  }

  /**
   * Does a text with a confirm word ("olsun", "tamam", "iyi") also name a
   * product? A word starting "menu" is enough: a plain menu request never gets
   * this far, so it is a product ("tavuk menu olsun", "2'li menu olsun").
   * Otherwise a strong menu match in THIS text ("kola olsun"). A lone word
   * ("tamam", "olsun") is never searched.
   */
  private async confirmTextNamesItem(ctx: FlowContext, rawText: string): Promise<boolean> {
    const ws = foldedWords(rawText);
    if (ws.some((w) => w.startsWith('menu'))) return true;
    return ws.length > 1 && (await this.menuMatchInCurrentText(ctx, rawText));
  }

  /**
   * Payment questions are answered in ANY phase — they must never be saved as
   * an address, submitted as a cash order, or sent to the NLU.
   * Returns the phase to stay in, or null when the text is not a payment question.
   */
  private async tryAnswerPaymentQuestion(
    ctx: FlowContext,
    rawText: string,
    phase: ConversationPhase,
    confirmedOrder?: { orderNumber: number | null; totalPrice: unknown; paymentMethod: string | null } | null,
  ): Promise<ConversationPhase | null> {
    const { message, payload } = ctx;
    if (!rawText || message.kind !== 'TEXT') return null;
    if (payload.interactive?.buttonReply?.id || payload.interactive?.listReply?.id) return null;
    const q = isPaymentQuestion(rawText);
    if (!q.asked) return null;
    // At the payment step "nakit" / "kapida kart" still select a method; only a real question is answered.
    if (
      (phase === 'PAYMENT_METHOD_SELECTION' || phase === 'PAYMENT_PENDING') &&
      !q.bankTransfer && !q.amount && !hasPersonalQuestionSignal(rawText)
    ) {
      return null;
    }

    try {
      if (confirmedOrder) {
        await this.sendText(
          ctx,
          TEMPLATES.paymentInfoConfirmed(
            confirmedOrder.orderNumber || 0,
            Number(confirmedOrder.totalPrice),
            confirmedOrder.paymentMethod,
            q.bankTransfer,
          ),
        );
        return phase;
      }

      const order = await this.getDraftOrder(ctx);
      const hasCart = !!order && order.items.length > 0;
      const tenant = await prisma.tenant.findUnique({
        where: { id: ctx.tenantId },
        select: { iyzicoApiKey: true, iyzicoSecretKey: true },
      });
      const isPickup = order?.deliveryType === 'PICKUP';
      let deliveryFee: number | null = null;
      let feeIsEstimate = false;
      if (order && hasCart && !isPickup) {
        const geo = order.deliveryType === 'DELIVERY' && !this.isTypedAddressOrder(order)
          ? await this.getFreshGeoCheck(ctx)
          : null;
        if (geo?.isWithinServiceArea && geo.deliveryRule) {
          deliveryFee = Number(geo.deliveryRule.deliveryFee);
        } else {
          deliveryFee = (await geoService.getTypedAddressTerms(ctx.tenantId, null)).deliveryFee;
          feeIsEstimate = true;
        }
      }
      const preConfirm = phase === 'IDLE' || phase === 'ORDER_COLLECTING' || phase === 'ORDER_REVIEW';
      await this.sendText(
        ctx,
        TEMPLATES.paymentInfo({
          subtotal: order && hasCart ? Number(order.totalPrice) : null,
          isPickup,
          deliveryFee,
          feeIsEstimate,
          // iyzico refuses to create a link without tenant keys
          onlineEnabled: !!(tenant?.iyzicoApiKey && tenant?.iyzicoSecretKey),
          bankTransferAsked: q.bankTransfer,
          preConfirm,
        }),
      );
      return preConfirm ? phase : this.repromptCurrentStep(ctx, phase);
    } catch (error) {
      logger.warn({ error, conversationId: ctx.conversationId }, 'Payment question answer failed');
      return null;
    }
  }

  /**
   * Continue the order with a WRITTEN address (no pin, or an out-of-area pin
   * the customer disputes). Staff verifies the area: the order carries a flag
   * note and the staff alert shows a warning.
   */
  private async acceptTypedAddress(
    ctx: FlowContext,
    addressText: string,
    opts?: { outOfAreaGeo?: GeoCheckResult | null },
  ): Promise<ConversationPhase> {
    const { tenantId, conversationId } = ctx;
    const order = await this.getActiveOrder(ctx);
    if (!order || order.items.length === 0) {
      await this.sendText(ctx, TEMPLATES.orderEmpty);
      return 'IDLE';
    }

    const address = this.joinParked(order.deliveryAddress, addressText);

    // An in-area pin for this order already exists (sent before Onayla): keep
    // it and confirm the address with it. Flagging the order and clearing the
    // coordinates threw away the exact spot the customer's "konuma gelince"
    // note refers to, and asked staff to verify an area the pin had verified.
    const pinGeo = await this.getFreshGeoCheck(ctx);
    if (pinGeo?.isWithinServiceArea && ctx.conversation.customerLat != null) {
      await prisma.order.update({
        where: { id: order.id },
        data: { deliveryType: 'DELIVERY', deliveryAddress: address },
      });
      return this.processGeoResult(ctx, pinGeo);
    }
    const oos = opts?.outOfAreaGeo ?? null;
    const terms = await geoService.getTypedAddressTerms(tenantId, oos?.nearestStore?.id ?? null);

    // Same rule as a pin: the smallest zone minimum still applies.
    const total = Number(order.totalPrice);
    if (terms.minBasket && total < terms.minBasket) {
      await prisma.order.update({ where: { id: order.id }, data: { deliveryAddress: address } });
      await this.sendText(ctx, TEMPLATES.locationMinBasketNotMet(terms.minBasket, total));
      return 'ORDER_COLLECTING';
    }

    // The flag goes FIRST so the 240-char note cap of later NLU merges cannot drop it.
    const flag =
      TYPED_ADDRESS_NOTE +
      (oos ? (oos.distance != null ? ` - paylasilan konum ${oos.distance.toFixed(1)} km (servis alani disi)` : ' - paylasilan konum servis alani disi') : '');
    const otherNotes = this.stripTypedAddressNote(order.notes);
    const notes = otherNotes ? `${flag} | ${otherNotes}` : flag;

    await prisma.order.update({
      where: { id: order.id },
      data: {
        deliveryType: 'DELIVERY',
        deliveryAddress: address,
        notes,
        ...(terms.store ? { storeId: terms.store.id } : {}),
        // No fee rule for a written address: the customer was told no fee, so a
        // fee left from an earlier pin must not reach the POS (review 29.11).
        ...(terms.deliveryFee == null ? { deliveryFee: null } : {}),
      },
    });
    // Clear conversation geo data: a stale or out-of-area pin must not become
    // the staff map link, nor be saved as this address's coordinates.
    await prisma.conversation.update({
      where: { id: conversationId },
      data: {
        nearestStoreId: terms.store?.id ?? null,
        isWithinService: null,
        geoCheckJson: Prisma.DbNull,
        customerLat: null,
        customerLng: null,
      },
    });
    Object.assign(ctx.conversation, {
      nearestStoreId: terms.store?.id ?? null,
      isWithinService: null,
      geoCheckJson: null,
      customerLat: null,
      customerLng: null,
    });

    logger.info(
      { tenantId, conversationId, orderId: order.id, outOfAreaPin: !!oos },
      'Written delivery address accepted (no verified pin)',
    );

    await this.recordToldDeliveryFee(order.id, terms.deliveryFee);
    await this.sendText(ctx, TEMPLATES.typedAddressAccepted(address, terms.store?.name ?? null, terms.deliveryFee));
    const tmpl = TEMPLATES.addressConfirmButtons;
    await whatsappService.sendInteractiveButtons(tenantId, conversationId, tmpl.body, tmpl.buttons);
    return 'ADDRESS_COLLECTION';
  }

  private isTypedAddressOrder(order: { notes?: string | null } | null | undefined): boolean {
    return !!order?.notes && order.notes.includes(TYPED_ADDRESS_NOTE);
  }

  private stripTypedAddressNote(notes: string | null | undefined): string | null {
    // Shared with the orchestrator's summary (message-templates)
    return stripTypedAddressFlag(notes);
  }

  /** Append a delivery note to the order (deduplicated, ' | '-separated, never overwrites). */
  private async appendOrderNote(order: { id: string; notes: string | null }, note: string): Promise<void> {
    const n = note.trim().substring(0, 160);
    if (!n) return;
    const existing = order.notes || '';
    if (foldTr(existing).includes(foldTr(n))) return;
    const notes = existing ? `${existing} | ${n}` : n;
    await prisma.order.update({ where: { id: order.id }, data: { notes } });
    order.notes = notes;
  }

  private joinParked(previous: string | null | undefined, next: string): string {
    const prev = (previous || '').trim();
    const cur = (next || '').trim();
    if (!prev) return cur.substring(0, 400);
    if (!cur) return prev.substring(0, 400);
    const fp = foldTr(prev);
    const fc = foldTr(cur);
    if (fc.includes(fp)) return cur.substring(0, 400);
    if (fp.includes(fc)) return prev.substring(0, 400);
    return `${prev}, ${cur}`.substring(0, 400);
  }

  /** Filler replies ("tamam bir dakika", "tamam dogru", "kolay gelsin") are not an address. */
  private isChatter(rawText: string): boolean {
    const filler = new Set([
      'tamam', 'tamamdir', 'ok', 'okey', 'peki', 'olur', 'evet', 'hayir', 'tesekkurler', 'tesekkur', 'ederim',
      'sagol', 'sagolun', 'bekle', 'bekleyin', 'dakika', 'saniye', 'bir', 'hmm', 'anladim', 'simdi', 'hemen', 'bi',
      'dogru', 'guzel', 'super', 'harika', 'adres', 'adresim', 'bu', 'merhaba', 'selam', 'kolay', 'gelsin',
      'iyi', 'gunler', 'aksamlar', 'abi', 'hocam', 'efendim', 'ya', 'yok', 'aynen', 'tabi', 'tabii',
    ]);
    const ws = foldedWords(rawText);
    return ws.length > 0 && ws.every((w) => filler.has(w));
  }

  /**
   * Could this text be a written address? Not a question, filler, "wait, I am
   * typing", complaint, refusal, payment question, undo or cancel. Without this
   * "tamam yaziyorum" became the delivery address and reached staff.
   */
  private isPlausibleAddressReply(rawText: string): boolean {
    const raw = (rawText || '').trim();
    if (!raw || foldedWords(raw).length === 0) return false;
    if (textHasQuestionSignal(raw) || this.isChatter(raw) || isAddressWaitReply(raw)) return false;
    // Adres kaniti ("Camiye yakin Gul sokak no 3", "Acik adresim: Orhangazi Mah. ...")
    // sikayet/ret kelimelerinden ONCE gelir. Pin sonrasi adres adimi eskiden her
    // metni kabul ediyordu; "yakin", "acik adres" iceren tam adresi reddetmek o
    // normal akisi kiran bir gerilemeydi (dogrulama bulgusu, 14.09).
    if (hasAddressEvidence(raw) && !isPaymentQuestion(raw).asked) return true;
    if (isAreaComplaint(raw) || isConfusionAboutCart(raw) || isLocationRefusal(raw)) return false;
    if (isPaymentQuestion(raw).asked || isUndoLastChangeIntent(raw)) return false;
    return !this.isFullCancelIntent(raw);
  }

  /**
   * Cancel in the post-confirm steps. isFullCancelIntent only knows exact short
   * phrases, so "iptal edin", "siparisi iptal etmek istiyorum" or "vazgectim"
   * no longer cancelled — they were re-prompted or even saved as the address.
   * A word starting iptal/vazgec counts in a short text, unless it is an address
   * ("Vazgecmez Sok. 4"), a refusal or names a menu item ("kolayi iptal" is a removal).
   */
  /**
   * A typed change of the delivery type after it was chosen: the type the
   * customer now wants when it differs from the order's, else null. Strong
   * words only ("teslimatı değiştirelim gel al yapalım" is pickup: "teslimat"
   * alone is not a delivery request; "evet" is never "eve"). Never with a
   * cash / card word ("kapıda nakit"), a product or a full address.
   */
  private async typedDeliveryTypeChange(ctx: FlowContext, raw: string, choiceRaw: string): Promise<'PICKUP' | 'DELIVERY' | null> {
    // "kurye kaç dakikada gelir?" is a question, not a switch ("can you deliver instead?" is)
    if (textHasQuestionSignal(raw) && !/\b(instead|change|switch|degistir\w*|yapalim|yapin|yapar misiniz|olsun|cevir\w*|rather)\b/.test(foldTr(raw))) {
      return null;
    }
    const stated = statedDeliveryType(raw);
    if (!stated) return null;
    const pickup = stated === 'PICKUP';
    if (this.matchesKeyword(normalizeTr(choiceRaw), [...CASH_KEYWORDS, ...CARD_KEYWORDS])) return null;
    if (classifyAddressText(raw).kind === 'full') return null;
    if (await this.menuMatchInCurrentText(ctx, raw)) return null;
    const order = await this.getActiveOrder(ctx);
    const current = (order as any)?.deliveryType ?? null;
    const want = pickup ? 'PICKUP' : 'DELIVERY';
    return current && current !== want ? want : null;
  }

  /** A typed switch to Gel Al at the address steps: pickup words, no full address, no product, no refusal of pickup. */
  private async typedPickupSwitch(ctx: FlowContext, raw: string): Promise<boolean> {
    const choice = textAfterNegation(raw) ?? normalizeTr(raw);
    if (!this.isPickupIntent(choice)) return false;
    if (classifyAddressText(raw).kind === 'full') return false;
    return !(await this.menuMatchInCurrentText(ctx, raw));
  }

  private async isStepCancelIntent(ctx: FlowContext, rawText: string): Promise<boolean> {
    const raw = (rawText || '').trim();
    if (!raw || ctx.message.kind !== 'TEXT') return false;
    if (ctx.payload.interactive?.buttonReply?.id || ctx.payload.interactive?.listReply?.id) return false;
    if (isCancelQuestionOrRefusal(raw)) return false;
    if (this.isFullCancelIntent(raw)) return true;
    const ws = foldedWords(raw);
    // A long whole-order cancel ("Cancel the order. The event was cancelled.")
    if (ws.length > 5) return classifyAddressText(raw).kind === 'none' && (await this.isWholeOrderCancel(ctx, raw));
    if (ws.length === 0) return false;
    if (!ws.some((w) => w.startsWith('iptal') || w.startsWith('vazgec') || w.startsWith('cancel'))) return false;
    if (classifyAddressText(raw).kind !== 'none') return false;
    if (isLocationRefusal(raw) || isPaymentQuestion(raw).asked) return false;
    return !(await this.menuMatchInCurrentText(ctx, raw));
  }

  /** Did we already ask for a written address for THIS order? (history marker, survives sub-state resets) */
  private async hasAskedForAddress(ctx: FlowContext, order: { createdAt?: Date | string } | null): Promise<boolean> {
    try {
      const found = await prisma.message.findFirst({
        where: {
          conversationId: ctx.conversationId,
          tenantId: ctx.tenantId,
          direction: 'OUT',
          ...textContainsAny(ADDRESS_ASK_MARKER, LEGACY_ADDRESS_ASK_MARKER),
          ...(order?.createdAt ? { createdAt: { gte: new Date(order.createdAt) } } : {}),
        },
        select: { id: true },
      });
      return !!found;
    } catch {
      return false;
    }
  }

  /**
   * The stored geo check, only when it belongs to a pin sent for the CURRENT
   * order. geoCheckJson lives on the conversation (one per customer), so
   * without this a days-old out-of-area result would steer today's order.
   */
  private async getFreshGeoCheck(ctx: FlowContext): Promise<GeoCheckResult | null> {
    try {
      const geo = await inboxService.getConversationGeoCheck(ctx.tenantId, ctx.conversationId);
      if (!geo) return null;
      const lastPin = await prisma.message.findFirst({
        where: { conversationId: ctx.conversationId, tenantId: ctx.tenantId, direction: 'IN', kind: 'LOCATION' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      if (!lastPin) return null;
      const pinAt = new Date(lastPin.createdAt).getTime();
      const order = await this.getActiveOrder(ctx);
      if (order && pinAt >= new Date(order.createdAt).getTime()) return geo;
      // A pin sent shortly BEFORE this draft existed (while the customer was
      // still choosing, or while the old gate held the chat and the draft was
      // replayed later) belongs to this order too — unless an earlier order was
      // finalised after it (then the pin was that order's).
      if (Date.now() - pinAt > PRE_ORDER_PIN_MAX_AGE_MS) return null;
      const usedByEarlierOrder = await prisma.order.findFirst({
        where: {
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          status: { notIn: ['DRAFT', 'CANCELLED'] },
          updatedAt: { gte: new Date(pinAt) },
          ...(order ? { id: { not: order.id } } : {}),
        },
        select: { id: true },
      });
      return usedByEarlierOrder ? null : geo;
    } catch {
      return null;
    }
  }

  private async getFreshOutOfAreaGeo(ctx: FlowContext): Promise<GeoCheckResult | null> {
    const geo = await this.getFreshGeoCheck(ctx);
    return geo && !geo.isWithinServiceArea ? geo : null;
  }

  /**
   * Distance worth quoting to the customer. Beyond ~3x the radius the pin is
   * almost always wrong (another city, a default GPS fix): "312.4 km" insults
   * the customer and invites the "size cok yakin" argument.
   */
  private meaningfulOosDistance(geo: GeoCheckResult): { distanceKm: number; radiusKm: number } | null {
    if (geo.isWithinServiceArea) return null;
    if (geo.reason && geo.reason !== 'OUT_OF_RADIUS') return null;
    const d = geo.distance;
    const r = geo.maxRadiusKm;
    if (typeof d !== 'number' || !Number.isFinite(d) || typeof r !== 'number' || !(r > 0)) return null;
    if (d <= r || d > Math.max(r * 3, 15)) return null;
    return { distanceKm: d, radiusKm: r };
  }

  /** Out-of-area pin: one message with the three ways forward (the cart is kept). */
  private async sendOutOfAreaOptions(ctx: FlowContext, geo: GeoCheckResult, lead?: string): Promise<ConversationPhase> {
    const { tenantId, conversationId } = ctx;
    if (geo.reason === 'NO_OPEN_STORE') {
      const activeStores = await prisma.store.count({ where: { tenantId, isActive: true } });
      if (activeStores > 0) {
        // Every branch is closed: pickup is impossible too.
        await this.sendText(ctx, TEMPLATES.storeClosed);
      } else {
        // No branch configured: a pin cannot be checked at all, a written address can.
        await this.sendText(ctx, TEMPLATES.typedAddressPrompt);
      }
      return 'LOCATION_REQUEST';
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { pickupDiscountPercent: true },
    });
    const dist = this.meaningfulOosDistance(geo);
    if (lead) await this.sendText(ctx, lead);
    await whatsappService.sendInteractiveButtons(
      tenantId,
      conversationId,
      TEMPLATES.locationOutOfService({
        distanceKm: dist?.distanceKm ?? null,
        radiusKm: dist?.radiusKm ?? null,
        pickupDiscountPercent: tenant?.pickupDiscountPercent ?? null,
      }),
      TEMPLATES.locationOutOfServiceButtons,
    );
    return 'LOCATION_REQUEST';
  }

  private async sendOutOfAreaComplaint(ctx: FlowContext, geo: GeoCheckResult): Promise<ConversationPhase> {
    const dist = this.meaningfulOosDistance(geo);
    await whatsappService.sendInteractiveButtons(
      ctx.tenantId,
      ctx.conversationId,
      TEMPLATES.outOfAreaComplaint({
        distanceKm: dist?.distanceKm ?? null,
        radiusKm: dist?.radiusKm ?? null,
        storeName: geo.nearestStore?.name ?? null,
        storePhone: geo.nearestStore?.phone ?? null,
      }),
      TEMPLATES.locationOutOfServiceButtons,
    );
    return 'LOCATION_REQUEST';
  }

  /** Gel Al (pickup). The discount is applied once — a second tap must not compound it. */
  private async switchToPickup(
    ctx: FlowContext,
    order: any,
    opts?: { fromOutOfArea?: boolean },
  ): Promise<ConversationPhase> {
    // `deliveryAddress: null` clears an address the customer may have typed
    // BEFORE confirming (the pre-confirm guard parks it on the draft). A
    // pickup order must never carry a delivery address onto the kitchen ticket.
    const updateData: any = {
      deliveryType: 'PICKUP',
      deliveryAddress: null,
      notes: this.stripTypedAddressNote(order.notes),
    };
    const prefix = opts?.fromOutOfArea ? 'Sepetiniz aynen korundu. ' : '';

    const tenant = await prisma.tenant.findUnique({ where: { id: ctx.tenantId } });
    if (tenant?.pickupDiscountPercent && tenant.pickupDiscountPercent > 0 && !order.discountPercent) {
      const totalPrice = Number(order.totalPrice);
      const discountAmount = Math.round(totalPrice * tenant.pickupDiscountPercent) / 100;
      const newTotal = totalPrice - discountAmount;
      updateData.discountPercent = tenant.pickupDiscountPercent;
      updateData.discountAmount = discountAmount;
      updateData.totalPrice = newTotal;

      await prisma.order.update({ where: { id: order.id }, data: updateData });
      await this.sendText(
        ctx,
        `${prefix}Gel al seçildi! %${tenant.pickupDiscountPercent} indirim uygulandı (${discountAmount.toFixed(2)} TL indirim). Yeni toplam: ${newTotal.toFixed(2)} TL`,
      );
    } else {
      await prisma.order.update({ where: { id: order.id }, data: updateData });
      await this.sendText(ctx, `${prefix}Gel al seçildi!`);
    }

    // Skip address flow — go directly to payment
    await this.sendPaymentButtons(ctx);
    return 'PAYMENT_METHOD_SELECTION';
  }

  /**
   * A pin: use the geo check stored for THIS pin. whatsapp.service stores one on
   * receipt, but if that call failed geoCheckJson still holds the PREVIOUS
   * pin's result (and the test console stores none) — recompute then.
   */
  private async processLocationPin(ctx: FlowContext): Promise<ConversationPhase> {
    const { tenantId, conversationId, payload } = ctx;
    const lat = payload.location!.latitude;
    const lng = payload.location!.longitude;
    const conv = await inboxService.getConversationRaw(tenantId, conversationId);
    let geoCheck = await inboxService.getConversationGeoCheck(tenantId, conversationId);
    if (!geoCheck || conv?.customerLat !== lat || conv?.customerLng !== lng) {
      geoCheck = await geoService.checkServiceArea(tenantId, { lat, lng });
      await inboxService.updateConversationGeoCheck(tenantId, conversationId, geoCheck, { lat, lng });
    }
    return this.processGeoResult(ctx, geoCheck);
  }

  /** Saved-address list (+ the address typed earlier as the first row). False when none are saved. */
  private async sendSavedAddressList(ctx: FlowContext, parkedAddress: string | null): Promise<boolean> {
    const savedAddresses = await savedAddressService.getByCustomerPhone(
      ctx.tenantId, ctx.conversation.customerPhone,
    );
    if (savedAddresses.length === 0) return false;

    // WhatsApp lists allow 10 rows: parked row + 8 saved + "Yeni Adres".
    const rows: Array<{ id: string; title: string; description: string }> = [];
    if (parkedAddress) {
      rows.push({
        id: 'use_parked_address',
        title: TEMPLATES.parkedAddressRowTitle,
        description: parkedAddress.substring(0, 72),
      });
    }
    for (const addr of savedAddresses.slice(0, parkedAddress ? 8 : 9)) {
      rows.push({
        id: `saved_addr_${addr.id}`,
        title: addr.name.substring(0, 24),
        description: addr.address.substring(0, 72),
      });
    }
    rows.push({
      id: 'new_address',
      title: TEMPLATES.newAddressRowTitle,
      description: TEMPLATES.newAddressRowDescription,
    });

    await whatsappService.sendListMessage(
      ctx.tenantId,
      ctx.conversationId,
      TEMPLATES.savedAddressListHeader,
      TEMPLATES.savedAddressListButton,
      [{ title: 'Adresler', rows }],
    );
    return true;
  }

  private async transcribeVoice(ctx: FlowContext): Promise<string | null> {
    const voiceId = (ctx.message.payloadJson as any)?.voiceId;
    if (!voiceId || !whisperService.isAvailable()) return null;
    try {
      return (await whisperService.transcribeVoiceMessage(ctx.tenantId, voiceId)) || null;
    } catch {
      return null;
    }
  }

  // ==================== LEGACY NEGATIVE-CONSTRAINT HOLD ====================

  /** The wording of the old gate's reply (fallback template or the Claude version). */
  private isConstraintGateReply(text: string): boolean {
    const t = foldTr(text);
    if (t.includes('ozel isteginizi not aldim')) return true;
    return t.includes('gorevli') && ['kontrol', 'onayla', 'donus'].some((w) => t.includes(w));
  }

  /**
   * A PENDING_AGENT status that ONLY the old gate produced: its reply is the
   * last bot message and no human acted since (no assignment, no staff reply,
   * no manual handoff). New bot replies never use this wording, so a status a
   * person sets later cannot match. Returns null for every real takeover.
   */
  private async findLegacyConstraintGateHold(ctx: FlowContext): Promise<LegacyGateHold | null> {
    const { tenantId, conversationId } = ctx;
    try {
      const assignment = await prisma.conversationAssignment.findUnique({ where: { conversationId } });
      if (assignment) return null;

      const gateReply = await prisma.message.findFirst({
        where: { conversationId, tenantId, direction: 'OUT', kind: 'TEXT', senderUserId: null },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, text: true },
      });
      if (!gateReply?.text || !this.isConstraintGateReply(gateReply.text)) return null;

      const humanAction = await prisma.message.findFirst({
        where: {
          conversationId,
          tenantId,
          direction: 'OUT',
          createdAt: { gt: gateReply.createdAt },
          OR: [{ senderUserId: { not: null } }, { kind: 'SYSTEM' }],
        },
        select: { id: true },
      });
      if (humanAction) return null;

      const heldMessage = await prisma.message.findFirst({
        where: { conversationId, tenantId, direction: 'IN', kind: 'TEXT', createdAt: { lt: gateReply.createdAt } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, text: true },
      });
      return { gateReplyAt: new Date(gateReply.createdAt), heldMessage };
    } catch (error) {
      // Cannot verify → stay silent (the safe side for a real takeover)
      logger.warn({ error, tenantId, conversationId }, 'Legacy gate hold check failed');
      return null;
    }
  }

  /**
   * Reopen a conversation the old gate parked. A fresh hold (<= 2h) replays
   * the held order message through the current pipeline (the request becomes an
   * order note); an older one restarts cleanly. Never silence.
   */
  private async resumeFromConstraintGateHold(
    ctx: FlowContext,
    hold: LegacyGateHold,
  ): Promise<{ handled: true } | { handled: false; phase: ConversationPhase }> {
    const { tenantId, conversationId, message } = ctx;

    // Race-safe: if a person changed the status meanwhile, stay out of it.
    const reopened = await prisma.conversation.updateMany({
      where: { id: conversationId, tenantId, status: 'PENDING_AGENT' },
      data: { status: 'OPEN' },
    });
    if (reopened.count === 0) {
      // Lost the race to a concurrent turn for the same chat. If THAT turn
      // reopened it, this message is processed normally — returning here
      // dropped it without any reply.
      const current = await inboxService.getConversationRaw(tenantId, conversationId);
      if (!current || current.status !== 'OPEN') return { handled: true };
      const lock = await prisma.conversationLock.findUnique({ where: { conversationId } });
      if (lock && (!lock.expiresAt || new Date(lock.expiresAt).getTime() > Date.now())) return { handled: true };
      Object.assign(ctx.conversation, current);
      return { handled: false, phase: (current.phase as ConversationPhase) || 'IDLE' };
    }
    ctx.conversation.status = 'OPEN';
    logger.info(
      { tenantId, conversationId, gateReplyAt: hold.gateReplyAt.toISOString() },
      'Resuming bot after legacy negative-constraint hold',
    );

    const phase = (ctx.conversation.phase as ConversationPhase) || 'IDLE';
    const fresh = Date.now() - hold.gateReplyAt.getTime() <= LEGACY_HOLD_REPLAY_MS;

    try {
      if (fresh && hold.heldMessage?.text && ['IDLE', 'ORDER_COLLECTING', 'ORDER_REVIEW'].includes(phase)) {
        const r = await nluOrchestratorService.processMessage(
          tenantId, conversationId, hold.heldMessage.id, hold.heldMessage.text,
        );
        let replayed = false;
        if (r.pendingOptionSelection && r.clarificationQuestion) {
          await prisma.conversation.update({
            where: { id: conversationId },
            data: { flowSubState: 'OPTION_SELECTION', activeOrderId: r.draftOrderId || ctx.conversation.activeOrderId },
          });
          await inboxService.updateConversationPhase(tenantId, conversationId, 'ORDER_COLLECTING');
          await this.sendText(ctx, 'Az önce yazdığınız siparişe devam edelim.');
          await this.sendOptionSelectionList(ctx, r.pendingOptionSelection);
          replayed = true;
        } else if (r.draftOrderId && r.confirmationMessage) {
          await inboxService.updateConversationPhase(tenantId, conversationId, 'ORDER_REVIEW', r.draftOrderId);
          ctx.conversation.activeOrderId = r.draftOrderId;
          ctx.conversation.phase = 'ORDER_REVIEW';
          await this.sendText(ctx, 'Az önce yazdığınız siparişi özel isteğinizle birlikte hazırladım, kontrol edip onaylar mısınız?');
          await this.sendOrderConfirmButtons(ctx, r.confirmationMessage);
          await this.checkMinBasketWarning(ctx, r.draftOrderId);
          replayed = true;
        } else if (r.clarificationQuestion) {
          await inboxService.updateConversationPhase(tenantId, conversationId, 'ORDER_COLLECTING');
          ctx.conversation.phase = 'ORDER_COLLECTING';
          await this.sendText(ctx, r.clarificationQuestion);
          replayed = true;
        }

        if (replayed) {
          // Acknowledge what the customer sent while the bot was silent.
          if (message.kind === 'LOCATION') {
            // True now: getFreshGeoCheck accepts a pin sent before the replayed draft.
            await this.sendText(ctx, TEMPLATES.locationReceivedEarly);
          } else if (message.kind === 'TEXT' && message.text && message.id !== hold.heldMessage.id) {
            // The replay just asked the product question; do not repeat it.
            await this.sendPreConfirmNotice(ctx, normalizeTr(message.text), message.text, { skipOpenQuestion: true });
          }
          return { handled: true };
        }
      }

      if (fresh) {
        // Nothing to replay: continue in the current step with this message.
        return { handled: false, phase };
      }
    } catch (error) {
      logger.warn({ error, tenantId, conversationId }, 'Legacy hold replay failed, restarting conversation');
    }

    // Stale hold (or replay failed): start clean; do not revive a days-old cart.
    await prisma.order.updateMany({
      where: { tenantId, conversationId, status: 'DRAFT' },
      data: { status: 'CANCELLED' },
    });
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { phase: 'IDLE', activeOrderId: null, flowSubState: null, flowMetadata: null },
    });
    Object.assign(ctx.conversation, { phase: 'IDLE', activeOrderId: null, flowSubState: null, flowMetadata: null });
    return { handled: false, phase: 'IDLE' };
  }

  private async cancelActiveOrder(ctx: FlowContext, opts: { closeHumanRequest?: boolean } = {}): Promise<void> {
    await this.clearOrderSubState(ctx);
    // "iptal" cancels the order, NOT an open "person please" request (review
    // 29.11 A9: the customer may still want to talk to someone). Only the
    // explicit conversation reset ("sıfırla") closes it.
    if (opts.closeHumanRequest) {
      await humanHandoffService.close(ctx.tenantId, ctx.conversationId).catch(() => undefined);
    }
    const orderId = ctx.conversation.activeOrderId;
    if (!orderId) return;

    await prisma.order.updateMany({
      where: { id: orderId, tenantId: ctx.tenantId, status: 'DRAFT' },
      data: { status: 'CANCELLED' },
    });

    await inboxService.updateConversationPhase(ctx.tenantId, ctx.conversationId, 'IDLE', null);
  }

  /**
   * A cancelled / reset order leaves no order sub-state behind. WHY (panel
   * Chatbot Test, 28.11.2026): after a reset the 2'li option step was still
   * open, and the next order's "2li eko pizza" got "Seçiminizi anlayamadım".
   * Survey and campaign questions are not about the order and stay.
   */
  private async clearOrderSubState(ctx: FlowContext): Promise<void> {
    const sub = ctx.conversation.flowSubState;
    if (!sub || NON_ORDER_SUB_STATES.has(sub)) return;
    await prisma.conversation.update({
      where: { id: ctx.conversationId },
      data: { flowSubState: null, flowMetadata: null },
    });
    Object.assign(ctx.conversation, { flowSubState: null, flowMetadata: null });
  }

  private buildOrderSummary(order: any): string {
    const items = order.items.map((item: any) => {
      const options: string[] = [];
      if (item.optionsJson && Array.isArray(item.optionsJson)) {
        for (const opt of item.optionsJson) {
          options.push(opt.optionName || opt.groupName);
        }
      }
      return {
        name: item.menuItemName,
        qty: item.qty,
        price: Number(item.unitPrice),
        options,
        notes: item.notes || null,
      };
    });
    const total = Number(order.totalPrice);
    // The written-address flag is a staff instruction; the customer summary does not repeat it.
    return TEMPLATES.orderSummary(items, total, undefined, this.stripTypedAddressNote(order.notes));
  }

  /**
   * Keyword matching with word boundaries.
   *
   * The old implementation was a raw `text.includes(kw)`, which made every
   * message containing a keyword as a SUBSTRING take the wrong branch:
   *   - "fiyat ne 450 mi pahali ya" matched MENU_KEYWORDS via "fiyat" ...
   *     but so did "pahali" style messages via other keys,
   *   - "salata"/"saat" matched the greeting keyword "sa",
   *   - "eklemek" style words matched edit keywords.
   *
   * Now a keyword matches only at a word start (Turkish is agglutinative, so
   * "kartla", "nakitle", "iptal edelim" must still match), and very short
   * keywords ("sa") require an exact word.
   */
  /**
   * Haiku path only: map a free-text answer at an option step onto the open
   * option list ("four cheese and the spicy one", "water", "pepironi pls").
   * The model may only return names from the list; anything else is dropped.
   * [] on any failure → the caller asks the step again, as before.
   */
  private async haikuOptionPicks(
    menuItem: { name: string; optionGroups: Array<{ group: { name: string; required: boolean; minSelect: number; maxSelect: number | null; options: Array<{ name: string }> } }> },
    currentOptions: Array<{ groupName: string }>,
    answer: string,
  ): Promise<string[]> {
    const open = menuItem.optionGroups
      .map((og) => {
        const have = currentOptions.filter((co) => co.groupName === og.group.name).length;
        const room = (og.group.maxSelect || og.group.minSelect || 1) - have;
        return { name: og.group.name, room, options: og.group.options.map((o) => o.name) };
      })
      .filter((g) => g.room > 0);
    if (open.length === 0) return [];
    const valid = new Map(open.flatMap((g) => g.options).map((n) => [foldTr(n), n] as const));
    try {
      const res = await haikuGatewayService.structured<{ secimler?: unknown }>({
        feature: 'option',
        stableSystem:
          'Bir restoran siparis botunda musteri, bir paket urunun secim adimini cevapliyor. ' +
          'Gorevin: musterinin cevabinda ACIKCA istedigi secenekleri, verilen listeden AYNEN yazmak. ' +
          'Kurallar: sadece listedeki adlari yaz; musteri bir secenegi iki kez istediyse iki kez yaz; ' +
          'musteri secim yapmiyorsa (soru soruyor, "sen sec", "fark etmez", onay, adres, baska konu) bos liste dondur; ' +
          'ASLA kendin secim yapma, varsayilan secme. Musteri Ingilizce ya da hatali yazabilir ' +
          '(four cheese = Dört Peynirli, spicy = Acılı, mixed = Karışık, water = Su).',
        dynamicSystem:
          `URUN: ${menuItem.name}\nACIK ADIMLAR:\n` +
          open.map((g) => `- ${g.name} (kalan ${g.room}): ${g.options.join(', ')}`).join('\n'),
        messages: [{ role: 'user', content: answer }],
        tool: {
          name: 'record_choices',
          description: 'Musterinin bu mesajda sectigi secenekler (listeden, aynen).',
          inputSchema: {
            type: 'object',
            properties: { secimler: { type: 'array', items: { type: 'string' } } },
            required: ['secimler'],
          },
        },
        maxTokens: 300,
      });
      const raw = Array.isArray(res.data.secimler) ? res.data.secimler : [];
      return raw
        .filter((x): x is string => typeof x === 'string')
        .map((x) => valid.get(foldTr(x)) ?? null)
        .filter((x): x is string => !!x)
        .slice(0, 8);
    } catch {
      return [];
    }
  }

  /** "merhaba", "selam iyi akşamlar", "hi", "" — nothing to act on yet. */
  private isBareGreetingOrEmpty(raw: string): boolean {
    const ws = foldTr(raw).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (ws.length === 0) return true;
    const fill = new Set(['merhaba', 'merhabalar', 'selam', 'selamlar', 'slm', 'mrb', 'sa', 'selamun', 'aleykum', 'iyi', 'gunler',
      'aksamlar', 'geceler', 'sabahlar', 'hayirli', 'kolay', 'gelsin', 'nasilsiniz', 'hi', 'hello', 'hey', 'good', 'evening',
      'morning', 'afternoon', 'there', 'abi', 'abla', 'hocam', 'efendim']);
    return ws.length <= 5 && ws.every((w) => fill.has(w));
  }

  /** A Turkish confirm keyword (word start) or an English yes word (whole word). */
  private saysConfirmWord(text: string): boolean {
    if (this.matchesKeyword(text, CONFIRM_KEYWORDS)) return true;
    const ws = deaccentTr(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return ws.some((w) => CONFIRM_WORDS_EN.includes(w));
  }

  /** Marker of a customer's request for a person (staff-visible SYSTEM message, never sent to WhatsApp). */
  static readonly HUMAN_REQUEST_MARKER = '[insan-istegi]';

  /**
   * The customer asked for a person: a staff-visible SYSTEM note in the
   * conversation (the panel inbox shows it), a WhatsApp notice to the
   * tenant's order-notify phones when configured, and a truthful reply.
   * The bot stays on — the order can go on (owner decision 28.11). At most
   * one staff notice per 30 minutes per conversation.
   */
  /** The bot's last text before this message was the answer to a person request ("ilettim" / closed / busy). */
  private async lastBotWasHumanReply(ctx: FlowContext): Promise<boolean> {
    const inAt = ctx.message.createdAt ? new Date(ctx.message.createdAt) : null;
    const last = await prisma.message
      .findFirst({
        where: {
          conversationId: ctx.conversationId,
          tenantId: ctx.tenantId,
          direction: 'OUT',
          kind: 'TEXT',
          ...(inAt && !Number.isNaN(inAt.getTime()) ? { createdAt: { lt: inAt } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        select: { text: true },
      })
      .catch(() => null);
    const text = last?.text ?? '';
    return text.startsWith(HUMAN_FORWARDED_SHORT) || text === HUMAN_BUSY_NOTICE;
  }

  private async handleHumanRequest(ctx: FlowContext, raw: string, opts: { continues?: boolean } = {}): Promise<void> {
    const { tenantId, conversationId, conversation } = ctx;
    const since = new Date(Date.now() - 30 * 60 * 1000);
    const recent = await prisma.message.findFirst({
      where: { tenantId, conversationId, kind: 'SYSTEM', text: { startsWith: ConversationFlowService.HUMAN_REQUEST_MARKER }, createdAt: { gt: since } },
      select: { id: true },
    });
    // Closed now (working hours or every store closed): "we are closed, we
    // will get back to you when we open" and no busy timer (manager 28.11).
    let closedNow = false;
    try {
      const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { workingHours: true } });
      closedNow = isClosedByWorkingHours(t?.workingHours) || (await storeService.areAllStoresClosed(tenantId));
    } catch {
      closedNow = false;
    }
    // Panel alert + busy-notice timer (human-handoff.service)
    await humanHandoffService.markRequested(tenantId, conversationId, { closed: closedNow }).catch((error) =>
      logger.warn({ error, tenantId, conversationId }, 'Could not record the person request'),
    );
    if (!recent) {
      const note = `${ConversationFlowService.HUMAN_REQUEST_MARKER} Müşteri yetkiliyle görüşmek istiyor: «${raw.slice(0, 300)}»`;
      await prisma.message.create({ data: { tenantId, conversationId, direction: 'OUT', kind: 'SYSTEM', text: note } });
      try {
        const who = conversation.customerName || conversation.customerPhone;
        await orderService.notifyStaff(
          tenantId,
          `*MÜŞTERİ YETKİLİ İSTİYOR*\n\nMüşteri: ${who}\nTelefon: ${conversation.customerPhone}\nMesaj: ${raw.slice(0, 300)}`,
          `Yetkili istiyor: ${conversation.customerPhone}`,
        );
      } catch (error) {
        logger.warn({ error, tenantId, conversationId }, 'Human request staff notice failed');
      }
      logger.info({ tenantId, conversationId }, 'Customer asked for a person — staff notified, bot continues');
    }
    await this.sendText(
      ctx,
      closedNow
        ? HUMAN_CLOSED_REPLY
        : opts.continues
          ? HUMAN_FORWARDED_SHORT // the step's own answer follows
          : HUMAN_FORWARDED_REPLY,
    );
  }

  private matchesKeyword(text: string, keywords: string[]): boolean {
    const folded = deaccentTr(text);
    const words = folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return keywords.some((raw) => {
      const kw = deaccentTr(raw);
      if (!kw) return false;
      if (kw.includes(' ')) return folded.includes(kw);
      if (kw.length <= 2) return words.includes(kw);
      return words.some((w) => w.startsWith(kw));
    });
  }

  /**
   * CANCEL_KEYWORDS for the flow: every keyword at a word start as usual, but
   * 'sil' only as the delete verb ("sil", "hepsini silin", "silebilir misin").
   * A word merely starting with "sil" — "Şile" folded to "sile", "Silivri",
   * "şilte", "Şili" — is an address or a thing and never cancels the order.
   * Same rule as SuperPersonel.
   */
  private matchesCancelKeyword(text: string): boolean {
    return this.matchesKeyword(text, CANCEL_WORD_START_KEYWORDS) || hasDeleteVerb(text);
  }

  /**
   * Determine if user text is a genuine order confirmation intent.
   * Prevents false positives from ambiguous words like "olsun" (let it be),
   * "iyi" (good), "guzel" (nice) that appear in food notes/instructions
   * like "tuzu az olsun" (let the salt be low).
   */
  /**
   * A yes in one clause of a longer message ("We are back, sorry, so slow.
   * Please confirm the order dear.", "wonderful, please confirm it", "mum
   * says yes confirm", "ok. they confirm the order" — sınıflama 28.11 F).
   * Never with a condition / delay / -sız wish anywhere in the message (same
   * guard words as isConfirmIntent) or a question; the caller rules out a no
   * word, a cancel word and a product name.
   */
  private clauseConfirms(raw: string): boolean {
    if (!raw || raw.includes('?')) return false;
    const all = foldedWords(raw);
    if (all.some((w) => ['without', 'except', 'haric', 'never', 'first', 'after', 'later', 'minute', 'dakika', 'sonra', 'once', 'bekle', 'wait', 'dont', 'ama', 'but', 'if', 'eger', 'not'].includes(w))) {
      return false;
    }
    const SAYERS = new Set(['mum', 'mom', 'dad', 'says', 'said', 'they', 'he', 'she', 'wife', 'husband', 'friend', 'agree', 'agrees', 'annem', 'babam', 'esim', 'diyor', 'dedi']);
    return raw
      .split(/[.,!;:]+/)
      .map((c) => foldedWords(c).filter((w) => !SAYERS.has(w)).join(' '))
      .filter(Boolean)
      .some((c) => this.isConfirmIntent(c));
  }

  private isConfirmIntent(text: string): boolean {
    // Punctuation / emoji are not words: "Onaylıyorum." and "onaylıyorum ✅" are a yes.
    const words = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    // Any "onay…" word alone or with politeness ("onay", "onaylıyoruz", "onaylarım abi")
    if (words.length > 0 && words.length <= 4 && words.some((w) => w.startsWith('onay')) &&
        words.every((w) => w.startsWith('onay') || ['abi', 'abla', 'lutfen', 'tamam', 'evet', 'hocam', 'kardesim', 'veriyorum', 'verdim', 'ok'].includes(w))) {
      return true;
    }

    // Never a yes with a condition or a delay ("confirm without drinks", "I'll
    // confirm in a minute", "onayla ama önce…") — review 28.11.
    if (
      words.some((w) => ['without', 'except', 'haric', 'never', 'first', 'after', 'later', 'minute', 'dakika', 'sonra', 'once', 'önce', 'bekle', 'wait', 'dont', 'ama', 'but'].includes(w)) ||
      // "soğansız olsun onaylıyorum": a kitchen wish rides on the yes
      words.some((w) => w.length > 4 && /(siz|suz|sız|süz)$/.test(w) && !/^(misiniz|musunuz|mısınız|müsünüz|misin|musun)$/.test(w))
    ) {
      return false;
    }
    // A confirm VERB with filler words only is a yes ("tamam ikimiz de
    // onaylıyoruz", "Please confirm the order dear.", "oha pahalı ya neyse
    // onayla" — 28.11 copy-env). Whitelist (review 28.11): "eşime sorup
    // onaylayacağım", "I'll confirm in a minute", "confirm without drinks",
    // "soğansız olsun onaylıyorum" carry more than a yes.
    const CONFIRM_FILLERS = new Set([
      'tamam', 'tamamdir', 'ok', 'okay', 'okey', 'evet', 'yes', 'yep', 'yeah', 'please', 'pls', 'lutfen', 'abi', 'abla',
      'hocam', 'kardesim', 'dear', 'mate', 'ikimiz', 'ikimizde', 'de', 'da', 'biz', 'both', 'of', 'us', 'we', 'from',
      'the', 'my', 'our', 'order', 'siparisi', 'siparisimi', 'siparis', 'it', 'this', 'now', 'simdi', 'hemen', 'oha',
      'ya', 'neyse', 'peki', 'hadi', 'pahali', 'cok', 'tesekkurler', 'thanks', 'thank', 'you', 'go', 'ahead', 'then',
      'o', 'zaman', 'ozaman', 'all', 'everything', 'hepsini', 'hepsi', 'sure', 'veriyorum', 'verdim', 'ediyorum', 'ediyoruz',
    ]);
    const confirmVerb = (w: string) =>
      w === 'onay' || w === 'confirm' || w === 'confirmed' ||
      (w.startsWith('onayl') && !/^onayla(ma|mi|mı|yacag|yacak|yip|yinca|madan|rsam|rsak)/.test(w));
    if (
      words.length <= 8 &&
      !text.includes('?') &&
      words.some(confirmVerb) &&
      words.every((w) => confirmVerb(w) || CONFIRM_FILLERS.has(w))
    ) {
      return true;
    }

    // 4+ words → only a plain yes with politeness ("ok cool confirm it",
    // "yes please confirm the order"), never a sentence with other content.
    if (words.length >= 4) return isPlainConfirmReply(text);

    // Single word → any confirm keyword is valid (Turkish list or an English yes word)
    if (words.length === 1) {
      return CONFIRM_KEYWORDS.includes(words[0]) || CONFIRM_WORDS_EN.includes(words[0]);
    }

    // 2-3 words → only match "strong" (unambiguous) confirm keywords
    // Ambiguous keywords that can appear in food notes:
    //   "olsun" → "tuzu az olsun" (let the salt be low)
    //   "tamam"  → "tamam ama..." (ok but...)
    //   "iyi"    → "iyi pismiş olsun" (well cooked)
    //   "guzel"  → "guzel pisirin" (cook it nicely)
    const strongConfirmKeywords = [
      'evet', 'onayla', 'tamamla', 'onayliyorum',
      'harika', 'super', 'aynen', 'kesinlikle',
      'dogru', 'mukemmel', 'mükemmel',
      // English (28.11 copy-env run: "yes confirm" stayed at the summary)
      'yes', 'confirm', 'confirmed', 'approve', 'yep', 'yeah',
    ];

    return strongConfirmKeywords.some((kw) => words.includes(kw));
  }

  /**
   * Send uploaded menu media (images/PDFs) to the customer.
   * Returns true if media was sent, false if no media uploaded.
   * `footer` null: no closing line (a step question is re-asked right after).
   */
  private async sendMenuMedia(ctx: FlowContext, footer: string | null = TEMPLATES.menuMediaFooter): Promise<boolean> {
    const { menuMediaService } = await import('./menu-media.service');
    const media = await menuMediaService.getMediaForTenant(ctx.tenantId);

    if (media.length === 0) return false;

    await this.sendText(ctx, TEMPLATES.menuMediaIntro);

    for (const item of media) {
      if (item.type === 'IMAGE') {
        await whatsappService.sendImage(
          ctx.tenantId, ctx.conversationId,
          item.url, item.caption || undefined,
        );
      } else {
        await whatsappService.sendDocument(
          ctx.tenantId, ctx.conversationId,
          item.url, item.filename, item.caption || undefined,
        );
      }
    }

    if (footer) await this.sendText(ctx, footer);
    return true;
  }

  /**
   * Checks if user text is a FULL order cancellation intent vs item-level removal.
   * "iptal", "siparis iptal", "siparisi iptal et", "vazgec" → full cancel
   * "salata iptal", "kolayi sil", "1 ayrani cikar", "bunun icinden X iptal" → item removal (NOT full cancel)
   */
  /**
   * The whole order is cancelled: the short phrases of isFullCancelIntent, OR
   * a cancel word together with an order-level word ("abi maç ertelendi
   * siparişi iptal et", "cancel the whole order"), OR a sentence that ENDS in
   * a cancel phrase and names no product ("anne geldi lan yok iptal et").
   * A sentence naming a product stays an item removal ("kolayı iptal et").
   * 28.11 copy-env run: these long sentences were read as item removals and
   * the order was never cancelled.
   */
  /**
   * The customer cancels a PLACED order from the chat (owner decision 28.11).
   * Also from IDLE: a question after the order ("ne kadar sürer") moves the
   * chat to IDLE, and the cancel that followed was lost (28.11 rerun) — so a
   * placed order of the last 3 hours still counts there.
   */
  private async tryCancelPlacedOrder(ctx: FlowContext, opts: { maxAgeMs?: number } = {}): Promise<ConversationPhase | null> {
    const { tenantId, conversationId, conversation } = ctx;
    if (await this.isPostConfirmCancel(ctx, ctx.message.text || '')) {
      const order = conversation.activeOrderId && !opts.maxAgeMs
        ? await prisma.order.findFirst({ where: { id: conversation.activeOrderId, tenantId } })
        : await prisma.order.findFirst({
            where: {
              tenantId,
              conversationId,
              status: { notIn: ['DRAFT', 'CANCELLED'] },
              ...(opts.maxAgeMs ? { createdAt: { gte: new Date(Date.now() - opts.maxAgeMs) } } : {}),
            },
            orderBy: { createdAt: 'desc' },
          });
      if (order && order.status !== 'DRAFT' && order.status !== 'CANCELLED') {
        if (order.status === 'PENDING_CONFIRMATION' && !order.externalOrderId) {
          try {
            await orderService.rejectOrder(tenantId, order.id, 'Müşteri sohbetten iptal etti', { byCustomer: true });
            await inboxService.updateConversationPhase(tenantId, conversationId, 'IDLE', null);
            return 'IDLE';
          } catch (error) {
            logger.warn({ error, tenantId, orderId: order.id }, 'Customer cancel via reject path failed');
          }
        }
        await this.sendText(
          ctx,
          order.status === 'PENDING_CONFIRMATION'
            ? 'Siparişiniz restorana iletildi; buradan iptal edemiyorum. İptal için lütfen restoranımızı arayın.'
            : 'Siparişiniz hazırlanıyor; bu aşamada buradan iptal edilemiyor. İptal için lütfen restoranımızı arayın.',
        );
        return 'ORDER_CONFIRMED';
      }
    }

    return null;
  }

  /**
   * Cancel of a PLACED order (ORDER_CONFIRMED). There is no cart to edit any
   * more, so an explicit phrase decides even with other words around it ("ok
   * cancel it please, we will go somewhere else", "bi dakika yanlış adres
   * girmişim siparişi iptal edin", "siparişi tamamen iptal etmek istiyorum");
   * 28.11 rerun: 7 scenarios got a free-text "call the restaurant" instead.
   * Never a question or a refusal ("iptal mi oldu?", "iptal etmeyin").
   */
  private async isPostConfirmCancel(ctx: FlowContext, raw: string): Promise<boolean> {
    if (!raw.trim() || ctx.message.kind !== 'TEXT' || isCancelQuestionOrRefusal(raw)) return false;
    if (this.isFullCancelIntent(raw) || (await this.isWholeOrderCancel(ctx, raw))) return true;
    const t = ` ${foldedWords(raw).join(' ')} `;
    if (/ (siparis\w*|hepsini|tumunu|order\w*) (\w+ )?(iptal|vazgec)\w*/.test(t)) return true;
    if (/ (iptal|vazgec)\w* (\w+ )?(siparis\w*) /.test(t)) return true;
    if (/ cancel (it|that|this|the order|my order|our order|the whole order|everything|all)( |$)/.test(t)) return true;
    if (/ (cancel|iptal) (edin|et|ediyorum|ediyoruz|edelim|etmek istiyorum|edebilir misiniz|eder misiniz) /.test(t)) return true;
    return false;
  }

  private async isWholeOrderCancel(ctx: FlowContext, raw: string): Promise<boolean> {
    if (isCancelQuestionOrRefusal(raw)) return false;
    const t = deaccentTr(raw).replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return false;
    if (this.isFullCancelIntent(t)) return true;
    // An explicit whole-order phrase: "siparişi iptal et", "hepsini iptal edin",
    // "cancel the (whole) order", "cancel everything". A cancel word anywhere
    // else ("soğanı iptal edin", "siparişte soğan istemiyorum") is NOT the order.
    const wholePhrase =
      /(^| )(siparis\w*|hepsini|hepsi|tumunu|tum siparisi|her seyi|komple) (iptal|vazgec)/.test(t) ||
      /(^| )cancel (the |my |this |our )?(whole |entire )?(order|everything|all)( |$)/.test(t) ||
      /(^| )(forget|scrap|drop) (the |my |this |our )?(whole |entire )?order( |$)/.test(t) ||
      /(^| )(cancel|forget|scrap) (it|that|this) (all|everything)( |$)/.test(t) ||
      /(^| )cancel all of it( |$)/.test(t) ||
      // "iptal hepsi boşaltın sepeti", "sepeti temizleyin", "empty the cart"
      /(^| )iptal (hepsi|hepsini|tumu|tumunu)( |$)/.test(t) ||
      /(^| )sepet\w* (bosalt|temizle|sifirla)\w*/.test(t) ||
      /(^| )(empty|clear) (the |my )?(cart|basket|order)( |$)/.test(t);
    // Or a bare cancel with only interjections around it ("yok iptal et", "of ya iptal", "wait cancel it pls").
    const FILL = new Set(['yok', 'abi', 'abla', 'tamam', 'ya', 'lan', 'of', 'off', 'hayir', 'evet', 'hocam', 'kardesim', 'ok',
      'please', 'pls', 'plz', 'wait', 'no', 'just', 'actually', 'aslinda', 'neyse', 'o', 'zaman', 'it', 'that', 'lutfen', 'artik']);

    // A reason ("yanlış", "wrong", "fazla oldu", "this") alone may mean the LAST
    // PICK ("yanlış seçtim iptal", "oops wrong, cancel that", "no, cancel this"
    // at an offer — review 30.11): it counts only next to an order word
    // ("i ordered the wrong thing, cancel it", "siparişi yanlış verdim iptal").
    const REASON = new Set(['yanlis', 'sey', 'verdim', 'wrong', 'thing', 'ordered', 'i', 'the', 'this', 'fazla', 'oldu', 'mistake', 'my', 'a']);
    const ORDER_WORD = /(^| )(ordered|order|siparis\w*|start over|bastan|from scratch)( |$)/;
    const CANCEL = /^(iptal|et|edin|ediyorum|edelim|vazgec\w*|cancel)$/;
    // Deferring or restarting, as WHOLE phrases only (holdout2 30.11: "iptal et
    // bırak", "iptal ediyorum ya sonra yazarım", "cancel it, sorry. let me start
    // over" kept the pack / the old cart). A lone "sorry", "sonra", "again" is
    // not one ("sorry, cancel that" may be the offer or the last pick — second
    // review 30.11). With such a phrase an apology may stand around it.
    const RESTART =
      /(^| )((let me |lets |let s )?start (it )?(all )?over( again)?|from scratch|bastan( basla\w*)?|yeniden basla\w*|sonra (yazar\w*|bakar\w*)|simdilik)( |$)/g;
    const restart = RESTART.test(t);
    let rest = t.replace(RESTART, ' ').replace(/(^| )((iptal|vazgec\w*)( et| edin| ediyorum)?) birak\w*( |$)/g, '$1$2$5');
    rest = rest.replace(/\s+/g, ' ').trim();
    const APOLOGY = new Set(['sorry', 'pardon', 'ozur', 'dilerim', 'kusura', 'bakmayin']);
    const ws = rest ? rest.split(' ') : [];
    const bare =
      ws.some((w) => /^(iptal|vazgec|cancel)/.test(w)) &&
      ws.every((w) => CANCEL.test(w) || FILL.has(w) || (restart && APOLOGY.has(w)) || (REASON.has(w) && ORDER_WORD.test(t)));
    if (!wholePhrase && !bare) return false;
    // An explicit whole-order phrase decides on its own ("iptal hepsi boşaltın
    // sepeti": the menu matcher took a word for a product — TR-192), unless it
    // keeps something ("hepsini iptal et kola hariç").
    if (wholePhrase) return !/\b(haric|except|disinda|but keep|kalsin)\b/.test(t);
    return !(await this.confirmTextNamesItem(ctx, raw));
  }

  private isFullCancelIntent(rawText: string): boolean {
    // Fold Turkish accents: "siparişi iptal et" and "vazgeçtim" must match the
    // ASCII phrase lists below.
    const text = deaccentTr(rawText);
    const words = text.split(/\s+/).filter(Boolean);
    if (isCancelQuestionOrRefusal(rawText)) return false;

    // Item-level indicators → definitely NOT a full cancel
    // Words that imply the user is referring to a specific item within the order
    const itemLevelIndicators = [
      'bunun', 'sunun', 'su', 'bu',          // "this", "that" (pointing to specific items)
      'icinden', 'icerisinden',               // "from within" (partial removal)
      'olani', 'olan', 'olanini',             // "the one that is" (specifying item)
      'tane', 'tanesini', 'tanesi',           // "piece" (specific qty)
      'birini', 'birisini',                   // "one of them"
    ];

    if (itemLevelIndicators.some(indicator => words.includes(indicator))) {
      return false;
    }

    // If text has 4+ words and contains a cancel keyword, it's likely item-level
    // (full cancel phrases are short: "iptal", "siparis iptal", "siparisi iptal et")
    if (words.length >= 4 && CANCEL_KEYWORDS.some(k => text.includes(k))) {
      return false;
    }

    // Pure cancel keywords (1-3 word phrases)
    const fullCancelPhrases = [
      'iptal', 'vazgec', 'istemiyorum', 'temizle',
      // everyday wording ("vazgeçtim" folds to vazgectim)
      'vazgectim', 'vazgectik', 'iptal edin', 'tamam iptal', 'artik istemiyorum',
      'siparisi istemiyorum', 'siparisimi istemiyorum', 'hicbirini istemiyorum',
      'siparisimi iptal', 'siparisimi iptal et', 'siparisimi iptal edin', 'siparisi iptal edin',
      'siparis iptal', 'siparisi iptal', 'siparisi iptal et',
      'siparis sil', 'hepsini iptal', 'hepsini sil',
      'tum siparisi iptal', 'her seyi iptal',
      'iptal et', 'iptal edelim', 'iptal ediyorum',
      // English
      'cancel', 'cancel it', 'cancel order', 'cancel the order', 'cancel my order', 'cancel everything',
      'cancel all', 'forget it', 'forget the order',
    ];

    // Check if text exactly matches a full cancel phrase
    if (fullCancelPhrases.includes(text)) return true;

    // If there's only one word and it's a cancel keyword, it's full cancel
    if (words.length === 1 && CANCEL_KEYWORDS.includes(words[0])) return true;

    // If the text starts with "siparis" + cancel keyword, it's full cancel.
    // A cancel WORD, 'sil' only as the delete verb: the old substring check
    // cancelled "siparis Şile'ye" / "siparisi Silivri'ye" (folded: sile, silivri).
    // "hepsini silin" / "tümünü iptal edin" are the whole order too (only the
    // bare "hepsini sil" was listed).
    const siparisLead = ['siparis', 'siparisi', 'siparisimi', 'hepsini', 'tumunu'];
    if (words.length <= 3 && siparisLead.includes(words[0]) && this.matchesCancelKeyword(text)) return true;

    // Otherwise, likely item-level removal (e.g., "salata iptal", "1 kola sil")
    return false;
  }

  // ==================== EXTERNAL INTEGRATION HELPERS ====================

  /**
   * Send a status notification to customer via WhatsApp
   * Called by webhook route when POS sends status updates
   */
  async sendStatusNotification(
    tenantId: string,
    conversationId: string,
    message: string,
  ): Promise<void> {
    await whatsappService.sendText(tenantId, conversationId, message);
  }
}

export const conversationFlowService = new ConversationFlowService();
