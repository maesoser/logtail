import { useMemo } from 'react';
import type { HealthData, Stats, TimeRange } from '../types';
import { formatBytes, formatRetention } from '@/lib/format';

interface StatsStripProps {
  health: HealthData | null;
  stats: Stats | null;
  /** Counts per severity level for the current filters, ignoring the severity filter. */
  severityCounts: Record<number, number>;
  timeRange: TimeRange;
  onShowErrors: () => void;
}

interface StatProps {
  label: string;
  value: string;
  sub?: string;
  valueClassName?: string;
  onClick?: () => void;
}

function Stat({ label, value, sub, valueClassName = 'text-kumo-strong', onClick }: StatProps) {
  const body = (
    <>
      <span className="text-xs text-kumo-subtle whitespace-nowrap">{label}</span>
      <span className="flex items-baseline gap-1.5 whitespace-nowrap">
        <span className={`text-sm font-semibold tabular-nums ${valueClassName}`}>{value}</span>
        {sub && <span className="text-xs text-kumo-subtle tabular-nums">{sub}</span>}
      </span>
    </>
  );

  if (!onClick) return <div className="flex flex-col gap-0.5 shrink-0">{body}</div>;

  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col gap-0.5 shrink-0 text-left rounded-md -mx-1 px-1 hover:bg-kumo-tint cursor-pointer transition-colors"
    >
      {body}
    </button>
  );
}

function Divider() {
  return <div className="w-px h-5 bg-kumo-line shrink-0" />;
}

export function StatsStrip({ health, stats, severityCounts, timeRange, onShowErrors }: StatsStripProps) {
  const summary = useMemo(() => {
    const used = health?.bufferUsedBytes ?? 0;
    const total = health?.bufferSizeBytes ?? 0;
    const histogram = stats?.histogram ?? [];
    // Use the last *complete* bucket; the final one is still filling up.
    const lastComplete = histogram.length >= 2 ? histogram[histogram.length - 2] : undefined;
    const rate = lastComplete && stats ? lastComplete.count / stats.bucketMinutes : null;
    const errors = [0, 1, 2, 3].reduce((n, level) => n + (severityCounts[level] ?? 0), 0);

    return {
      entries: health ? health.bufferCount.toLocaleString() : '—',
      bufferPct: total > 0 ? `${((used / total) * 100).toFixed(1)}%` : '—',
      bufferSub: total > 0 ? `${formatBytes(used)} / ${formatBytes(total)}` : undefined,
      retention: formatRetention(stats?.oldestTimestamp ?? null, stats?.newestTimestamp ?? null)?.replace(' stored', '') ?? '—',
      rate: rate === null ? '—' : rate.toFixed(1),
      errors,
    };
  }, [health, stats, severityCounts]);

  return (
    <div className="border-b border-kumo-line bg-kumo-base px-4 py-2 flex items-center gap-4 md:gap-6 overflow-x-auto">
      <Stat label="Entries" value={summary.entries} />
      <Divider />
      <Stat label="Buffer" value={summary.bufferPct} sub={summary.bufferSub} />
      <Divider />
      <Stat label="Retention" value={summary.retention} />
      <Divider />
      <Stat label="Rate" value={summary.rate} sub="logs/min" />
      <Divider />
      <Stat
        label="Errors"
        value={summary.errors.toLocaleString()}
        sub={`last ${timeRange}`}
        valueClassName={summary.errors > 0 ? 'text-kumo-danger' : 'text-kumo-strong'}
        onClick={summary.errors > 0 ? onShowErrors : undefined}
      />
    </div>
  );
}
