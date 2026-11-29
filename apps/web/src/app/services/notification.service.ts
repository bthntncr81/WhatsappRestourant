import { Injectable, signal } from '@angular/core';

@Injectable({
  providedIn: 'root',
})
export class NotificationService {
  private audio: HTMLAudioElement | null = null;
  private audioUnlocked = false;
  private repeatTimer: ReturnType<typeof setInterval> | null = null;

  soundEnabled = signal(this.loadSoundPref());

  toggleSound(): void {
    const next = !this.soundEnabled();
    this.soundEnabled.set(next);
    localStorage.setItem('whatres_sound_enabled', JSON.stringify(next));

    if (next) {
      this.unlockAudio();
    } else {
      this.stopRepeating();
    }
  }

  unlockAudio(): void {
    if (this.audioUnlocked) return;
    try {
      this.audio = new Audio('notification.wav');
      this.audio.volume = 1.0;
      const p = this.audio.play();
      if (p) {
        p.then(() => {
          this.audio!.pause();
          this.audio!.currentTime = 0;
          this.audioUnlocked = true;
        }).catch(() => { /* autoplay blocked */ });
      }
    } catch { /* ignore */ }
  }

  async playOrderNotification(): Promise<void> {
    if (!this.soundEnabled()) return;

    // Play immediately
    await this.playOnce();

    // Repeat 3 times with 2 second intervals
    this.stopRepeating();
    let count = 0;
    this.repeatTimer = setInterval(async () => {
      count++;
      if (count >= 3) {
        this.stopRepeating();
        return;
      }
      await this.playOnce();
    }, 2000);
  }

  /**
   * "Customer wants a person": three rings. Returns false when sound is off
   * or the browser blocked playback (the banner still shows).
   */
  async playHumanRequestAlert(times = 3): Promise<boolean> {
    if (!this.soundEnabled()) return false;
    // Silent test mode (29.11: a test panel kept ringing on the owner's speakers):
    // localStorage otorder_ses_sinama = "sessiz" → only the log line, no audio.
    if (this.silentTest()) {
      console.info(`[insan-istegi] ses calindi (sessiz sinama, ${times} bip)`);
      return true;
    }
    let ok = false;
    for (let i = 0; i < times; i++) {
      ok = (await this.playOnceChecked()) || ok;
      if (i < times - 1) await new Promise((r) => setTimeout(r, 1500));
    }
    console.info(`[insan-istegi] ses ${ok ? 'calindi' : 'calinamadi (tarayici engeli)'} (${times} bip)`);
    return ok;
  }

  private silentTest(): boolean {
    try {
      return localStorage.getItem('otorder_ses_sinama') === 'sessiz';
    } catch {
      return false;
    }
  }

  /** Reuses the element unlocked by the first click (Safari / iPad block new ones). */
  private async playOnceChecked(): Promise<boolean> {
    try {
      if (!this.audio) {
        this.audio = new Audio('notification.wav');
      }
      this.audio.volume = 1.0;
      this.audio.currentTime = 0;
      await this.audio.play();
      return true;
    } catch {
      return false;
    }
  }

  private stopRepeating(): void {
    if (this.repeatTimer) {
      clearInterval(this.repeatTimer);
      this.repeatTimer = null;
    }
  }

  private async playOnce(): Promise<void> {
    try {
      if (!this.audio) {
        this.audio = new Audio('notification.wav');
        this.audio.volume = 1.0;
      }
      this.audio.currentTime = 0;
      this.audio.volume = 1.0;
      await this.audio.play();
    } catch {
      try {
        this.audio = new Audio('notification.wav');
        this.audio.volume = 1.0;
        await this.audio.play();
      } catch { /* silent fail */ }
    }
  }

  private loadSoundPref(): boolean {
    try {
      const val = localStorage.getItem('whatres_sound_enabled');
      return val === null ? true : JSON.parse(val);
    } catch {
      return true;
    }
  }
}
