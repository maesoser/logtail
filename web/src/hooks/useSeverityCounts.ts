import { useMemo } from 'react';
import type { LogFilter, TimeRange } from '../types';
import { useTopStats } from './useTopStats';

// Per-severity log counts for the current filters *ignoring* the severity
// filter itself, so severity chips keep showing every level while one is selected.
export function useSeverityCounts(filter: LogFilter, timeRange: TimeRange) {
  const withoutSeverity = useMemo(() => ({ ...filter, severity: undefined }), [filter]);
  const { data, refetch, triggerRefetch } = useTopStats(withoutSeverity, timeRange, 1);

  const counts = useMemo(() => {
    const result: Record<number, number> = {};
    for (const item of data?.severities ?? []) result[item.level] = item.count;
    return result;
  }, [data]);

  return { counts, refetch, triggerRefetch };
}
