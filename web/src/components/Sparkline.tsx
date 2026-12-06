import { useMemo } from 'react';
import { Chart, type KumoChartOption } from '@cloudflare/kumo';
import { echarts } from '@/lib/echarts';
import { useIsDarkMode } from '@/hooks/useIsDarkMode';
import { computeBucketStarts, formatClock, resolveCssColor } from '@/lib/chartUtils';

interface SparklineProps {
  /** One count per bucket, oldest first. */
  counts: number[];
  bucketMinutes: number;
  height?: number;
}

export function Sparkline({ counts, bucketMinutes, height = 20 }: SparklineProps) {
  const isDark = useIsDarkMode();

  const options = useMemo<KumoChartOption>(() => {
    // Brand color, matching the sidebar's bars and the rest of the theme
    const color = resolveCssColor('var(--color-kumo-brand)', isDark ? '#B8956A' : '#9C7A50');
    const starts = computeBucketStarts(counts.length, bucketMinutes);
    return {
      animation: false,
      grid: { top: 2, bottom: 2, left: 0, right: 0 },
      xAxis: { type: 'category', show: false, data: starts, boundaryGap: false },
      yAxis: { type: 'value', show: false, min: 0 },
      tooltip: {
        trigger: 'axis',
        confine: true,
        appendToBody: true,
        axisPointer: { type: 'line', lineStyle: { color, opacity: 0.4, width: 1 } },
        backgroundColor: isDark ? '#1f1f1f' : '#ffffff',
        borderColor: isDark ? '#3a3a3a' : '#e5e5e5',
        textStyle: { color: isDark ? '#e5e5e5' : '#262626', fontSize: 12 },
        dangerousHtmlFormatter: (raw) => {
          const p = (Array.isArray(raw) ? raw : [raw])[0] as { dataIndex: number; value: number } | undefined;
          if (!p) return '';
          const start = new Date(starts[p.dataIndex]);
          const when = `${start.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${formatClock(starts[p.dataIndex])}`;
          return `<div><b>${p.value.toLocaleString()}</b> logs</div><div style="opacity:.65">${when}</div>`;
        },
      },
      series: [{
        type: 'line',
        data: counts,
        smooth: true,
        showSymbol: false,
        lineStyle: { color, width: 1.5 },
        itemStyle: { color },
        areaStyle: { color, opacity: 0.12 },
      }],
    };
  }, [counts, bucketMinutes, isDark]);

  return <Chart echarts={echarts} isDarkMode={isDark} options={options} height={height} />;
}
