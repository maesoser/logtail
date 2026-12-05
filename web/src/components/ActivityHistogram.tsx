import { useEffect, useMemo, useRef } from 'react';
import { Chart, ChartPalette, LayerCard, Tabs, type KumoChartOption } from '@cloudflare/kumo';
import type { ECharts } from 'echarts/core';
import type { HistogramBucket, SeverityCounts, TimeRange } from '../types';
import { SEVERITY_LEVELS, TIME_RANGE_CONFIGS, VALID_TIME_RANGES } from '../types';
import { echarts } from '@/lib/echarts';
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

const MINUTE_MS = 60_000;

function formatBucketSize(minutes: number): string {
  return minutes >= 60 ? `${minutes / 60}hr` : `${minutes}min`;
}

function formatTimeRangeLabel(range: TimeRange): string {
  return `${range} ago`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

// Mirrors the backend's alignToBucket: round down to a bucket boundary,
// counted in minutes since local midnight.
function alignToBucket(ts: number, bucketMinutes: number): number {
  const d = new Date(ts);
  const minutes = d.getHours() * 60 + d.getMinutes();
  const aligned = Math.floor(minutes / bucketMinutes) * bucketMinutes;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, aligned, 0, 0).getTime();
}

// Canvas charts can't resolve CSS variables, so read the computed color.
function resolveCssColor(cssVar: string, fallback: string): string {
  const match = /^var\((--[^),\s]+)/.exec(cssVar);
  if (!match) return cssVar;
  const value = getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim();
  return value || fallback;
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
  const chartRef = useRef<ECharts | null>(null);

  const bucketMs = bucketMinutes * MINUTE_MS;

  // The backend labels each bucket with the *end* of its interval, counted back
  // from the current aligned bucket boundary (the last bucket also covers the
  // still-open current interval). Rebuild absolute start times from "now" at the
  // moment the data arrived, so labels and click ranges share the browser's timezone.
  const starts = useMemo(() => {
    const lastEnd = alignToBucket(Date.now(), bucketMinutes);
    return data.map((_, i) => lastEnd - (data.length - i) * bucketMs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, bucketMinutes, bucketMs]);

  const { maxCount, presentSeverities } = useMemo(() => {
    const present = new Set<keyof SeverityCounts>();
    let max = 1;
    for (const b of data) {
      if (b.count > max) max = b.count;
      for (const s of SEVERITY_ORDER) if ((b.bySeverity?.[s] ?? 0) > 0) present.add(s);
    }
    return { maxCount: max, presentSeverities: SEVERITY_ORDER.filter(s => present.has(s)) };
  }, [data]);

  const options = useMemo<KumoChartOption>(() => {
    if (data.length === 0 || starts.length !== data.length) return { series: [] };

    const textColor = ChartPalette.text('primary', isDark);
    const borderColor = isDark ? '#3a3a3a' : '#e5e5e5';
    const withDate = data.length * bucketMs > 26 * 3_600_000;

    const formatAxisLabel = (ts: number) => {
      const d = new Date(ts);
      if (withDate && d.getHours() === 0 && d.getMinutes() < bucketMinutes) {
        return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
      }
      return formatClock(ts);
    };

    // For multi-day windows, label only midnight (date) and noon so labels
    // stay readable and every day is marked; shorter windows let ECharts decide.
    const labelStepMinutes = data.length * bucketMs > 10 * 24 * 3_600_000 ? 24 * 60 : 12 * 60;
    const axisLabelInterval = withDate
      ? (index: number) => {
          const d = new Date(starts[index]);
          return (d.getHours() * 60 + d.getMinutes()) % labelStepMinutes === 0;
        }
      : 'auto';

    return {
      aria: { enabled: true },
      backgroundColor: 'transparent',
      grid: { left: 8, right: 8, top: 12, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        confine: true,
        appendToBody: true,
        backgroundColor: isDark ? '#1f1f1f' : '#ffffff',
        borderColor,
        textStyle: { color: isDark ? '#e5e5e5' : '#262626', fontSize: 12 },
        dangerousHtmlFormatter: (raw) => {
          const params = (Array.isArray(raw) ? raw : [raw]) as { dataIndex: number; seriesName: string; value: number; color: string }[];
          if (params.length === 0) return '';
          const idx = params[0].dataIndex;
          const start = starts[idx];
          const isLast = idx === starts.length - 1;
          const startLbl = new Date(start).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
          const endLbl = isLast ? 'now' : formatClock(start + bucketMs);
          const rows = params
            .filter(p => p.value > 0)
            .reverse()
            .map(p => `<div style="display:flex;justify-content:space-between;gap:16px"><span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:6px"></span>${p.seriesName}</span><b>${p.value.toLocaleString()}</b></div>`);
          const total = params.reduce((n, p) => n + p.value, 0);
          return `<div style="min-width:140px"><div style="margin-bottom:4px;opacity:.7">${startLbl} – ${endLbl}</div>${rows.join('') || '<div style="opacity:.7">No entries</div>'}${rows.length > 1 ? `<div style="display:flex;justify-content:space-between;margin-top:4px;padding-top:4px;border-top:1px solid ${borderColor}"><span>Total</span><b>${total.toLocaleString()}</b></div>` : ''}</div>`;
        },
      },
      xAxis: {
        type: 'category',
        data: starts,
        boundaryGap: true,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: textColor,
          hideOverlap: true,
          interval: axisLabelInterval,
          formatter: (v: string) => formatAxisLabel(Number(v)),
        },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        axisLabel: {
          color: textColor,
          formatter: (v: number) => (v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(v)),
        },
        splitLine: { lineStyle: { type: 'dashed', width: 1, color: isDark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.12)' } },
      },
      series: SEVERITY_ORDER.map(severity => {
        const info = SEVERITY_LEVELS[SEVERITY_NAME_TO_LEVEL[severity]];
        return {
          type: 'bar' as const,
          name: capitalize(severity),
          stack: 'total',
          color: resolveCssColor(info.color, '#6B7280'),
          data: data.map(b => b.bySeverity?.[severity] ?? 0),
          barCategoryGap: '12%',
          emphasis: { focus: 'series' as const },
        };
      }),
    };
  }, [data, starts, bucketMs, bucketMinutes, isDark]);

  // Make the whole column clickable (not just the painted bar), so small
  // buckets are easy to hit.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !onBucketClick || data.length === 0) return;
    const zr = chart.getZr();

    const indexAt = (x: number, y: number): number | null => {
      if (!chart.containPixel('grid', [x, y])) return null;
      const idx = chart.convertFromPixel({ xAxisIndex: 0 }, x);
      return typeof idx === 'number' && idx >= 0 && idx < starts.length ? Math.round(idx) : null;
    };

    const handleClick = (e: { offsetX: number; offsetY: number }) => {
      const idx = indexAt(e.offsetX, e.offsetY);
      if (idx === null) return;
      const from = starts[idx];
      // The last bucket also holds entries from the still-open current interval.
      const to = idx === starts.length - 1 ? from + 2 * bucketMs : from + bucketMs;
      onBucketClick(new Date(from).toISOString(), new Date(to).toISOString());
    };
    const handleMove = (e: { offsetX: number; offsetY: number }) => {
      zr.setCursorStyle(indexAt(e.offsetX, e.offsetY) === null ? 'default' : 'pointer');
    };

    zr.on('click', handleClick);
    zr.on('mousemove', handleMove);
    return () => {
      zr.off('click', handleClick);
      zr.off('mousemove', handleMove);
    };
  }, [onBucketClick, starts, bucketMs, data.length, isDark]);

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
        <Chart
          ref={chartRef}
          echarts={echarts}
          isDarkMode={isDark}
          options={options}
          height={height}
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
