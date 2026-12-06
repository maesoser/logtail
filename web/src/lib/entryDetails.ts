import type { LogEntry, LogFilter } from '../types';
import { getFacilityName } from '../types';

// Short severity names as used in syslog selectors (facility.severity)
const SYSLOG_SEVERITY = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];

// Syslog selector notation, e.g. "daemon.err"
export function syslogSelector(entry: Pick<LogEntry, 'facility' | 'severity'>): string {
  return `${getFacilityName(entry.facility)}.${SYSLOG_SEVERITY[entry.severity] ?? entry.severity}`;
}

// The backend only reclassifies INFO -> ERROR and ERROR -> WARNING (see
// applyReclassificationLower), so the original level follows from the current one.
export function originalSeverity(entry: Pick<LogEntry, 'reclassified' | 'severity'>): number | undefined {
  if (!entry.reclassified) return undefined;
  if (entry.severity === 3) return 6; // ERROR came from INFO
  if (entry.severity === 4) return 3; // WARNING came from ERROR
  return undefined;
}

export const AROUND_WINDOW_MS = 60_000;

// Filter for "what else happened on this host around this entry": the same host
// within +/- windowMs of the entry's timestamp.
export function aroundThisTimeFilter(
  entry: Pick<LogEntry, 'hostname' | 'timestamp'>,
  windowMs = AROUND_WINDOW_MS,
): Partial<LogFilter> {
  const at = new Date(entry.timestamp).getTime();
  return {
    ...(entry.hostname ? { hostname: [entry.hostname] } : {}),
    from: new Date(at - windowMs).toISOString(),
    to: new Date(at + windowMs).toISOString(),
  };
}

// One plain-text line, handy to paste into a ticket or chat
export function formatLogLine(entry: Pick<LogEntry, 'timestamp' | 'hostname' | 'tag' | 'content'>): string {
  const source = [entry.hostname, entry.tag].filter(Boolean).join(' ');
  const prefix = source ? `${entry.timestamp} ${source}` : entry.timestamp;
  return entry.tag || entry.hostname ? `${prefix}: ${entry.content}` : `${prefix} ${entry.content}`;
}
