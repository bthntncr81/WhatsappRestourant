import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { HumanRequestDto, InboxService } from '../../services/inbox.service';
import { OrderService, PosFailureAlertDto } from '../../services/order.service';
import { NotificationService } from '../../services/notification.service';
import { AuthService } from '../../services/auth.service';
import { afterRing, planRing, RingState } from './ring-plan';

const RING_STATE_KEY = 'otorder_uyari_calan';

/** Names shown in the banner; the rest is "+N kişi daha" (29.11: ~50 open requests covered half the screen). */
const MAX_NAMES = 3;

/**
 * Panel-wide alerts, on every page (owner decision 28.11.2026), for the roles
 * that can answer in the inbox and see orders (OWNER / ADMIN / AGENT):
 *  1. "Customer wants a person": a request not yet opened rings, shows this
 *     banner and flashes the tab title until someone opens the conversation.
 *  2. "Order did not reach the POS" (manager 29.11): an open order whose POS
 *     push gave up after all retries rings the same way and stays on the
 *     banner while it is open — a tenant without notify phones must not miss it.
 *
 * Sound (ring-plan.ts, manager 29.11): a NEW alert rings once (3 beeps), then
 * only the banner and badge stay; while something is open a 1-beep reminder
 * at most every 2 minutes. What rang is kept in sessionStorage, so a page
 * change or reload does not ring again. An alert counts as rung only when
 * the sound really played (or sound is off) — a blocked autoplay is retried
 * on the next poll, after the first click / key unlocks audio.
 * Sound off: banner and title still show. A system notification only with
 * permission already granted (never asked from here).
 */
@Component({
  selector: 'app-human-request-alert',
  standalone: true,
  template: `
    @if (canAnswer && unseen().length > 0) {
      <div class="human-alert" role="status" aria-live="polite" data-testid="human-request-alert">
        <span class="dot" aria-hidden="true"></span>
        <span class="text">
          <b>Müşteri yetkili istiyor</b>
          @for (r of shownNames(); track r.conversationId) {
            <span class="who">{{ r.customerName || r.customerPhone }}</span>
          }
          @if (moreNames() > 0) {
            <span class="who">+{{ moreNames() }} kişi daha</span>
          }
        </span>
        <button type="button" (click)="open(unseen()[0])">Konuşmayı aç</button>
      </div>
    }
    @if (canAnswer && posFailures().length > 0) {
      <div class="human-alert" role="alert" data-testid="pos-failure-alert">
        <span class="dot" aria-hidden="true"></span>
        <span class="text">
          <b>POS'a ulaşmayan sipariş — elle girin</b>
          @for (p of posFailures().slice(0, MAX_NAMES); track p.orderId) {
            <span class="who">
              #{{ p.orderNumber || '—' }}
              <button
                type="button"
                class="ack"
                [disabled]="acking().has(p.orderId)"
                (click)="acknowledge(p)"
                [attr.aria-label]="'Sipariş #' + (p.orderNumber || '—') + ' elle girildi'"
                data-testid="pos-ack"
              >
                Elle girdim
              </button>
            </span>
          }
          @if (posFailures().length > MAX_NAMES) {
            <span class="who">+{{ posFailures().length - MAX_NAMES }} sipariş daha</span>
          }
        </span>
        <button type="button" (click)="openOrders()">Siparişlere git</button>
      </div>
    }
  `,
  styles: [
    `
      .human-alert {
        position: sticky;
        top: 0;
        z-index: 1000;
        display: flex;
        align-items: center;
        gap: var(--spacing-md, 12px);
        padding: var(--spacing-sm, 8px) var(--spacing-md, 12px);
        background: var(--color-danger, #d93025);
        color: #fff;
        font-size: 14px;
      }
      .dot {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: #fff;
        animation: pulse 1s infinite;
      }
      @media (prefers-reduced-motion: reduce) {
        .dot {
          animation: none;
        }
      }
      .text {
        flex: 1;
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-sm, 8px);
      }
      .who {
        opacity: 0.9;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      button.ack {
        padding: 2px 8px;
        font-size: 12px;
      }
      button:disabled {
        opacity: 0.6;
        cursor: default;
      }
      button {
        border: 1px solid #fff;
        background: transparent;
        color: #fff;
        border-radius: var(--radius-sm, 6px);
        padding: 4px 10px;
        cursor: pointer;
      }
      @keyframes pulse {
        50% {
          opacity: 0.3;
        }
      }
    `,
  ],
})
export class HumanRequestAlertComponent implements OnInit, OnDestroy {
  private inbox = inject(InboxService);
  private orders = inject(OrderService);
  private sound = inject(NotificationService);
  private router = inject(Router);
  private auth = inject(AuthService);

  readonly MAX_NAMES = MAX_NAMES;
  /** STAFF cannot open the inbox or orders: no banner, no polling (review 28.11) */
  readonly canAnswer = this.auth.hasRole(['OWNER', 'ADMIN', 'AGENT']);
  unseen = signal<HumanRequestDto[]>([]);
  posFailures = signal<PosFailureAlertDto[]>([]);
  /** Orders whose "Elle girdim" is on its way (button disabled meanwhile). */
  acking = signal<ReadonlySet<string>>(new Set());
  shownNames = computed(() => this.unseen().slice(0, MAX_NAMES));
  moreNames = computed(() => Math.max(0, this.unseen().length - MAX_NAMES));
  /** Rung alert keys ("h:<conversationId>" / "p:<orderId>") + last ring time, per browser session. */
  private ringState: RingState = this.loadRingState();
  private ringing = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private titleTimer: ReturnType<typeof setInterval> | null = null;
  private titleCount = 0;
  private baseTitle = document.title;
  private readonly unlock = () => this.sound.unlockAudio();

