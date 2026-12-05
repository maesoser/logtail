import { useCallback, useMemo } from 'react';
import { Button } from '@cloudflare/kumo';
import type { HealthData, LatencyStats, Stats, TimeRange } from '../types';
import { SEVERITY_LEVELS } from '../types';
import { formatBytes, formatMs, formatRetention, formatWindow } from '@/lib/format';
import { summarizeThroughput } from '@/lib/throughput';
import { computeBucketStarts } from '@/lib/chartUtils';
import { BucketChart, type BucketSeries } from './BucketChart';
import { HoverPopover } from './HoverPopover';

interface StatsStripProps {
  health: HealthData | null;
  stats: Stats | null;
  /** Counts per severity level for the current filters, ignoring the severity filter. */
  severityCounts: Record<number, number>;
  timeRange: TimeRange;
  onShowErrors: () => void;
}

const ERROR_LEVELS = [0, 1, 2, 3];
const THROUGHPUT_COLOR = '#6366f1';

interface StatProps {
  label: string;
  value: string;
  sub?: string;
  valueClassName?: string;
  /** Detail shown in a popover on hover, click or tap. */
  popover?: React.ReactNode;
  popoverClassName?: string;
}

function Stat({ label, value, sub, valueClassName = 'text-kumo-strong', popover, popoverClassName }: StatProps) {
  const body = (
    <>
      <span className="text-xs text-kumo-subtle whitespace-nowrap">{label}</span>
      <span className="flex items-baseline gap-1.5 whitespace-nowrap">
        <span className={`text-sm font-semibold tabular-nums ${valueClassName}`}>{value}</span>
        {sub && <span className="text-xs text-kumo-subtle tabular-nums">{sub}</span>}
      </span>
    </>
  );

  if (!popover) return <div className="flex flex-col gap-0.5 shrink-0">{body}</div>;

  return (
    <HoverPopover
      content={popover}
      popupClassName={popoverClassName}
      triggerClassName="flex flex-col gap-0.5 shrink-0 text-left rounded-md -mx-1 px-1 hover:bg-kumo-tint cursor-pointer transition-colors"
    >
      {body}
    </HoverPopover>
  );
}

function Divider() {
  return <div className="w-px h-5 bg-kumo-line shrink-0" />;
}

function PopoverTitle({ children }: { children: React.ReactNode }) {
  return <div className="text-xs font-medium text-kumo-subtle uppercase tracking-wide mb-2">{children}</div>;
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-kumo-subtle">{label}</span>
      <span className="text-base font-semibold text-kumo-default tabular-nums">{value}</span>
      {sub && <span className="text-xs text-kumo-subtle">{sub}</span>}
    </div>
  );
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function BufferPopover({ health, stats, retention }: { health: HealthData; stats: Stats | null; retention: string | null }) {
  const usedPct = health.bufferSizeBytes > 0 ? Math.round((health.bufferUsedBytes / health.bufferSizeBytes) * 100) : 0;
  const barColor =
    usedPct >= 90 ? 'var(--color-severity-error)' :
    usedPct >= 70 ? 'var(--color-severity-warning)' :
    'var(--color-kumo-brand, #f48120)';

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs text-kumo-subtle">
          <span>{formatBytes(health.bufferUsedBytes)} used</span>
          <span className="font-medium text-kumo-default">{usedPct}%</span>
        </div>
        <div className="h-2 rounded-full bg-kumo-fill overflow-hidden">
          <div className="h-full rounded-full transition-all duration-500" style={{ width: `${usedPct}%`, backgroundColor: barColor }} />
        </div>
        <div className="text-xs text-kumo-subtle text-right">of {formatBytes(health.bufferSizeBytes)} total</div>
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-3 pt-3 border-t border-kumo-line">
        <Tile label="Log entries" value={health.bufferCount.toLocaleString()} />
        <Tile label="WS clients" value={String(health.wsClients)} sub={health.wsClients === 1 ? '1 viewer' : `${health.wsClients} viewers`} />
        <Tile label="Oldest" value={formatDateTime(stats?.oldestTimestamp)} />
        <Tile label="Newest" value={formatDateTime(stats?.newestTimestamp)} />
        {retention && <div className="col-span-2"><Tile label="Retention" value={retention} /></div>}
      </div>
    </div>
  );
}

