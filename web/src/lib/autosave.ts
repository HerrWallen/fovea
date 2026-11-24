export type AutosaveSaveFn = () => Promise<'saved' | 'pause' | 'noop'>;

export interface AutosaveControllerOptions {
  delayMs: number;
  onSave: AutosaveSaveFn;
}

/**
 * Debounced autosave scheduler that supports immediate flush (e.g. tab switch / blur)
 * and automatic pausing on conflict (409), missing file (404), or expired session (401).
 */
export class AutosaveController {
  private readonly delayMs: number;
  private readonly onSave: AutosaveSaveFn;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private paused = false;
  private inFlight = false;
  private pendingAfterFlight = false;

  constructor(options: AutosaveControllerOptions) {
    this.delayMs = options.delayMs;
    this.onSave = options.onSave;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  schedule(): void {
    if (this.paused) return;
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runSave();
    }, this.delayMs);
  }

  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pendingAfterFlight = false;
  }

  pause(): void {
    this.paused = true;
    this.cancel();
  }

  resume(): void {
    this.paused = false;
  }

  async flush(): Promise<void> {
    if (this.paused) return;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.runSave();
  }

  private async runSave(): Promise<void> {
    if (this.paused) return;
    if (this.inFlight) {
      this.pendingAfterFlight = true;
      return;
    }

    this.inFlight = true;
    try {
      const outcome = await this.onSave();
      if (outcome === 'pause') {
        this.pause();
      }
    } catch {
      this.pause();
    } finally {
      this.inFlight = false;
    }

    if (this.pendingAfterFlight && !this.paused) {
      this.pendingAfterFlight = false;
      this.schedule();
    }
  }
}
