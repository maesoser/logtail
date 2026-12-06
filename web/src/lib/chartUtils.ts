export const MINUTE_MS = 60_000;

// Mirrors the backend's alignToBucket: round down to a bucket boundary,
// counted in minutes since local midnight.
export function alignToBucket(ts: number, bucketMinutes: number): number {
  const d = new Date(ts);
  const minutes = d.getHours() * 60 + d.getMinutes();
  const aligned = Math.floor(minutes / bucketMinutes) * bucketMinutes;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, aligned, 0, 0).getTime();
}

// The backend labels each bucket with the *end* of its interval, counted back
// from the current aligned bucket boundary (the last bucket also covers the
// still-open current interval). Rebuild absolute bucket start times from "now"
// so labels and click ranges share the browser's timezone.
export function computeBucketStarts(count: number, bucketMinutes: number, now = Date.now()): number[] {
  const bucketMs = bucketMinutes * MINUTE_MS;
  const lastEnd = alignToBucket(now, bucketMinutes);
  return Array.from({ length: count }, (_, i) => lastEnd - (count - i) * bucketMs);
}

export function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function formatCompactCount(v: number): string {
  return v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(v);
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

// Canvas charts can't resolve CSS variables, so read the computed color. A probe
// element is used (rather than reading the variable's text) so values such as
// light-dark(...) resolve to the color for the active theme.
export function resolveCssColor(cssVar: string, fallback: string): string {
  const match = /^var\((--[^),\s]+)/.exec(cssVar);
  if (!match) return cssVar;
  if (!getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim()) return fallback;

  const probe = document.createElement('span');
  probe.style.color = cssVar;
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  return resolved || fallback;
}
