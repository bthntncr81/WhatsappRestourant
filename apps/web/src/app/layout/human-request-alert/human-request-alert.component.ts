import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { HumanRequestDto, InboxService } from '../../services/inbox.service';
import { OrderService, PosFailureAlertDto } from '../../services/order.service';
import { NotificationService } from '../../services/notification.service';
import { AuthService } from '../../services/auth.service';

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
 * Sound (review 28.11): an alert counts as rung only when the sound really
 * played (or sound is off) — a browser that blocked autoplay is retried on
 * the next poll, after the first click / key on the page unlocks audio.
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
            <span class="who">#{{ p.orderNumber || '—' }}</span>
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
  shownNames = computed(() => this.unseen().slice(0, MAX_NAMES));
  moreNames = computed(() => Math.max(0, this.unseen().length - MAX_NAMES));
  /** Rung alert keys: "h:<conversationId>" / "p:<orderId>". */
  private rung = new Set<string>();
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

  private poll(): void {
    this.inbox.getHumanRequests().subscribe({
      next: (res) => {
        this.unseen.set((res.data || []).filter((r) => !r.seen));
        this.afterPoll();
      },
      error: () => undefined,
    });
    this.orders.getPosAlerts().subscribe({
      next: (res) => {
        this.posFailures.set(res.data || []);
        this.afterPoll();
      },
      error: () => undefined,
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
    // Opened (or gone) alerts are forgotten: if they come back, they ring again
    for (const k of [...this.rung]) if (!live.has(k)) this.rung.delete(k);
    const fresh = [...live.entries()].filter(([k]) => !this.rung.has(k));
    if (fresh.length > 0 && !this.ringing) void this.ring(fresh);
    const n = live.size;
    if (n > 0) this.startTitle(n);
    else this.stopTitle();
  }

  private async ring(fresh: Array<[string, { title: string; body: string; tag: string }]>): Promise<void> {
    this.ringing = true;
    try {
      const played = await this.sound.playHumanRequestAlert();
      // Remembered only when it really rang (or sound is off): a blocked
      // autoplay is retried on the next poll
      if (played || !this.sound.soundEnabled()) fresh.forEach(([k]) => this.rung.add(k));
      this.systemNotice(fresh[0][1]);
    } finally {
      this.ringing = false;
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
