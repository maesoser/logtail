import { useCallback, useMemo } from 'react';
import { LayerCard, Button, Tabs, Loader } from '@cloudflare/kumo';
import {
  XIcon,
  DatabaseIcon,
  ArrowsClockwiseIcon,
  MagnifyingGlassIcon,
  WifiHighIcon,
  ClockIcon,
  ChartBarIcon,
  RobotIcon,
  WarningIcon,
  CopyIcon,
} from '@phosphor-icons/react';
import type { HealthData, LatencyStats, TopStats, Stats, HistogramBucket, LogFilter, TimeRange } from '../types';
import { VALID_TIME_RANGES, TIME_RANGE_CONFIGS } from '../types';
import { BucketChart, type BucketSeries } from './BucketChart';
import { computeBucketStarts } from '@/lib/chartUtils';

// ─── helpers ────────────────────────────────────────────────────────────────

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

function formatRetention(oldest: string | null, newest: string | null): string | null {
  if (!oldest || !newest) return null;
  const diffMs = new Date(newest).getTime() - new Date(oldest).getTime();
  if (diffMs <= 0) return null;
  const diffMins = diffMs / 60000;
  if (diffMins < 60) return `${Math.round(diffMins)} min stored`;
  const diffHours = diffMins / 60;
  if (diffHours < 24) return `${Math.round(diffHours)} hr stored`;
  const diffDays = diffHours / 24;
  return `${diffDays.toFixed(1)} days stored`;
}

// ─── sub-components ─────────────────────────────────────────────────────────

interface StatTileProps {
  label: string;
  value: string | number;
  sub?: string;
}

function StatTile({ label, value, sub }: StatTileProps) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-kumo-subtle uppercase tracking-wide">{label}</span>
      <span className="text-xl font-semibold text-kumo-default tabular-nums">{value}</span>
      {sub && <span className="text-xs text-kumo-subtle">{sub}</span>}
    </div>
  );
}

interface LatencyCardProps {
  title: string;
  icon: React.ReactNode;
  stats: LatencyStats;
}

function LatencyCard({ title, icon, stats }: LatencyCardProps) {
  return (
    <LayerCard>
      <LayerCard.Secondary className="flex items-center gap-2">
        <span className="text-kumo-subtle">{icon}</span>
        <span className="text-sm font-medium text-kumo-default">{title}</span>
      </LayerCard.Secondary>
      <LayerCard.Primary className="p-4">
        <div className="grid grid-cols-2 gap-x-8 gap-y-4">
          <StatTile label="avg" value={`${stats.avgMs}ms`} />
          <StatTile label="requests" value={stats.count.toLocaleString()} />
          <StatTile label="min" value={`${stats.minMs}ms`} />
          <StatTile label="max" value={`${stats.maxMs}ms`} />
        </div>
      </LayerCard.Primary>
    </LayerCard>
  );
}

interface BufferCardProps {
  health: HealthData;
  retentionLabel: string | null;
}

function BufferCard({ health, retentionLabel }: BufferCardProps) {
  const usedPct = health.bufferSizeBytes > 0
    ? Math.round((health.bufferUsedBytes / health.bufferSizeBytes) * 100)
    : 0;

  // Color the fill bar based on usage level
  const barColor =
    usedPct >= 90 ? 'var(--color-severity-error)' :
    usedPct >= 70 ? 'var(--color-severity-warning)' :
    'var(--color-kumo-brand, #f48120)';

  return (
    <LayerCard>
      <LayerCard.Secondary className="flex items-center gap-2">
        <span className="text-kumo-subtle"><DatabaseIcon size={14} /></span>
        <span className="text-sm font-medium text-kumo-default">Buffer</span>
      </LayerCard.Secondary>
      <LayerCard.Primary className="p-4 space-y-4">
        {/* Usage bar */}
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs text-kumo-subtle">
            <span>{formatBytes(health.bufferUsedBytes)} used</span>
            <span className="font-medium text-kumo-default">{usedPct}%</span>
          </div>
          <div className="h-2 rounded-full bg-kumo-fill overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{ width: `${usedPct}%`, backgroundColor: barColor }}
            />
          </div>
          <div className="text-xs text-kumo-subtle text-right">
            of {formatBytes(health.bufferSizeBytes)} total
          </div>
        </div>

        {/* Stats grid */}
        <div className="grid grid-cols-2 gap-x-8 gap-y-4 pt-2 border-t border-kumo-line">
          <StatTile
            label="log entries"
            value={health.bufferCount.toLocaleString()}
          />
          <StatTile
            label="ws clients"
            value={health.wsClients}
            sub={health.wsClients === 1 ? '1 viewer' : `${health.wsClients} viewers`}
          />
          {retentionLabel && (
            <div className="col-span-2">
              <StatTile label="retention" value={retentionLabel} />
            </div>
          )}
        </div>
      </LayerCard.Primary>
    </LayerCard>
  );
}

