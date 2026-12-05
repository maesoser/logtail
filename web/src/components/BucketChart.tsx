import { useEffect, useMemo, useRef } from 'react';
import { Chart, ChartPalette, type KumoChartOption } from '@cloudflare/kumo';
import type { ECharts } from 'echarts/core';
import { echarts } from '@/lib/echarts';
import { useIsDarkMode } from '@/hooks/useIsDarkMode';
import { MINUTE_MS, escapeHtml, formatClock, formatCompactCount } from '@/lib/chartUtils';

export interface BucketSeries {
  name: string;
  /** Resolved color (hex/rgb); canvas charts cannot use CSS variables. */
  color: string;
  /** One value per bucket, aligned with `starts`. */
  data: number[];
}

interface BucketChartProps {
  /** Start timestamp (ms) of every bucket, oldest first. */
  starts: number[];
  bucketMinutes: number;
  series: BucketSeries[];
  /** Stack series on top of each other (default true). */
  stacked?: boolean;
  height?: number;
  /** Force whole-number y-axis ticks (default true); disable for fractional values such as rates. */
  integerAxis?: boolean;
  /** Receives the clicked bucket's ISO range; makes whole columns clickable. */
  onBucketClick?: (from: string, to: string) => void;
  /** Dashed horizontal line, e.g. an average. */
  referenceLine?: { value: number; label: string };
  formatValue?: (value: number) => string;
  /** Extra tooltip line for a bucket. Must return trusted/escaped HTML. */
  tooltipExtra?: (index: number) => string;
}

const REPLACE_OPTIONS = { notMerge: true, lazyUpdate: true };

const defaultFormatValue = (v: number) => v.toLocaleString();

export function BucketChart({
  starts,
  bucketMinutes,
  series,
  stacked = true,
  height = 140,
  integerAxis = true,
  onBucketClick,
  referenceLine,
  formatValue = defaultFormatValue,
  tooltipExtra,
}: BucketChartProps) {
  const isDark = useIsDarkMode();
  const chartRef = useRef<ECharts | null>(null);
  const bucketMs = bucketMinutes * MINUTE_MS;

  const options = useMemo<KumoChartOption>(() => {
    if (starts.length === 0) return { series: [] };

    const textColor = ChartPalette.text('primary', isDark);
    const borderColor = isDark ? '#3a3a3a' : '#e5e5e5';
    const withDate = starts.length * bucketMs > 26 * 3_600_000;

    const formatAxisLabel = (ts: number) => {
      const d = new Date(ts);
      if (withDate && d.getHours() === 0 && d.getMinutes() < bucketMinutes) {
        return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
      }
      return formatClock(ts);
    };

    // For multi-day windows, label only midnight (date) and noon so labels
    // stay readable and every day is marked; shorter windows let ECharts decide.
    const labelStepMinutes = starts.length * bucketMs > 10 * 24 * 3_600_000 ? 24 * 60 : 12 * 60;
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
          const visible = params.filter(p => p.value > 0);
          const rows = (stacked ? [...visible].reverse() : visible)
            .map(p => `<div style="display:flex;justify-content:space-between;gap:16px"><span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:6px"></span>${escapeHtml(p.seriesName)}</span><b>${formatValue(p.value)}</b></div>`);
          const total = params.reduce((n, p) => n + p.value, 0);
          const totalRow = stacked && rows.length > 1
            ? `<div style="display:flex;justify-content:space-between;margin-top:4px;padding-top:4px;border-top:1px solid ${borderColor}"><span>Total</span><b>${formatValue(total)}</b></div>`
            : '';
          const extra = tooltipExtra ? `<div style="margin-top:4px;opacity:.7">${tooltipExtra(idx)}</div>` : '';
          return `<div style="min-width:140px"><div style="margin-bottom:4px;opacity:.7">${startLbl} – ${endLbl}</div>${rows.join('') || '<div style="opacity:.7">No entries</div>'}${totalRow}${extra}</div>`;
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
        ...(integerAxis ? { minInterval: 1 } : {}),
        axisLabel: { color: textColor, formatter: formatCompactCount },
        splitLine: { lineStyle: { type: 'dashed', width: 1, color: isDark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.12)' } },
      },
      series: series.map((s, i) => ({
        type: 'bar' as const,
        name: s.name,
        ...(stacked ? { stack: 'total' } : {}),
        color: s.color,
        data: s.data,
        barCategoryGap: '12%',
        emphasis: { focus: 'series' as const },
        ...(i === 0 && referenceLine
          ? {
              markLine: {
                silent: true,
                symbol: 'none',
                lineStyle: { type: 'dashed' as const, width: 1, color: textColor },
                label: { formatter: referenceLine.label, color: textColor, position: 'insideStartTop' as const },
                data: [{ yAxis: referenceLine.value }],
              },
            }
          : {}),
      })),
    };
  }, [starts, bucketMs, bucketMinutes, series, stacked, integerAxis, referenceLine, formatValue, tooltipExtra, isDark]);

  // Make the whole column clickable (not just the painted bar), so small
  // buckets are easy to hit.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !onBucketClick || starts.length === 0) return;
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
  }, [onBucketClick, starts, bucketMs, isDark]);

  // Replace rather than merge options: series come and go (e.g. switching between
  // severity and hostname), and merging would leave the old series on screen.
  return (
    <Chart
      ref={chartRef}
      echarts={echarts}
      isDarkMode={isDark}
      options={options}
      optionUpdateBehavior={REPLACE_OPTIONS}
      height={height}
    />
  );
}