function RatePopover({ stats }: { stats: Stats }) {
  const counts = useMemo(() => stats.histogram.map(b => b.count), [stats.histogram]);
  const summary = useMemo(() => summarizeThroughput(counts, stats.bucketMinutes), [counts, stats.bucketMinutes]);
  const starts = useMemo(() => computeBucketStarts(counts.length, stats.bucketMinutes), [counts.length, stats.bucketMinutes]);
  const series = useMemo<BucketSeries[]>(() => [{ name: 'Throughput', color: THROUGHPUT_COLOR, data: summary.rates }], [summary.rates]);
  const referenceLine = useMemo(
    () => (summary.avg > 0 ? { value: summary.avg, label: `avg ${summary.avg.toFixed(1)}` } : undefined),
    [summary.avg],
  );
  const formatRate = useCallback((v: number) => `${v.toFixed(1)} logs/min`, []);
  const tooltipExtra = useCallback(
    (i: number) => `${counts[i].toLocaleString()} logs in ${stats.bucketMinutes}min`,
    [counts, stats.bucketMinutes],
  );

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3">
        <Tile label="Avg" value={summary.avg.toFixed(1)} sub="logs/min" />
        <Tile label="Peak" value={summary.peak.toFixed(1)} sub="logs/min" />
        <Tile label="Last" value={summary.lastComplete === null ? '—' : summary.lastComplete.toFixed(1)} sub="logs/min" />
      </div>
      <BucketChart
        starts={starts}
        bucketMinutes={stats.bucketMinutes}
        series={series}
        stacked={false}
        integerAxis={false}
        height={100}
        referenceLine={referenceLine}
        formatValue={formatRate}
        tooltipExtra={tooltipExtra}
      />
      <div className="text-xs text-kumo-subtle">
        {stats.bucketMinutes}min buckets · avg counts only buckets with traffic · last is the latest complete bucket
      </div>
    </div>
  );
}

function LatencyPopover({ title, stats, note }: { title: string; stats: LatencyStats; note?: string }) {
  const recent = stats.recent;
  return (
    <div className="space-y-3">
      <PopoverTitle>{title}</PopoverTitle>
      {recent && recent.count > 0 ? (
        <div className="space-y-2">
          <div className="text-xs text-kumo-subtle">
            Last {formatWindow(recent.windowSeconds)} · {recent.count.toLocaleString()} {recent.count === 1 ? 'request' : 'requests'}
          </div>
          <div className="grid grid-cols-4 gap-3">
            <Tile label="Avg" value={formatMs(recent.avgMs)} />
            <Tile label="p50" value={formatMs(recent.p50Ms)} />
            <Tile label="p95" value={formatMs(recent.p95Ms)} />
            <Tile label="Max" value={formatMs(recent.maxMs)} />
          </div>
        </div>
      ) : (
        <div className="text-xs text-kumo-subtle">No requests in the last {formatWindow(recent?.windowSeconds ?? 300)}.</div>
      )}
      <div className="space-y-2 pt-3 border-t border-kumo-line">
        <div className="text-xs text-kumo-subtle">Since server start · {stats.count.toLocaleString()} requests</div>
        <div className="grid grid-cols-3 gap-3">
          <Tile label="Avg" value={`${stats.avgMs}ms`} />
          <Tile label="Min" value={`${stats.minMs}ms`} />
          <Tile label="Max" value={`${stats.maxMs}ms`} />
        </div>
      </div>
      {note && <div className="text-xs text-kumo-subtle">{note}</div>}
    </div>
  );
}

function latencyValue(stats: LatencyStats | undefined): { value: string; sub: string } {
  if (!stats) return { value: '—', sub: 'p95' };
  if (stats.recent && stats.recent.count > 0) return { value: formatMs(stats.recent.p95Ms), sub: 'p95' };
  if (stats.count > 0) return { value: `${stats.avgMs}ms`, sub: 'avg' };
  return { value: '—', sub: 'p95' };
}

