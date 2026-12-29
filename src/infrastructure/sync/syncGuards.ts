/**
 * Small concurrency guards for sync: single-flight initialization,
 * serialized snapshot handling, debounced network-restore, and
 * per-collection delta markers.
 */

export function createSingleFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | null = null;
  return () => {
    if (!inFlight) {
      inFlight = fn().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };
}

/** Runs async tasks one at a time, in enqueue order. */
export class SerialQueue {
  private chain: Promise<void> = Promise.resolve();

  enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(task, task);
    // Keep the chain alive after a failed task; caller still sees rejection.
    this.chain = run.catch(() => {});
    return run;
  }
}

export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  waitMs: number,
): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return (...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, waitMs);
    (timer as any)?.unref?.();
  };
}

export interface KeyValueAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/**
 * Per-collection delta markers. One collection advancing must never make
 * another collection skip documents, and a failed collection keeps its
 * old marker so its documents are retried. Markers never move backwards.
 */
export class CollectionMarkerStore {
  constructor(private storage: KeyValueAdapter) {}

  private key(collection: string): string {
    return `financy_sync_marker_${collection}`;
  }

  async get(collection: string, fallback = 0): Promise<number> {
    try {
      const raw = await this.storage.getItem(this.key(collection));
      const value = raw === null ? NaN : Number(raw);
      return Number.isFinite(value) && value > 0 ? value : fallback;
    } catch {
      return fallback;
    }
  }

  async advance(collection: string, timestamp: number): Promise<void> {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return;
    const current = await this.get(collection, 0);
    if (timestamp > current) {
      await this.storage.setItem(this.key(collection), String(timestamp));
    }
  }
}
