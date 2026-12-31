export interface CameraPauseHost {
  filming(): boolean;
  /** Monky is off screen and the camera may not follow it there. */
  offScreen(): boolean;
  switchCamera(on: boolean): Promise<void>;
  /** The camera could not be opened again. */
  failed(error: unknown): void;
}

/**
 * Turns the camera off when Monky leaves the screen and on again when it
 * returns. Android cuts the camera of an app off screen but never resumes the
 * capture, so it is released and opened anew.
 */
export class CameraPause {
  private readonly host: CameraPauseHost;
  private paused = false;
  /** One change at a time: the camera is free before it is opened again. */
  private queue: Promise<void> = Promise.resolve();

  constructor(host: CameraPauseHost) {
    this.host = host;
  }

  /** The person turned the camera on or off, or the call ended: nothing is left to bring back. */
  forget(): void {
    this.paused = false;
  }

  sync(): Promise<void> {
    this.queue = this.queue.then(() => this.apply());
    return this.queue;
  }

  private async apply(): Promise<void> {
    const offScreen = this.host.offScreen();
    if (offScreen === this.paused || (offScreen && !this.host.filming())) return;
    this.paused = offScreen;
    try {
      await this.host.switchCamera(!offScreen);
    } catch (error) {
      if (offScreen || (error instanceof Error && error.name === 'AbortError')) return;
      // It left the screen again while the camera was opening: the next return tries once more.
      if (this.host.offScreen()) this.paused = true;
      else this.host.failed(error);
    }
  }
}