  ngOnInit(): void {
    if (!this.canAnswer) return;
    // The first click / key anywhere unlocks audio for the whole session
    document.addEventListener('pointerdown', this.unlock, { once: true });
    document.addEventListener('keydown', this.unlock, { once: true });
    this.poll();
    this.timer = setInterval(() => this.poll(), 10_000);
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    document.removeEventListener('pointerdown', this.unlock);
    document.removeEventListener('keydown', this.unlock);
    this.stopTitle();
  }

  open(r: HumanRequestDto): void {
    // "Seen" is written by the inbox once the conversation is really open
    this.router.navigate(['/inbox'], { queryParams: { c: r.conversationId } });
  }

  openOrders(): void {
    this.router.navigate(['/orders']);
  }

  /** "Elle girdim": the order was entered into the POS by hand — it leaves the band (and stops ringing). */
  acknowledge(p: PosFailureAlertDto): void {
    if (this.acking().has(p.orderId)) return;
    this.acking.update((s) => new Set(s).add(p.orderId));
    const done = () =>
      this.acking.update((s) => {
        const n = new Set(s);
        n.delete(p.orderId);
        return n;
      });
    this.orders.acknowledgePosFailure(p.orderId).subscribe({
      next: () => {
        this.posFailures.update((list) => list.filter((x) => x.orderId !== p.orderId));
        done();
        this.afterPoll();
      },
      error: () => done(), // stays on the band; the next poll shows the truth
    });
  }

  private poll(): void {
    // Both lists first, then ONE sound decision (two separate decisions rang twice)
    let pending = 2;
    const done = () => {
      if (--pending === 0) this.afterPoll();
    };
    this.inbox.getHumanRequests().subscribe({
      next: (res) => this.unseen.set((res.data || []).filter((r) => !r.seen)),
      error: () => done(),
      complete: () => done(),
    });
    this.orders.getPosAlerts().subscribe({
      next: (res) => this.posFailures.set(res.data || []),
      error: () => done(),
      complete: () => done(),
    });
  }

  private afterPoll(): void {
    const live = new Map<string, { title: string; body: string; tag: string }>();
    for (const r of this.unseen()) {
      live.set(`h:${r.conversationId}`, { title: 'Müşteri yetkili istiyor', body: r.customerName || r.customerPhone, tag: r.conversationId });
    }
    for (const p of this.posFailures()) {
      live.set(`p:${p.orderId}`, { title: "POS'a ulaşmayan sipariş", body: `#${p.orderNumber || '—'} — elle girin`, tag: p.orderId });
    }
    const plan = planRing([...live.keys()], this.ringState, Date.now());
    this.ringState = plan.state;
    this.saveRingState();
    if (plan.action !== 'none' && !this.ringing) {
      const first = live.get(plan.mark[0] ?? [...live.keys()][0])!;
      void this.ring(plan.action === 'new' ? 3 : 1, plan.mark, plan.action === 'new' ? first : null);
    }
    const n = live.size;
    if (n > 0) this.startTitle(n);
    else this.stopTitle();
  }

  private async ring(beeps: number, mark: string[], notice: { title: string; body: string; tag: string } | null): Promise<void> {
    this.ringing = true;
    try {
      const played = await this.sound.playHumanRequestAlert(beeps);
      // Remembered only when it really rang (or sound is off): a blocked
      // autoplay is retried on the next poll
      if (played || !this.sound.soundEnabled()) {
        this.ringState = afterRing(this.ringState, mark, Date.now());
        this.saveRingState();
      }
      if (notice) this.systemNotice(notice);
    } finally {
      this.ringing = false;
    }
  }

  private loadRingState(): RingState {
    try {
      const v = JSON.parse(sessionStorage.getItem(RING_STATE_KEY) || 'null');
      if (v && Array.isArray(v.rung) && typeof v.lastRingAt === 'number') return v;
    } catch {
      /* private mode / blocked storage: in-memory only */
    }
    return { rung: [], lastRingAt: 0 };
  }

  private saveRingState(): void {
    try {
      sessionStorage.setItem(RING_STATE_KEY, JSON.stringify(this.ringState));
    } catch {
      /* in-memory only */
    }
  }

  private systemNotice(n: { title: string; body: string; tag: string }): void {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification(n.title, { body: n.body, tag: n.tag });
      }
    } catch {
      /* not supported */
    }
  }

  private startTitle(n: number): void {
    this.titleCount = n;
    if (this.titleTimer) return;
    this.baseTitle = document.title.startsWith('(!)') ? this.baseTitle : document.title;
    let on = false;
    this.titleTimer = setInterval(() => {
      on = !on;
      document.title = on ? `(!) Yetkili / POS bekleniyor (${this.titleCount})` : this.baseTitle;
    }, 1000);
  }

  private stopTitle(): void {
    if (this.titleTimer) {
      clearInterval(this.titleTimer);
      this.titleTimer = null;
      document.title = this.baseTitle;
    }
  }
}
