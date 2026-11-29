import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { HumanRequestDto, InboxService } from '../../services/inbox.service';
import { NotificationService } from '../../services/notification.service';
import { AuthService } from '../../services/auth.service';

/**
 * "Customer wants a person" alert, on every panel page (owner decision
 * 28.11.2026), for the roles that can answer in the inbox (OWNER / ADMIN /
 * AGENT). Polls the open requests; a request not yet opened rings and shows
 * this banner and flashes the tab title until someone opens the conversation.
 *
 * Sound (review 28.11): a request counts as rung only when the sound really
 * played (or sound is off) — a browser that blocked autoplay is retried on
 * the next poll, after the first click / key on the page unlocks audio. A
 * request that was opened and is asked again rings again. Sound off: banner
 * and title still show. A system notification only with permission already
 * granted (never asked from here).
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
          @for (r of unseen(); track r.conversationId) {
            <span class="who">{{ r.customerName || r.customerPhone }}</span>
          }
        </span>
        <button type="button" (click)="open(unseen()[0])">Konuşmayı aç</button>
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
  private sound = inject(NotificationService);
  private router = inject(Router);
  private auth = inject(AuthService);

  /** STAFF cannot open the inbox: no banner, no polling (review 28.11) */
  readonly canAnswer = this.auth.hasRole(['OWNER', 'ADMIN', 'AGENT']);
  unseen = signal<HumanRequestDto[]>([]);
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

  private poll(): void {
    this.inbox.getHumanRequests().subscribe({
      next: (res) => {
        const unseen = (res.data || []).filter((r) => !r.seen);
        this.unseen.set(unseen);
        // Opened (or gone) requests are forgotten: asked again, they ring again
        const live = new Set(unseen.map((r) => r.conversationId));
        for (const id of [...this.rung]) if (!live.has(id)) this.rung.delete(id);
        const fresh = unseen.filter((r) => !this.rung.has(r.conversationId));
        if (fresh.length > 0 && !this.ringing) void this.ring(fresh);
        if (unseen.length > 0) this.startTitle(unseen.length);
        else this.stopTitle();
      },
      error: () => undefined,
    });
  }

  private async ring(fresh: HumanRequestDto[]): Promise<void> {
    this.ringing = true;
    try {
      const played = await this.sound.playHumanRequestAlert();
      // Remembered only when it really rang (or sound is off): a blocked
      // autoplay is retried on the next poll
      if (played || !this.sound.soundEnabled()) fresh.forEach((r) => this.rung.add(r.conversationId));
      this.systemNotice(fresh[0]);
    } finally {
      this.ringing = false;
    }
  }

  private systemNotice(r: HumanRequestDto): void {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification('Müşteri yetkili istiyor', { body: r.customerName || r.customerPhone, tag: r.conversationId });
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
      document.title = on ? `(!) Yetkili bekleniyor (${this.titleCount})` : this.baseTitle;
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
