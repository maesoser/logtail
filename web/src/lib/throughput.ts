export interface ThroughputSummary {
  /** Logs per minute for every bucket. */
  rates: number[];
  /** Average over buckets that had traffic. */
  avg: number;
  peak: number;
  /** Rate of the last *complete* bucket; the final bucket is still filling up. */
  lastComplete: number | null;
}

export function summarizeThroughput(counts: number[], bucketMinutes: number): ThroughputSummary {
  const rates = counts.map(c => c / bucketMinutes);
  const active = rates.filter(r => r > 0);
  return {
    rates,
    avg: active.length > 0 ? active.reduce((sum, r) => sum + r, 0) / active.length : 0,
    peak: rates.reduce((max, r) => Math.max(max, r), 0),
    lastComplete: rates.length >= 2 ? rates[rates.length - 2] : null,
  };
}
