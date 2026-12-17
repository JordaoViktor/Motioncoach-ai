export interface SmootherState {
  lastTimestampMs: number | null;
  ema: number | null;
  medianBuffer: number[];
}

export function createSmootherState(): SmootherState {
  return { lastTimestampMs: null, ema: null, medianBuffer: [] };
}

export function resetSmootherState(): SmootherState {
  return createSmootherState();
}

/**
 * Pure timestamp-aware exponential smoothing with optional median pre-filter.
 */
export function stepSmoother(
  state: SmootherState,
  value: number,
  timestampMs: number,
  tauMs: number,
  medianWindow: number,
): { state: SmootherState; value: number } {
  if (!Number.isFinite(value)) {
    return { state, value: state.ema ?? value };
  }

  let medianBuffer = state.medianBuffer;
  let filtered = value;
  if (medianWindow > 1) {
    medianBuffer = [...state.medianBuffer, value];
    if (medianBuffer.length > medianWindow) {
      medianBuffer.shift();
    }
    filtered = median([...medianBuffer].sort((a, b) => a - b));
  }

  if (state.ema === null || state.lastTimestampMs === null) {
    return {
      state: { lastTimestampMs: timestampMs, ema: filtered, medianBuffer },
      value: filtered,
    };
  }

  const dt = timestampMs - state.lastTimestampMs;
  if (dt <= 0) {
    return {
      state: { lastTimestampMs: timestampMs, ema: filtered, medianBuffer },
      value: filtered,
    };
  }

  const alpha = tauMs <= 0 ? 1 : 1 - Math.exp(-dt / tauMs);
  const ema = state.ema + alpha * (filtered - state.ema);
  return {
    state: { lastTimestampMs: timestampMs, ema, medianBuffer },
    value: ema,
  };
}

/**
 * Timestamp-aware exponential smoothing with optional median pre-filter.
 * Pure data structure; no implicit wall clock.
 */
export class TimestampedSmoother {
  private lastTimestampMs: number | null = null;
  private ema: number | null = null;
  private medianBuffer: number[] = [];

  constructor(
    private readonly tauMs: number,
    private readonly medianWindow: number,
  ) {}

  update(value: number, timestampMs: number): number {
    if (!Number.isFinite(value)) return this.ema ?? value;

    let filtered = value;
    if (this.medianWindow > 1) {
      this.medianBuffer.push(value);
      if (this.medianBuffer.length > this.medianWindow) {
        this.medianBuffer.shift();
      }
      filtered = median([...this.medianBuffer].sort((a, b) => a - b));
    }

    if (this.ema === null || this.lastTimestampMs === null) {
      this.ema = filtered;
      this.lastTimestampMs = timestampMs;
      return this.ema;
    }

    const dt = timestampMs - this.lastTimestampMs;
    this.lastTimestampMs = timestampMs;
    if (dt <= 0) {
      this.ema = filtered;
      return this.ema;
    }

    const alpha = this.tauMs <= 0 ? 1 : 1 - Math.exp(-dt / this.tauMs);
    this.ema = this.ema + alpha * (filtered - this.ema);
    return this.ema;
  }

  reset(): void {
    this.lastTimestampMs = null;
    this.ema = null;
    this.medianBuffer = [];
  }

  value(): number | null {
    return this.ema;
  }
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return ((sorted[mid - 1]! + sorted[mid]!) / 2) as number;
}
