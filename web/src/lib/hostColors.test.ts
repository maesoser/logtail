import { describe, expect, it } from 'vitest';
import { hostnameColorMap } from './hostColors';

describe('hostnameColorMap', () => {
  it('assigns colors by alphabetical order regardless of input order', () => {
    const a = hostnameColorMap(['web-2', 'db-1', 'web-1']);
    const b = hostnameColorMap(['web-1', 'web-2', 'db-1']);
    expect([...a.entries()]).toEqual([...b.entries()]);
    expect(a.get('db-1')).not.toBe(a.get('web-1'));
  });

  it('de-duplicates names and wraps the palette', () => {
    const names = Array.from({ length: 12 }, (_, i) => `host-${String(i).padStart(2, '0')}`);
    const map = hostnameColorMap([...names, ...names]);
    expect(map.size).toBe(12);
    expect(map.get('host-10')).toBe(map.get('host-00'));
  });
});
