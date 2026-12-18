// Cola de envío: agrupa las pulsaciones y nunca solapa dos envíos.

export class Sync {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirty = false;
  private running: Promise<void> | null = null;

  constructor(
    private readonly send: () => Promise<void>,
    // Pausa de escritura tras la que se envía y compila: corta para que la página llegue pronto.
    private readonly delay = 200,
  ) {}

  /** Lo que se ve todavía no está en Rust. */
  get busy(): boolean {
    return this.dirty || this.running !== null;
  }

  /** Hay cambios nuevos: se envían cuando la escritura haga una pausa. */
  touch(): void {
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delay);
  }

  /** Envía lo pendiente y espera a que termine. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    while (this.running || this.dirty) {
      if (!this.running) {
        this.dirty = false;
        this.running = this.send().finally(() => {
          this.running = null;
        });
      }
      await this.running;
    }
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.dirty = false;
  }
}
