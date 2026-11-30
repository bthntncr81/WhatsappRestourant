/**
 * The order body sent to the POS (OtOrder POST /api/external/orders). Pure.
 *
 * WHY (28.11.2026): the push read `opt.name`, but the bot stores its choices as
 * { groupName, optionName, priceDelta } — so `modifiers` was ALWAYS [] and the
 * kitchen never got the pizzas / drinks of a package or a paid extra.
 *
 * Backward compatible: `modifiers` stays string[] (today's server prints it as
 * is). New fields are additive and ignored by a server that does not know them:
 *   items[].options          the same choices with POS id (when known), group, qty, price
 *   items[].quotedUnitPrice  the unit price the customer was told (options included)
 *   quotedTotal              the order total the customer was told (after discount, without delivery fee)
 * The server prices from its own records; the quoted values are for comparing.
 */

export interface PosPayloadOrderItem {
  menuItemId: string;
  menuItemName: string;
  qty: number;
  unitPrice: unknown;
  optionsJson: unknown;
  notes: string | null;
}

export interface PosPayloadOrder {
  id: string;
  deliveryType: string | null;
  customerName: string | null;
  customerPhone: string | null;
  deliveryAddress: string | null;
  notes: string | null;
  /** 'CASH' | 'CREDIT_CARD' (card at the door AND paid online are both CREDIT_CARD here) */
  paymentMethod?: string | null;
  /** Courier fee the bot told the customer (null = never told) */
  deliveryFee?: unknown;
  totalPrice: unknown;
  discountAmount: unknown;
  items: PosPayloadOrderItem[];
}

export interface PosOption {
  id?: string;
  group?: string;
  name: string;
  quantity: number;
  price: number;
}

export interface PosPayloadItem {
  menuItemId: string;
  quantity: number;
  modifiers: string[];
  notes?: string;
  options?: PosOption[];
  quotedUnitPrice: number;
}

export interface PosOrderPayload {
  externalOrderId: string;
  type: 'TAKEAWAY' | 'DELIVERY';
  customerName?: string;
  customerPhone?: string;
  customerAddress?: string;
  notes?: string;
  source: 'VOICE' | 'WHATSAPP';
  items: PosPayloadItem[];
  discount?: number;
  /** The courier fee the customer was told (delivery only); OtOrder otherwise applies its own default. */
  deliveryFee?: number;
  /**
   * OtOrder PaymentMethod: CASH / CREDIT_CARD (at the door or counter). NEVER
   * 'ONLINE': OtOrder stores ONLINE as an UNPAID online order (PENDING) — no
   * receipt, the courier sees "collect by card", deleted after 30 min. A paid
   * online order sends no paymentMethod and says so in the note instead.
   */
  paymentMethod?: 'CASH' | 'CREDIT_CARD';
  quotedTotal: number;
}

/** A successful online card payment of the order: what iyzico charged (sum of the successful payments). */
export interface OnlinePaid {
  amount: number;
}

/**
 * The payment method for the POS (owner default 29.11: the courier must know
 * how to collect). The bot stores CREDIT_CARD for BOTH the card at the door
 * and a card paid online, so `paidOnline` (a successful online card payment
 * exists) decides. Paid online → NOTHING (review 29.11: OtOrder reads
 * 'ONLINE' as unpaid + PENDING); the order note carries onlinePaidNote().
 * Unknown → not sent (today's behaviour).
 */
export function posPaymentMethod(paymentMethod: string | null | undefined, paidOnline: boolean): PosOrderPayload['paymentMethod'] {
  if (paidOnline) return undefined;
  if (paymentMethod === 'CASH') return 'CASH';
  if (paymentMethod === 'CREDIT_CARD') return 'CREDIT_CARD';
  return undefined;
}

/**
 * The order-note line of a paid online order: the kitchen / courier must not
 * collect again. iyzico charges the products only (review 29.11): on a
 * delivery with a courier fee the note says the fee is NOT included — the
 * fee still goes to the POS as deliveryFee (OtOrder rule) and is collected
 * at the door.
 */
export function onlinePaidNote(amount: number, courierFeeNotIncluded = false): string {
  return `ONLINE ÖDENDİ (${amount.toFixed(2)} TL${courierFeeNotIncluded ? ', kurye ücreti dahil değil' : ''}) — ürün bedelini TAHSİL ETMEYİN`;
}

/**
 * Does a courier fee apply on top of what was paid online? Only a delivery
 * whose told fee is > 0. A fee never told (null), a told fee of 0 or pickup:
 * no — the note never mentions a fee the customer was not told (review 29.11
 * third, DÜŞÜK-10).
 */
function courierFeeApplies(order: PosPayloadOrder): boolean {
  return toldCourierFee(order) != null;
}

/** The courier fee told to the customer on a delivery, when > 0; otherwise null (pickup, never told, 0). */
export function toldCourierFee(order: { deliveryType: string | null; deliveryFee?: unknown }): number | null {
  if (order.deliveryType === 'PICKUP' || order.deliveryFee == null) return null;
  const fee = Number(order.deliveryFee);
  return Number.isFinite(fee) && fee > 0 ? fee : null;
}

