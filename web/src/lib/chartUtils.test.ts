import { describe, expect, it } from 'vitest';
import { alignToBucket, computeBucketStarts, escapeHtml, formatCompactCount, resolveCssColor } from './chartUtils';

const local = (h: number, m: number) => new Date(2026, 11, 5, h, m, 0, 0).getTime();

describe('alignToBucket', () => {
  it.each([
    { name: '10-min bucket', now: local(10, 23), bucket: 10, expected: local(10, 20) },
    { name: 'on a boundary', now: local(10, 30), bucket: 10, expected: local(10, 30) },
    { name: '60-min bucket', now: local(11, 59), bucket: 60, expected: local(11, 0) },
    { name: '180-min bucket', now: local(14, 45), bucket: 180, expected: local(12, 0) },
  ])('$name', ({ now, bucket, expected }) => {
    expect(alignToBucket(now, bucket)).toBe(expected);
  });
});

describe('computeBucketStarts', () => {
  it('ends with the bucket before the current aligned boundary', () => {
    const starts = computeBucketStarts(3, 10, local(10, 23));
    expect(starts).toEqual([local(10, 0), local(10, 10), local(10, 20)].map(t => t - 10 * 60_000));
  });

  it('returns one start per bucket, oldest first and evenly spaced', () => {
    const starts = computeBucketStarts(144, 10, local(10, 23));
    expect(starts).toHaveLength(144);
    expect(starts[1] - starts[0]).toBe(10 * 60_000);
    expect(starts[143]).toBe(local(10, 10));
  });

  it('handles an empty histogram', () => {
    expect(computeBucketStarts(0, 10)).toEqual([]);
  });
});

describe('escapeHtml', () => {
  it('escapes markup characters in user-supplied names', () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  });
});

describe('formatCompactCount', () => {
  it.each([
    [0, '0'],
    [999, '999'],
    [1000, '1k'],
    [1689, '1.7k'],
    [2000, '2k'],
  ])('%d -> %s', (input, expected) => {
    expect(formatCompactCount(input)).toBe(expected);
  });
});

describe('resolveCssColor', () => {
  it('passes through plain colors', () => {
    expect(resolveCssColor('#ff0000', '#000')).toBe('#ff0000');
  });
});
