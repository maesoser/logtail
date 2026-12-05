import { useMemo } from 'react';
import { LayerCard, Tabs } from '@cloudflare/kumo';
import type { HistogramBucket, SeverityCounts, TimeRange, TopValueItem } from '../types';
import { SEVERITY_LEVELS, TIME_RANGE_CONFIGS, VALID_TIME_RANGES } from '../types';
import { BucketChart, type BucketSeries } from './BucketChart';
import { LegendChips, type LegendItem } from './LegendChips';
import { computeBucketStarts, resolveCssColor } from '@/lib/chartUtils';
import { OTHER_HOSTNAMES_COLOR, hostnameColorMap } from '@/lib/hostColors';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { useIsDarkMode } from '@/hooks/useIsDarkMode';

export type ChartView = 'severity' | 'hostname';
export type ChartUnits = 'count' | 'rate';

export const CHART_VIEWS: ChartView[] = ['severity', 'hostname'];
export const CHART_UNITS: ChartUnits[] = ['count', 'rate'];

interface ActivityHistogramProps {
  data: HistogramBucket[];
  /** Busiest hostnames in `data`, most active first (needed for the hostname view). */
  hostnames?: string[];
  bucketMinutes: number;
  timeRange: TimeRange;
  onTimeRangeChange: (range: TimeRange) => void;
  onBucketClick?: (from: string, to: string) => void;
  view: ChartView;
  onViewChange: (view: ChartView) => void;
  units: ChartUnits;
  onUnitsChange: (units: ChartUnits) => void;
  /** Log counts per severity level, ignoring the severity filter. Enables interactive chips. */
  severityCounts?: Record<number, number>;
  selectedSeverities?: number[];
  onSeverityToggle?: (level: number) => void;
  /** Busiest hostnames ignoring the hostname filter. Enables interactive hostname chips. */
  hostnameCounts?: TopValueItem[];
  selectedHostnames?: string[];
  onHostnameToggle?: (hostname: string) => void;
  height?: number;
  /** Hide the time-range tabs and peak label (e.g. when the parent provides its own shared selector) */
  hideControls?: boolean;
}

// Severity levels ordered from bottom to top of the stacked bar:
// critical severities at the bottom, debug at the top.
const SEVERITY_ORDER: (keyof SeverityCounts)[] = [
  'emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug',
];

const SEVERITY_NAME_TO_LEVEL: Record<keyof SeverityCounts, number> = {
  emergency: 0,
  alert: 1,
  critical: 2,
  error: 3,
  warning: 4,
  notice: 5,
  info: 6,
  debug: 7,
};

const TIME_RANGE_TABS = VALID_TIME_RANGES.map(range => ({
  value: range,
  label: TIME_RANGE_CONFIGS[range].label,
}));

const VIEW_TABS = [
  { value: 'severity', label: 'Severity' },
  { value: 'hostname', label: 'Hostname' },
];

const UNITS_TABS = [
  { value: 'count', label: 'Count' },
  { value: 'rate', label: 'Per min' },
];

const OTHER_KEY = '\u0000other';

function formatBucketSize(minutes: number): string {
  return minutes >= 60 ? `${minutes / 60}hr` : `${minutes}min`;
}

