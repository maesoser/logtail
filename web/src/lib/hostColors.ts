// Distinct colors that work on both light and dark backgrounds, intentionally
// different from the severity palette so there's no visual confusion.
const HOSTNAME_COLORS = [
  '#6366f1', // indigo
  '#06b6d4', // cyan
  '#f59e0b', // amber
  '#10b981', // emerald
  '#ec4899', // pink
  '#8b5cf6', // violet
  '#14b8a6', // teal
  '#f97316', // orange
  '#84cc16', // lime
  '#e11d48', // rose
];

export const OTHER_HOSTNAMES_COLOR = '#9ca3af';

// Colors follow alphabetical order, not rank, so a host keeps its color when
// traffic shifts and the ranking reshuffles between refreshes.
export function hostnameColorMap(hostnames: Iterable<string>): Map<string, string> {
  const sorted = [...new Set(hostnames)].sort((a, b) => a.localeCompare(b));
  return new Map(sorted.map((name, i) => [name, HOSTNAME_COLORS[i % HOSTNAME_COLORS.length]]));
}
