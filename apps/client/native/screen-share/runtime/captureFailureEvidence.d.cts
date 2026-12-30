export interface CaptureObsEvent {
  readonly reason: string;
  readonly count: number;
  readonly win32?: number;
  readonly status?: number;
  readonly hresult?: string;
  readonly operation?: string;
}

export interface CaptureFailureEvidence {
  readonly kind: 'capture-failure';
  readonly code: string | null;
  readonly reason: string;
  readonly obsModule: string | null;
  readonly stage: string | null;
  readonly boundary: 'entered' | 'returned' | null;
  readonly phase: string | null;
  readonly elapsedMs: number | null;
  readonly phaseLimitMs: number | null;
  readonly failureCode: string | null;
  readonly failureStage: string | null;
  readonly failureReason: string | null;
  readonly failureElapsedMs: number | null;
  readonly exitCode: number | null;
  readonly exitSignal: string | null;
  readonly obsEvents: readonly CaptureObsEvent[];
}

export function classifyCaptureFailure(failure: { readonly message?: unknown; readonly code?: unknown } | null,
  stderr: string): CaptureFailureEvidence;
export function sanitizeCaptureEvidence(value: unknown): CaptureFailureEvidence | null;
export function attachCaptureEvidence<T>(error: T, readStderr: () => string, settled?: () => boolean): T;
export function isEncoderRegistrationFailure(error: unknown): boolean;