function formatRate(v: number): string {
  return `${v.toFixed(1)} logs/min`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function hostLabel(hostname: string): string {
  return hostname === '' ? '(unknown)' : hostname;
}

export function ActivityHistogram({
  data,
  hostnames = [],
  bucketMinutes,
  timeRange,
  onTimeRangeChange,
  onBucketClick,
  view,
  onViewChange,
  units,
  onUnitsChange,
  severityCounts,
  selectedSeverities,
  onSeverityToggle,
  hostnameCounts,
  selectedHostnames,
  onHostnameToggle,
  height = 140,
  hideControls = false,
}: ActivityHistogramProps) {
  const isMobile = useIsMobile();
  const isDark = useIsDarkMode();
  const isRate = units === 'rate';
  // Rebuilt from "now" at the moment the data arrived.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const starts = useMemo(() => computeBucketStarts(data.length, bucketMinutes), [data, bucketMinutes]);

  const peakCount = useMemo(() => data.reduce((max, b) => Math.max(max, b.count), 1), [data]);

  // One color per hostname, shared by chart series and chips (also when the chips
  // list hosts that the hostname filter has removed from the chart).
  const hostColors = useMemo(
    () => hostnameColorMap([...hostnames, ...(hostnameCounts?.map(h => h.value) ?? []), ...(selectedHostnames ?? [])]),
    [hostnames, hostnameCounts, selectedHostnames],
  );

  const { series, legendItems } = useMemo(() => {
    const scale = (values: number[]) => (isRate ? values.map(v => v / bucketMinutes) : values);

    if (view === 'severity') {
      const present = new Set<keyof SeverityCounts>();
      for (const b of data) for (const s of SEVERITY_ORDER) if ((b.bySeverity?.[s] ?? 0) > 0) present.add(s);

      const built: BucketSeries[] = SEVERITY_ORDER.map(severity => ({
        name: capitalize(severity),
        color: resolveCssColor(SEVERITY_LEVELS[SEVERITY_NAME_TO_LEVEL[severity]].color, '#6B7280'),
        data: scale(data.map(b => b.bySeverity?.[severity] ?? 0)),
      }));

      // With interactive chips, list every level that has logs (or is selected) under the
      // current filters; otherwise fall back to the levels visible in the chart.
      const interactive = !!onSeverityToggle;
      const items: LegendItem[] = SEVERITY_ORDER
        .filter(s => {
          const level = SEVERITY_NAME_TO_LEVEL[s];
          return interactive
            ? (severityCounts?.[level] ?? 0) > 0 || (selectedSeverities?.includes(level) ?? false)
            : present.has(s);
        })
        .map(severity => {
          const level = SEVERITY_NAME_TO_LEVEL[severity];
          const selected = selectedSeverities?.includes(level) ?? false;
          return {
            key: severity,
            label: capitalize(severity),
            color: SEVERITY_LEVELS[level].color,
            count: interactive ? severityCounts?.[level] ?? 0 : undefined,
            selected,
            onToggle: interactive ? () => onSeverityToggle(level) : undefined,
            title: `${selected ? 'Remove' : 'Filter by'} ${severity}`,
          };
        });
      return { series: built, legendItems: items };
    }

    // Hostname view: one series per busy host plus "Other" for everything else.
    const built: BucketSeries[] = hostnames.map(host => ({
      name: hostLabel(host),
      color: hostColors.get(host) ?? OTHER_HOSTNAMES_COLOR,
      data: scale(data.map(b => b.byHostname?.[host] ?? 0)),
    }));
    const otherCounts = data.map(b => {
      const named = hostnames.reduce((n, host) => n + (b.byHostname?.[host] ?? 0), 0);
      return Math.max(0, b.count - named);
    });
    const otherTotal = otherCounts.reduce((n, v) => n + v, 0);
    if (otherTotal > 0) {
      built.push({ name: 'Other', color: OTHER_HOSTNAMES_COLOR, data: scale(otherCounts) });
    }

    const chipSource: TopValueItem[] = hostnameCounts ?? hostnames.map(host => ({
      value: host,
      count: data.reduce((n, b) => n + (b.byHostname?.[host] ?? 0), 0),
    }));
    const items: LegendItem[] = chipSource.map(({ value, count }) => {
      const selected = selectedHostnames?.includes(value) ?? false;
      return {
        key: value,
        label: hostLabel(value),
        color: hostColors.get(value) ?? OTHER_HOSTNAMES_COLOR,
        count,
        selected,
        onToggle: onHostnameToggle && value !== '' ? () => onHostnameToggle(value) : undefined,
        title: `${selected ? 'Remove' : 'Filter by'} ${value}`,
      };
    });
    for (const value of selectedHostnames ?? []) {
      if (!items.some(item => item.key === value)) {
        items.push({
          key: value,
          label: hostLabel(value),
          color: hostColors.get(value) ?? OTHER_HOSTNAMES_COLOR,
          count: 0,
          selected: true,
          onToggle: onHostnameToggle ? () => onHostnameToggle(value) : undefined,
          title: `Remove ${value}`,
        });
      }
    }
    if (otherTotal > 0) {
      items.push({ key: OTHER_KEY, label: 'Other', color: OTHER_HOSTNAMES_COLOR, count: otherTotal });
    }
    return { series: built, legendItems: items };
    // Severity colors are read from CSS variables, which change with the theme.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, units, data, hostnames, hostColors, bucketMinutes, hostnameCounts, selectedHostnames, severityCounts, selectedSeverities, onSeverityToggle, onHostnameToggle, isDark]);

  const peakLabel = isRate
    ? `${(peakCount / bucketMinutes).toFixed(1)} logs/min`
    : `${peakCount.toLocaleString()} logs/${formatBucketSize(bucketMinutes)}`;

  return (
    <LayerCard>
      {!hideControls && (
        <LayerCard.Secondary className="flex flex-wrap items-center justify-between gap-2">
          <Tabs
            variant="segmented"
            tabs={TIME_RANGE_TABS}
            value={timeRange}
            onValueChange={(v) => onTimeRangeChange(v as TimeRange)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              variant="segmented"
              tabs={VIEW_TABS}
              value={view}
              onValueChange={(v) => onViewChange(v as ChartView)}
            />
            <Tabs
              variant="segmented"
              tabs={UNITS_TABS}
              value={units}
              onValueChange={(v) => onUnitsChange(v as ChartUnits)}
            />
            {!isMobile ? (
              <span className="text-xs text-kumo-subtle">Peak: {peakLabel}</span>
            ) : null}
          </div>
        </LayerCard.Secondary>
      )}

      <LayerCard.Primary className="p-3">
        <BucketChart
          starts={starts}
          bucketMinutes={bucketMinutes}
          series={series}
          height={height}
          integerAxis={!isRate}
          formatValue={isRate ? formatRate : undefined}
          onBucketClick={onBucketClick}
        />

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 mt-2">
          <LegendChips items={legendItems} />
          <div className="text-xs text-kumo-subtle shrink-0">
            <span>{timeRange} ago</span>
            <span className="mx-2">→</span>
            <span>Now</span>
          </div>
        </div>
      </LayerCard.Primary>
    </LayerCard>
  );
}