function ErrorsPopover({
  severityCounts,
  timeRange,
  onShowErrors,
}: {
  severityCounts: Record<number, number>;
  timeRange: TimeRange;
  onShowErrors: () => void;
}) {
  return (
    <div className="space-y-3">
      <PopoverTitle>Errors · last {timeRange}</PopoverTitle>
      <div className="space-y-1.5">
        {ERROR_LEVELS.map(level => {
          const info = SEVERITY_LEVELS[level];
          return (
            <div key={level} className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: info.color }} />
                <span className="capitalize text-kumo-subtle">{info.name}</span>
              </span>
              <span className="font-medium tabular-nums text-kumo-default">{(severityCounts[level] ?? 0).toLocaleString()}</span>
            </div>
          );
        })}
      </div>
      <Button variant="outline" size="sm" className="w-full" onClick={onShowErrors}>
        Show these logs
      </Button>
    </div>
  );
}

export function StatsStrip({ health, stats, severityCounts, timeRange, onShowErrors }: StatsStripProps) {
  const summary = useMemo(() => {
    const used = health?.bufferUsedBytes ?? 0;
    const total = health?.bufferSizeBytes ?? 0;
    const rate = stats ? summarizeThroughput(stats.histogram.map(b => b.count), stats.bucketMinutes).lastComplete : null;
    const errors = ERROR_LEVELS.reduce((n, level) => n + (severityCounts[level] ?? 0), 0);
    const retentionFull = formatRetention(stats?.oldestTimestamp ?? null, stats?.newestTimestamp ?? null);

    return {
      ingest: latencyValue(health?.latency.ingest),
      query: latencyValue(health?.latency.query),
      entries: health ? health.bufferCount.toLocaleString() : '—',
      bufferPct: total > 0 ? `${((used / total) * 100).toFixed(1)}%` : '—',
      bufferSub: total > 0 ? `${formatBytes(used)} / ${formatBytes(total)}` : undefined,
      retentionFull,
      retention: retentionFull?.replace(' stored', '') ?? '—',
      rate: rate === null ? '—' : rate.toFixed(1),
      errors,
    };
  }, [health, stats, severityCounts]);

  return (
    <div className="border-b border-kumo-line bg-kumo-base px-4 py-2 flex items-center gap-4 md:gap-6 overflow-x-auto">
      <Stat label="Entries" value={summary.entries} />
      <Divider />
      <Stat
        label="Buffer"
        value={summary.bufferPct}
        sub={summary.bufferSub}
        popover={health ? <BufferPopover health={health} stats={stats} retention={summary.retentionFull} /> : undefined}
      />
      <Divider />
      <Stat label="Retention" value={summary.retention} />
      <Divider />
      <Stat
        label="Rate"
        value={summary.rate}
        sub="logs/min"
        popover={stats && stats.histogram.length > 0 ? <RatePopover stats={stats} /> : undefined}
        popoverClassName="w-80"
      />
      <Divider />
      <Stat
        label="Ingest"
        value={summary.ingest.value}
        sub={summary.ingest.sub}
        popover={health ? <LatencyPopover title="Ingest latency" stats={health.latency.ingest} /> : undefined}
        popoverClassName="w-80"
      />
      <Divider />
      <Stat
        label="Query"
        value={summary.query.value}
        sub={summary.query.sub}
        popover={health ? (
          <LatencyPopover title="Query latency" stats={health.latency.query} note="Includes the dashboard's own requests." />
        ) : undefined}
        popoverClassName="w-80"
      />
      <Divider />
      <Stat
        label="Errors"
        value={summary.errors.toLocaleString()}
        sub={`last ${timeRange}`}
        valueClassName={summary.errors > 0 ? 'text-kumo-danger' : 'text-kumo-strong'}
        popover={<ErrorsPopover severityCounts={severityCounts} timeRange={timeRange} onShowErrors={onShowErrors} />}
      />
    </div>
  );
}
