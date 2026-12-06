import { describe, expect, it } from 'vitest';
import { aroundThisTimeFilter, formatLogLine, originalSeverity, syslogSelector } from './entryDetails';

describe('syslogSelector', () => {
  it.each([
    [3, 3, 'daemon.err'],
    [0, 0, 'kern.emerg'],
    [16, 6, 'local0.info'],
    [9, 4, 'cron.warning'],
  ])('facility %d severity %d -> %s', (facility, severity, expected) => {
    expect(syslogSelector({ facility, severity })).toBe(expected);
  });

  it('falls back to numbers for unknown values', () => {
    expect(syslogSelector({ facility: 99, severity: 9 })).toBe('99.9');
  });
});

describe('originalSeverity', () => {
  it.each([
    [{ reclassified: true, severity: 3 }, 6],
    [{ reclassified: true, severity: 4 }, 3],
    [{ reclassified: true, severity: 5 }, undefined],
    [{ reclassified: false, severity: 3 }, undefined],
    [{ severity: 3 }, undefined],
  ])('%j -> %s', (entry, expected) => {
    expect(originalSeverity(entry as { reclassified?: boolean; severity: number })).toBe(expected);
  });
});

describe('aroundThisTimeFilter', () => {
  it('combines the host with a +/- 1 minute window', () => {
    const f = aroundThisTimeFilter({ hostname: 'web-1', timestamp: '2026-12-06T12:00:00Z' });
    expect(f.hostname).toEqual(['web-1']);
    expect(f.from).toBe('2026-12-06T11:59:00.000Z');
    expect(f.to).toBe('2026-12-06T12:01:00.000Z');
  });

  it('omits the host filter when the entry has no hostname', () => {
    const f = aroundThisTimeFilter({ hostname: '', timestamp: '2026-12-06T12:00:00Z' });
    expect('hostname' in f).toBe(false);
    expect(f.from).toBeDefined();
  });

  it('supports a custom window', () => {
    const f = aroundThisTimeFilter({ hostname: 'h', timestamp: '2026-12-06T12:00:00Z' }, 5 * 60_000);
    expect(f.from).toBe('2026-12-06T11:55:00.000Z');
  });
});

describe('formatLogLine', () => {
  it('formats timestamp, source and content', () => {
    expect(formatLogLine({ timestamp: '2026-12-06T12:00:00Z', hostname: 'web-1', tag: 'nginx', content: 'boom' }))
      .toBe('2026-12-06T12:00:00Z web-1 nginx: boom');
  });

  it('skips missing host and tag', () => {
    expect(formatLogLine({ timestamp: 't', hostname: '', tag: '', content: 'x' })).toBe('t x');
    expect(formatLogLine({ timestamp: 't', hostname: 'h', tag: '', content: 'x' })).toBe('t h: x');
  });
});