interface Choice {
  group?: string;
  name: string;
  price: number;
}

/** The stored choices of a line, in order, repeats kept. Older shapes (string, {name}) still read. */
export function readChoices(optionsJson: unknown): Choice[] {
  if (!Array.isArray(optionsJson)) return [];
  const out: Choice[] = [];
  for (const o of optionsJson as any[]) {
    const name = String(typeof o === 'string' ? o : o?.optionName ?? o?.name ?? '').trim();
    if (!name) continue;
    const price = Number(o?.priceDelta);
    const group = typeof o?.groupName === 'string' && o.groupName.trim() ? o.groupName.trim() : undefined;
    out.push({ group, name, price: Number.isFinite(price) ? price : 0 });
  }
  return out;
}

/** Lookup key of a POS option id: bot menu item + group + option name. */
export function optionIdKey(menuItemId: string, group: string | undefined, name: string): string {
  return `${menuItemId}|${group ?? ''}|${name}`;
}

/**
 * @param externalItemIds bot menu item id → POS item id
 * @param externalOptionIds optionIdKey → POS option id (only known ones)
 * `skipped`: lines with no POS id. They cannot be sent as lines, so they are
 * written into the order note — the kitchen must not silently miss a product.
 */
export function buildPosOrderPayload(
  order: PosPayloadOrder,
  externalItemIds: Map<string, string>,
  externalOptionIds: Map<string, string> = new Map(),
  onlinePaid: OnlinePaid | null = null,
): { payload: PosOrderPayload; skipped: PosPayloadOrderItem[] } {
  const paidOnline = onlinePaid != null;
  const items: PosPayloadItem[] = [];
  const skipped: PosPayloadOrderItem[] = [];

  for (const line of order.items) {
    const externalId = externalItemIds.get(line.menuItemId);
    if (!externalId) {
      skipped.push(line);
      continue;
    }
    const choices = readChoices(line.optionsJson);
    const options: PosOption[] = [];
    for (const c of choices) {
      const same = options.find((o) => o.name === c.name && o.group === c.group && o.price === c.price);
      if (same) {
        same.quantity += 1;
        continue;
      }
      const id = externalOptionIds.get(optionIdKey(line.menuItemId, c.group, c.name));
      options.push({ ...(id ? { id } : {}), ...(c.group ? { group: c.group } : {}), name: c.name, quantity: 1, price: c.price });
    }
    items.push({
      menuItemId: externalId,
      quantity: line.qty,
      modifiers: choices.map((c) => c.name),
      notes: line.notes || undefined,
      ...(options.length > 0 ? { options } : {}),
      quotedUnitPrice: Number(line.unitPrice),
    });
  }

  const missing = skipped
    .map((l) => {
      const names = readChoices(l.optionsJson).map((c) => c.name);
      return `${l.qty}x ${l.menuItemName}${names.length ? ` (${names.join(', ')})` : ''}${l.notes ? ` [${l.notes}]` : ''}`;
    })
    .join('; ');
  // The [VOICE] signature must stay at the start of the note, so these are appended.
  const notes = [
    order.notes || '',
    missing ? `POS'ta karşılığı olmayan ürün: ${missing}` : '',
    onlinePaid ? onlinePaidNote(onlinePaid.amount, courierFeeApplies(order)) : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    payload: {
      externalOrderId: order.id,
      type: order.deliveryType === 'PICKUP' ? 'TAKEAWAY' : 'DELIVERY',
      customerName: order.customerName || undefined,
      customerPhone: order.customerPhone || undefined,
      customerAddress: order.deliveryAddress || undefined,
      notes: notes || undefined,
      // Sesli asistan siparişleri not imzasıyla ayrışır — whatres Order'da
      // kaynak kolonu yok, şema değişikliğine değmeyecek kadar dar bir ihtiyaç.
      // startsWith: müşteri serbest metni notes'a EKLENEBİLİYOR ama başa geçemez;
      // sesli hattın notu her zaman [VOICE] ile başlar.
      source: order.notes?.startsWith('[VOICE]') ? 'VOICE' : 'WHATSAPP',
      items,
      // locationId is auto-resolved from IntegrationPartner in POS API
      discount: order.discountAmount ? Number(order.discountAmount) : undefined,
      ...(order.deliveryType !== 'PICKUP' && order.deliveryFee != null && Number.isFinite(Number(order.deliveryFee)) && Number(order.deliveryFee) >= 0
        ? { deliveryFee: Number(order.deliveryFee) }
        : {}),
      ...(posPaymentMethod(order.paymentMethod, paidOnline) ? { paymentMethod: posPaymentMethod(order.paymentMethod, paidOnline) } : {}),
      quotedTotal: Number(order.totalPrice),
    },
    skipped,
  };
}
