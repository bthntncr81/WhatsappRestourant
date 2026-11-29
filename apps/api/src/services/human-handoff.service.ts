/**
 * "The customer wants a person" (owner decision 28.11.2026): the bot keeps
 * taking the order, staff are told (WhatsApp notice), the panel rings and
 * highlights the conversation until someone opens it, and if no staff member
 * replies within Tenant.humanBusyMinutes the customer gets ONE "we are busy,
 * we will get back to you" message.
 *
 * State lives on the conversation (humanRequestedAt / SeenAt / RepliedAt /
 * BusyNoticeAt / ClosedAt). The busy notice is claimed with a conditional
 * updateMany, so two worker processes never send it twice.
 */
import prisma from '../db/prisma';
import { createLogger } from '../logger';
import { whatsappService } from './whatsapp.service';

const logger = createLogger();

/** Sent once when no staff reply came in time (English via the send layer). */
export const HUMAN_BUSY_NOTICE =
  'Şu an yoğunluk nedeniyle ekibimiz hemen dönemedi; en kısa sürede size döneceğiz. Bu arada siparişinizle ilgilenmeye devam edebilirim.';

const STALE_MS = 23 * 60 * 60 * 1000;

/** The answer to a request for a person (open hours). */
export const HUMAN_FORWARDED_REPLY =
  'Talebinizi restoran ekibimize ilettim. Bu arada siparişinizle ilgilenmeye devam edebilirim; ne yapmak istersiniz?';
/** The same when the rest of the message is answered right after (an address, a payment, an item). */
export const HUMAN_FORWARDED_SHORT = 'Talebinizi restoran ekibimize ilettim.';

/** Sent instead of "ilettim" when the restaurant is closed: no busy timer then. */
export const HUMAN_CLOSED_REPLY =
  'Talebinizi restoran ekibimize ilettim. Şu an kapalıyız; açıldığımızda ekibimiz size dönecek. Bu arada siparişinizle ilgili sorularınızı yanıtlayabilirim.';

/**
 * Is the restaurant closed right now by its working hours (Europe/Istanbul)?
 * Same rules as the flow's closed-hours reply: a closed day (top-level
 * `closed: string[]` or per-day `closed: true`), outside open–close (overnight
 * ranges span midnight); all-day (allDay or open === close) is open.
 */
export function isClosedByWorkingHours(workingHours: unknown, now = new Date()): boolean {
  const wh = workingHours as any;
  if (!wh || typeof wh !== 'object') return false;
  const tr = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Istanbul' }));
  const today = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][tr.getDay()];
  const hm = `${String(tr.getHours()).padStart(2, '0')}:${String(tr.getMinutes()).padStart(2, '0')}`;
  const closedDays: string[] = Array.isArray(wh.closed) ? wh.closed : [];
  const day = wh[today];
  if (closedDays.includes(today) || day?.closed === true) return true;
  const allDay = day?.allDay === true || (!!day?.open && day.open === day.close);
  if (allDay || !day?.open || !day?.close) return false;
  const openNow = day.open < day.close ? hm >= day.open && hm < day.close : hm >= day.open || hm < day.close;
  return !openNow;
}

/** An open request: asked, not replied, not closed. */
const OPEN = { humanRequestedAt: { not: null }, humanRepliedAt: null, humanClosedAt: null } as const;

export interface OpenHumanRequest {
  conversationId: string;
  customerName: string | null;
  customerPhone: string;
  requestedAt: string;
  seen: boolean;
  busyNoticeSent: boolean;
}

class HumanHandoffService {
  /**
   * A new request. A request still open keeps its first time (the busy timer
   * is not restarted by the customer repeating it); a replied / closed one
   * starts over.
   */
  async markRequested(tenantId: string, conversationId: string, opts: { closed?: boolean } = {}): Promise<void> {
    const now = new Date();
    // One cycle per request: while a request is open (not replied / closed)
    // a repeat opens no new cycle and never a second busy notice. When the
    // restaurant is closed the busy timer is not set (the notice is marked
    // as not needed); the staff notice and the panel alert still happen.
    const reopened = await prisma.conversation.updateMany({
      where: {
        id: conversationId,
        tenantId,
        // a request older than 23 h is over (weeks later a new one starts fresh)
        OR: [
          { humanRequestedAt: null },
          { humanRepliedAt: { not: null } },
          { humanClosedAt: { not: null } },
          { humanRequestedAt: { lte: new Date(now.getTime() - STALE_MS) } },
        ],
      },
      data: {
        humanRequestedAt: now,
        humanSeenAt: null,
        humanRepliedAt: null,
        humanBusyNoticeAt: opts.closed ? now : null,
        humanClosedAt: null,
      },
    });
    if (reopened.count === 0) {
      // still open: ring again in the panel (someone may have opened and left it)
      await prisma.conversation.updateMany({ where: { id: conversationId, tenantId, ...OPEN }, data: { humanSeenAt: null } });
    }
  }