// ─── time range tabs ─────────────────────────────────────────────────────────

const TIME_RANGE_TABS = VALID_TIME_RANGES.map(range => ({
  value: range,
  label: TIME_RANGE_CONFIGS[range].label,
}));

// ─── hostname color palette ───────────────────────────────────────────────────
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

function hostnameColor(index: number): string {
  return HOSTNAME_COLORS[index % HOSTNAME_COLORS.length];
}

// ─── hostname histogram ───────────────────────────────────────────────────────

interface HostnameHistogramProps {
  hostnames: string[];
  statsByHostname: Record<string, Stats>;
  timeRange: TimeRange;
  onFilterBy: (filter: Partial<LogFilter>) => void;
  onClose: () => void;
  height?: number;
}

function HostnameHistogram({
  hostnames,
  statsByHostname,
  timeRange,
  onFilterBy,
  onClose,
  height = 140,
}: HostnameHistogramProps) {
  // All hostname Stats share the same bucket timestamps (same range param),
  // so we use the first available histogram as the time axis.
  const referenceStats = useMemo(
    () => hostnames.map(h => statsByHostname[h]).find(s => s && s.histogram.length > 0),
    [hostnames, statsByHostname]
  );

  const bucketCount = referenceStats?.histogram.length ?? 0;
  const bucketMinutes = referenceStats?.bucketMinutes ?? 0;

  const starts = useMemo(
    () => (bucketCount > 0 ? computeBucketStarts(bucketCount, bucketMinutes) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [referenceStats, bucketCount, bucketMinutes]
  );

  const series = useMemo<BucketSeries[]>(
    () => hostnames.map((hostname, idx) => ({
      name: hostname,
      color: hostnameColor(idx),
      data: Array.from({ length: bucketCount }, (_, i) => statsByHostname[hostname]?.histogram[i]?.count ?? 0),
    })),
    [hostnames, statsByHostname, bucketCount]
  );

  if (!referenceStats) {
    return (
      <div className="flex items-center justify-center text-xs text-kumo-subtle" style={{ height }}>
        No activity in this period
      </div>
    );
  }

  return (
    <div>
      <BucketChart
        starts={starts}
        bucketMinutes={bucketMinutes}
        series={series}
        height={height}
      />

      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 mt-2">
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
          {hostnames.map((hostname, idx) => (
            <button
              key={hostname}
              onClick={() => { onFilterBy({ hostname: [hostname] }); onClose(); }}
              className="flex items-center gap-1.5 hover:opacity-70 transition-opacity"
              title={`Filter logs by ${hostname}`}
            >
              <div className="w-3 h-3 rounded-sm flex-shrink-0" style={{ backgroundColor: hostnameColor(idx) }} />
              <span className="text-kumo-subtle">{hostname}</span>
            </button>
          ))}
        </div>
        <div className="text-xs text-kumo-subtle whitespace-nowrap">
          <span>{TIME_RANGE_CONFIGS[timeRange].label}</span>
          <span className="mx-2">→</span>
          <span>Now</span>
        </div>
      </div>
    </div>
  );
}

// ─── throughput chart ────────────────────────────────────────────────────────

const THROUGHPUT_COLOR = '#6366f1'; // indigo — distinct from severity palette

interface ThroughputChartProps {
  histogram: HistogramBucket[];
  bucketMinutes: number;
  height?: number;
}

const formatRate = (v: number) => `${v.toFixed(1)} logs/min`;

function ThroughputChart({ histogram, bucketMinutes, height = 140 }: ThroughputChartProps) {
  const { rates, avgRate, peakRate, lastRate } = useMemo(() => {
    const r = histogram.map(b => b.count / bucketMinutes); // logs/min per bucket
    const nonZero = r.filter(v => v > 0);
    return {
      rates: r,
      avgRate: nonZero.length > 0 ? nonZero.reduce((sum, v) => sum + v, 0) / nonZero.length : 0,
      peakRate: Math.max(...r, 0),
      lastRate: r[r.length - 1],
    };
  }, [histogram, bucketMinutes]);

  const starts = useMemo(
    () => computeBucketStarts(histogram.length, bucketMinutes),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [histogram, bucketMinutes]
  );

  const series = useMemo<BucketSeries[]>(
    () => [{ name: 'Throughput', color: THROUGHPUT_COLOR, data: rates }],
    [rates]
  );

  const referenceLine = useMemo(
    () => (avgRate > 0 ? { value: avgRate, label: `avg ${avgRate.toFixed(1)}` } : undefined),
    [avgRate]
  );

  const tooltipExtra = useCallback(
    (i: number) => `${histogram[i].count.toLocaleString()} logs in ${bucketMinutes}min`,
    [histogram, bucketMinutes]
  );

  return (
    <div>
      {/* Summary stat tiles */}
      <div className="grid grid-cols-3 gap-4 mb-4 pb-4 border-b border-kumo-line">
        <StatTile
          label="avg rate"
          value={`${avgRate.toFixed(1)}`}
          sub="logs / min"
        />
        <StatTile
          label="peak rate"
          value={`${peakRate.toFixed(1)}`}
          sub="logs / min"
        />
        <StatTile
          label="last bucket"
          value={lastRate === undefined ? '—' : lastRate.toFixed(1)}
          sub={`logs / min (${bucketMinutes}min bucket)`}
        />
      </div>

      <BucketChart
        starts={starts}
        bucketMinutes={bucketMinutes}
        series={series}
        stacked={false}
        integerAxis={false}
        height={height}
        referenceLine={referenceLine}
        formatValue={formatRate}
        tooltipExtra={tooltipExtra}
      />

      {/* Legend */}
      <div className="flex items-center justify-between mt-2">
        <div className="flex items-center gap-1.5 text-xs">
          <div className="w-3 h-3 rounded-sm" style={{ backgroundColor: THROUGHPUT_COLOR }} />
          <span className="text-kumo-subtle">logs / min</span>
        </div>
        <div className="text-xs text-kumo-subtle">
          <span>{bucketMinutes}min buckets</span>
          <span className="mx-2">·</span>
          <span>peak {peakRate.toFixed(1)} logs/min</span>
        </div>
      </div>
    </div>
  );
}

// ─── main panel ──────────────────────────────────────────────────────────────

interface InsightsPanelProps {
  health: HealthData | null;
  healthLoading: boolean;
  globalStats: Stats | null;
  topStats: TopStats | null;
  statsByHostname: Record<string, Stats>;
  hostnameStatsLoading: boolean;
  timeRange: TimeRange;
  onTimeRangeChange: (range: TimeRange) => void;
  onClose: () => void;
  onFilterBy: (filter: Partial<LogFilter>) => void;
}

export function InsightsPanel({
  health,
  healthLoading,
  globalStats,
  topStats,
  statsByHostname,
  hostnameStatsLoading,
  timeRange,
  onTimeRangeChange,
  onClose,
  onFilterBy,
}: InsightsPanelProps) {
  const hostnames = topStats?.hostnames.slice(0, 10).map(h => h.value) ?? [];
  const retentionLabel = useMemo(
    () => formatRetention(globalStats?.oldestTimestamp ?? null, globalStats?.newestTimestamp ?? null),
    [globalStats?.oldestTimestamp, globalStats?.newestTimestamp]
  );

  return (
    <div className="fixed inset-0 z-20 bg-kumo-base overflow-y-auto">
      {/* Header */}
      <header className="sticky top-0 z-10 bg-kumo-base border-b border-kumo-line px-4 md:px-6 py-3 md:py-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 md:gap-3">
          <ChartBarIcon size={20} className="text-kumo-brand" />
          <h2 className="text-lg md:text-xl font-medium text-kumo-default">Insights</h2>
        </div>
        <Tabs
          variant="segmented"
          tabs={TIME_RANGE_TABS}
          value={timeRange}
          onValueChange={(v) => onTimeRangeChange(v as TimeRange)}
        />
        <Button
          variant="outline"
          shape="square"
          onClick={onClose}
          aria-label="Close insights"
        >
          <XIcon size={16} />
        </Button>
      </header>

      <div className="mx-auto max-w-7xl px-4 md:px-6 py-6 space-y-8">

        {/* ── System Health ─────────────────────────────────── */}
        <section className="space-y-4">
          <h3 className="text-xs font-semibold uppercase tracking-widest text-kumo-subtle">
            System Health
          </h3>

          {healthLoading && !health ? (
            <div className="flex items-center gap-2 text-sm text-kumo-subtle">
              <Loader size="sm" />
              <span>Loading health data…</span>
            </div>
          ) : health ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <BufferCard health={health} retentionLabel={retentionLabel} />
              <LatencyCard
                title="Ingest Latency"
                icon={<ArrowsClockwiseIcon size={14} />}
                stats={health.latency.ingest}
              />
              <LatencyCard
                title="Query Latency"
                icon={<MagnifyingGlassIcon size={14} />}
                stats={health.latency.query}
              />
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-kumo-subtle">
              <WifiHighIcon size={16} />
              <span>Health data unavailable</span>
            </div>
          )}
        </section>

        {/* ── Ingestion Throughput ──────────────────────────── */}
        {globalStats && globalStats.histogram.length > 0 && (
          <section className="space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-kumo-subtle">
              Ingestion Throughput
            </h3>
            <LayerCard>
              <LayerCard.Primary className="p-4">
                <ThroughputChart
                  histogram={globalStats.histogram}
                  bucketMinutes={globalStats.bucketMinutes}
                  height={140}
                />
              </LayerCard.Primary>
            </LayerCard>
          </section>
        )}

        {/* ── Activity by Hostname ──────────────────────────── */}
        <section className="space-y-4">
          <h3 className="text-xs font-semibold uppercase tracking-widest text-kumo-subtle">
            Activity by Hostname
            {hostnames.length > 0 && (
              <span className="ml-2 normal-case font-normal text-kumo-inactive">
                (top {hostnames.length})
              </span>
            )}
          </h3>

          {hostnames.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-kumo-subtle gap-2">
              <ClockIcon size={32} />
              <span className="text-sm">No hostnames found yet</span>
            </div>
          ) : hostnameStatsLoading && Object.keys(statsByHostname).length === 0 ? (
            <div className="flex items-center gap-2 text-sm text-kumo-subtle">
              <Loader size="sm" />
              <span>Loading hostname activity…</span>
            </div>
          ) : (
            <LayerCard>
              <LayerCard.Primary className="p-4">
                <HostnameHistogram
                  hostnames={hostnames}
                  statsByHostname={statsByHostname}
                  timeRange={timeRange}
                  onFilterBy={onFilterBy}
                  onClose={onClose}
                  height={140}
                />
              </LayerCard.Primary>
            </LayerCard>
          )}
        </section>

        {/* ── MCP Server ───────────────────────────────────── */}
        <section className="space-y-4">
          <h3 className="text-xs font-semibold uppercase tracking-widest text-kumo-subtle">
            Integrations
          </h3>
          <LayerCard>
            <LayerCard.Primary className="p-4">
              <div className="flex items-start gap-3">
                <span className="text-kumo-brand mt-0.5 flex-shrink-0">
                  <RobotIcon size={20} />
                </span>
                <div className="flex-1 min-w-0 space-y-3">
                  <div>
                    <p className="text-sm font-medium text-kumo-default">MCP Server available</p>
                    <p className="text-xs text-kumo-subtle mt-0.5">
                      Connect any MCP-compatible AI client to query logs and stats programmatically.
                      Uses Streamable HTTP transport (protocol 2025-03-26).
                    </p>
                  </div>

                  {/* Endpoint */}
                  <div className="flex items-center gap-2">
                    <code className="flex-1 text-xs bg-kumo-fill rounded px-3 py-1.5 font-mono text-kumo-default truncate">
                      {typeof window !== 'undefined' ? window.location.origin : ''}/mcp
                    </code>
                    <button
                      onClick={() => navigator.clipboard?.writeText(`${window.location.origin}/mcp`)}
                      className="flex-shrink-0 text-kumo-subtle hover:text-kumo-default transition-colors"
                      aria-label="Copy MCP endpoint URL"
                      title="Copy to clipboard"
                    >
                      <CopyIcon size={14} />
                    </button>
                  </div>

                  {/* Tools */}
                  <div className="space-y-1">
                    <p className="text-xs text-kumo-subtle font-medium uppercase tracking-wide">Available tools</p>
                    <div className="flex flex-wrap gap-2">
                      {['query_logs', 'get_stats'].map(tool => (
                        <span
                          key={tool}
                          className="text-xs font-mono bg-kumo-fill rounded px-2 py-0.5 text-kumo-default"
                        >
                          {tool}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Auth warning */}
                  <div className="flex items-start gap-1.5 text-xs text-kumo-subtle border-t border-kumo-line pt-3">
                    <WarningIcon size={13} className="flex-shrink-0 mt-0.5 text-kumo-subtle" />
                    <span>
                      No authentication is required on this endpoint. Restrict network access
                      if running in a shared or public environment.
                    </span>
                  </div>
                </div>
              </div>
            </LayerCard.Primary>
          </LayerCard>
        </section>

      </div>
    </div>
  );
}
