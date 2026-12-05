import { useMemo } from 'react';
import { LayerCard, Tabs } from '@cloudflare/kumo';
import type { HistogramBucket, SeverityCounts, TimeRange } from '../types';
import { SEVERITY_LEVELS, TIME_RANGE_CONFIGS, VALID_TIME_RANGES } from '../types';
import { BucketChart, type BucketSeries } from './BucketChart';
import { computeBucketStarts, resolveCssColor } from '@/lib/chartUtils';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { useIsDarkMode } from '@/hooks/useIsDarkMode';

interface ActivityHistogramProps {
  data: HistogramBucket[];
  bucketMinutes: number;
  timeRange: TimeRange;
  onTimeRangeChange: (range: TimeRange) => void;
  onBucketClick?: (from: string, to: string) => void;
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

function formatBucketSize(minutes: number): string {
  return minutes >= 60 ? `${minutes / 60}hr` : `${minutes}min`;
}

function formatTimeRangeLabel(range: TimeRange): string {
  return `${range} ago`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function ActivityHistogram({
  data,
  bucketMinutes,
  timeRange,
  onTimeRangeChange,
  onBucketClick,
  height = 140,
  hideControls = false,
}: ActivityHistogramProps) {
  const isMobile = useIsMobile();
  const isDark = useIsDarkMode();
  // Rebuilt from "now" at the moment the data arrived.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const starts = useMemo(() => computeBucketStarts(data.length, bucketMinutes), [data, bucketMinutes]);

  const { maxCount, presentSeverities } = useMemo(() => {
    const present = new Set<keyof SeverityCounts>();
    let max = 1;
    for (const b of data) {
      if (b.count > max) max = b.count;
      for (const s of SEVERITY_ORDER) if ((b.bySeverity?.[s] ?? 0) > 0) present.add(s);
    }
    return { maxCount: max, presentSeverities: SEVERITY_ORDER.filter(s => present.has(s)) };
  }, [data]);

  const series = useMemo<BucketSeries[]>(
    () => SEVERITY_ORDER.map(severity => ({
      name: capitalize(severity),
      color: resolveCssColor(SEVERITY_LEVELS[SEVERITY_NAME_TO_LEVEL[severity]].color, '#6B7280'),
      data: data.map(b => b.bySeverity?.[severity] ?? 0),
    })),
    // Colors are read from CSS variables, which change with the theme.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, isDark],
  );

  return (
    <LayerCard>
      {!hideControls && (
        <LayerCard.Secondary className="flex items-center justify-between">
          <Tabs
            variant="segmented"
            tabs={TIME_RANGE_TABS}
            value={timeRange}
            onValueChange={(v) => onTimeRangeChange(v as TimeRange)}
          />
          {!isMobile ? (
            <span className="text-xs text-kumo-subtle">
              Peak: {maxCount.toLocaleString()} logs/{formatBucketSize(bucketMinutes)}
            </span>
          ) : null}
        </LayerCard.Secondary>
      )}

      <LayerCard.Primary className="p-3">
        <BucketChart
          starts={starts}
          bucketMinutes={bucketMinutes}
          series={series}
          height={height}
          onBucketClick={onBucketClick}
        />

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 mt-2">
          <div className="flex flex-wrap gap-3 text-xs">
            {presentSeverities.map(severity => (
              <div key={severity} className="flex items-center gap-1">
                <div
                  className="w-3 h-3 rounded-sm"
                  style={{ backgroundColor: SEVERITY_LEVELS[SEVERITY_NAME_TO_LEVEL[severity]].color }}
                />
                <span className="text-kumo-subtle capitalize">{severity}</span>
              </div>
            ))}
          </div>
          <div className="text-xs text-kumo-subtle shrink-0">
            <span>{formatTimeRangeLabel(timeRange)}</span>
            <span className="mx-2">→</span>
            <span>Now</span>
          </div>
        </div>
      </LayerCard.Primary>
    </LayerCard>
  );
}
