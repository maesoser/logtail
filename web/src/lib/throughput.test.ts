import { describe, expect, it } from 'vitest';
import { summarizeThroughput } from './throughput';

describe('summarizeThroughput', () => {
  it('converts counts to logs/min and summarizes active buckets', () => {
    const s = summarizeThroughput([0, 10, 30, 20, 5], 10);
    expect(s.rates).toEqual([0, 1, 3, 2, 0.5]);
    expect(s.avg).toBeCloseTo((1 + 3 + 2 + 0.5) / 4);
    expect(s.peak).toBe(3);
    expect(s.lastComplete).toBe(2);
  });

  it('handles empty and single-bucket histograms', () => {
    expect(summarizeThroughput([], 10)).toEqual({ rates: [], avg: 0, peak: 0, lastComplete: null });
    expect(summarizeThroughput([12], 5).lastComplete).toBeNull();
  });
});