  /** Opened in the panel: the sound / banner stop; the badge stays until a reply. */
  async markSeen(tenantId: string, conversationId: string): Promise<void> {
    await prisma.conversation.updateMany({
      where: { id: conversationId, tenantId, ...OPEN, humanSeenAt: null },
      data: { humanSeenAt: new Date() },
    });
  }

  /** A staff member wrote to the customer: no busy notice any more. */
  async markReplied(tenantId: string, conversationId: string): Promise<void> {
    await prisma.conversation.updateMany({
      where: { id: conversationId, tenantId, ...OPEN },
      data: { humanRepliedAt: new Date(), humanSeenAt: new Date() },
    });
  }

  /** The customer withdrew ("boşver", "never mind"), cancelled or reset: closed without a notice. */
  async close(tenantId: string, conversationId: string): Promise<void> {
    await prisma.conversation.updateMany({
      where: { id: conversationId, tenantId, ...OPEN },
      data: { humanClosedAt: new Date() },
    });
  }

  async isOpen(tenantId: string, conversationId: string): Promise<boolean> {
    const n = await prisma.conversation.count({ where: { id: conversationId, tenantId, ...OPEN } });
    return n > 0;
  }

  /** Open requests of a tenant for the panel, oldest first. */
  async listOpen(tenantId: string): Promise<OpenHumanRequest[]> {
    const rows = await prisma.conversation.findMany({
      where: { tenantId, ...OPEN },
      orderBy: { humanRequestedAt: 'asc' },
      take: 50,
      select: {
        id: true,
        customerName: true,
        customerPhone: true,
        humanRequestedAt: true,
        humanSeenAt: true,
        humanBusyNoticeAt: true,
      },
    });
    return rows.map((r) => ({
      conversationId: r.id,
      customerName: r.customerName,
      customerPhone: r.customerPhone,
      requestedAt: (r.humanRequestedAt as Date).toISOString(),
      seen: !!r.humanSeenAt,
      busyNoticeSent: !!r.humanBusyNoticeAt,
    }));
  }

  /**
   * Worker tick: one busy notice per open request older than the tenant's
   * humanBusyMinutes (0 = off). Returns the number sent.
   */
  async sendBusyNotices(now = new Date()): Promise<number> {
    // Older than 23 h (worker was down): WhatsApp's 24 h window may be closed
    // — closed without a message, never a late "we are busy".
    // Every open request older than 23 h is over (with or without a notice —
    // review 28.11: answered by phone, it stayed open and on top for ever).
    await prisma.conversation.updateMany({
      where: { ...OPEN, humanRequestedAt: { lte: new Date(now.getTime() - STALE_MS) } },
      data: { humanClosedAt: now },
    });
    const candidates = await prisma.conversation.findMany({
      where: {
        ...OPEN,
        humanBusyNoticeAt: null,
        humanRequestedAt: { lte: new Date(now.getTime() - 60_000) },
        tenant: { humanBusyMinutes: { gt: 0 } },
      },
      orderBy: { humanRequestedAt: 'asc' },
      take: 100,
      select: { id: true, tenantId: true, humanRequestedAt: true, tenant: { select: { humanBusyMinutes: true } } },
    });
    let sent = 0;
    for (const c of candidates) {
      const minutes = c.tenant?.humanBusyMinutes ?? 3;
      if (!minutes || minutes <= 0) continue;
      const due = new Date(now.getTime() - minutes * 60_000);
      if ((c.humanRequestedAt as Date) > due) continue;
      // A worker that was down: "we could not get back to you right away" hours
      // later is wrong — the notice is skipped (marked), never sent late.
      const late = (c.humanRequestedAt as Date).getTime() < now.getTime() - (minutes + 15) * 60_000;
      if (late) {
        await prisma.conversation.updateMany({
          where: { id: c.id, tenantId: c.tenantId, ...OPEN, humanBusyNoticeAt: null },
          data: { humanBusyNoticeAt: now },
        });
        continue;
      }
      // Claim: only the process whose write changed the row sends.
      const claimed = await prisma.conversation.updateMany({
        where: { id: c.id, tenantId: c.tenantId, ...OPEN, humanBusyNoticeAt: null, humanRequestedAt: { lte: due } },
        data: { humanBusyNoticeAt: now },
      });
      if (claimed.count !== 1) continue;
      try {
        // The customer wrote minutes ago, so WhatsApp's 24 h window is open.
        // A failed send is logged and not retried (one notice, never a loop).
        await whatsappService.sendText(c.tenantId, c.id, HUMAN_BUSY_NOTICE);
        sent += 1;
      } catch (error) {
        logger.warn({ error, tenantId: c.tenantId, conversationId: c.id }, 'Human busy notice failed');
      }
    }
    return sent;
  }
}

export const humanHandoffService = new HumanHandoffService();
