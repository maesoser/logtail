import { useMemo } from 'react';
import type { LogFilter, TimeRange, TopValueItem } from '../types';
import { useTopStats } from './useTopStats';

// Busiest hostnames for the current filters *ignoring the hostname filter itself*,
// so hostname chips keep listing every host while one or more are selected.
export function useHostnameCounts(filter: LogFilter, timeRange: TimeRange, enabled: boolean) {
  const withoutHostname = useMemo(() => ({ ...filter, hostname: undefined }), [filter]);
  const { data, refetch, triggerRefetch } = useTopStats(withoutHostname, timeRange, 10, enabled);
  const items: TopValueItem[] = useMemo(() => data?.hostnames ?? [], [data]);
  return { items, refetch, triggerRefetch };
}
