import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { HumanRequestDto, InboxService } from '../../services/inbox.service';
import { NotificationService } from '../../services/notification.service';

/**
 * "Customer wants a person" alert, on every panel page (owner decision
 * 28.11.2026): polls the open requests; a request not yet opened rings
 * (three times, once per request), shows this banner and flashes the tab
 * title until someone opens the conversation. Sound off / blocked by the
 * browser: the banner and the title still show. A system notification only
 * when the browser permission was already granted (never asked from here).
 */
@Component({
  selector: 'app-human-request-alert',
  standalone: true,
  template: `
    @if (unseen().length > 0) {
      <div class="human-alert" role="alert" data-testid="human-request-alert">
        <span class="dot"></span>
        <span class="text">
          <b>Müşteri yetkili istiyor</b>
          @for (r of unseen(); track r.conversationId) {
            <span class="who">{{ r.customerName || r.customerPhone }} · {{ minutes(r.requestedAt) }} dk</span>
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
        z-index: 50;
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

  unseen = signal<HumanRequestDto[]>([]);
  private rung = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private titleTimer: ReturnType<typeof setInterval> | null = null;
  private baseTitle = document.title;

  ngOnInit(): void {
    this.poll();
    this.timer = setInterval(() => this.poll(), 10_000);
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.stopTitle();
  }

  minutes(iso: string): number {
    return Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
  }

  open(r: HumanRequestDto): void {
    this.inbox.markHumanSeen(r.conversationId).subscribe({ next: () => this.poll(), error: () => undefined });
    this.router.navigate(['/inbox'], { queryParams: { c: r.conversationId } });
  }

  private poll(): void {
    this.inbox.getHumanRequests().subscribe({
      next: (res) => {
        const unseen = (res.data || []).filter((r) => !r.seen);
        this.unseen.set(unseen);
        // A request rings once (per request time: a repeated request rings again)
        const fresh = unseen.filter((r) => !this.rung.has(`${r.conversationId}@${r.requestedAt}`));
        if (fresh.length > 0) {
          fresh.forEach((r) => this.rung.add(`${r.conversationId}@${r.requestedAt}`));
          void this.sound.playHumanRequestAlert();
          this.systemNotice(fresh[0]);
        }
        if (unseen.length > 0) this.startTitle(unseen.length);
        else this.stopTitle();
      },
      error: () => undefined,
    });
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
    if (this.titleTimer) return;
    this.baseTitle = document.title.startsWith('(!)') ? this.baseTitle : document.title;
    let on = false;
    this.titleTimer = setInterval(() => {
      on = !on;
      document.title = on ? `(!) Yetkili bekleniyor (${n})` : this.baseTitle;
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
