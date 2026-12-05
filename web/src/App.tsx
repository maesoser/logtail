import { useState, useCallback, useMemo, useRef } from 'react';
import { Button } from '@cloudflare/kumo';
import { 
  LightningIcon, 
  ArrowClockwiseIcon,
  SunIcon,
  MoonIcon,
  ChartBarIcon,
  ChartLineUpIcon,
} from '@phosphor-icons/react';
import { useLogs, useWebSocket } from './hooks/useLogs';
import { useStats, useUniqueValues } from './hooks/useStats';
import { useTopStats } from './hooks/useTopStats';
import { useSeverityCounts } from './hooks/useSeverityCounts';
import { useHostnameCounts } from './hooks/useHostnameCounts';
import { usePersistedState } from './hooks/usePersistedState';
import { useHealth } from './hooks/useHealth';
import { useHostnameStats } from './hooks/useHostnameStats';
import { useDarkMode } from './hooks/useDarkMode';
import { usePersistedColumns } from './hooks/usePersistedColumns';
import { useIsMobile } from './hooks/useMediaQuery';
import { useUrlState } from './hooks/useUrlState';
import { useTimeRangeUrlState } from './hooks/useTimeRangeUrlState';
import { ActivityHistogram, CHART_UNITS, CHART_VIEWS, type ChartUnits, type ChartView } from './components/ActivityHistogram';
import { FilterPanel } from './components/FilterPanel';
import { LogTable } from './components/LogTable';
import { LogDetailDrawer } from './components/LogDetailDrawer';
import { StatsSidebar } from './components/StatsSidebar';
import { StatsStrip } from './components/StatsStrip';
import { Settings } from './components/Settings';
import { InsightsPanel } from './components/InsightsPanel';
import type { LogFilter, LogEntry } from './types';

function App() {
  // Dark mode
  const { isDark, toggle: toggleDarkMode } = useDarkMode();
  
  // Responsive
  const isMobile = useIsMobile();
  
  // Filter state (synced with URL)
  const [filter, setFilter] = useUrlState();
  
  // Time range state (synced with URL)
  const [timeRange, setTimeRange] = useTimeRangeUrlState();
  
  // Column configuration (persisted to localStorage)
  const { columns, setColumns, resetColumns } = usePersistedColumns();
  
  // Histogram presentation (persisted)
  const [chartView, setChartView] = usePersistedState<ChartView>(
    'logtail-chart-view', 'severity', (v): v is ChartView => (CHART_VIEWS as string[]).includes(v));
  const [chartUnits, setChartUnits] = usePersistedState<ChartUnits>(
    'logtail-chart-units', 'count', (v): v is ChartUnits => (CHART_UNITS as string[]).includes(v));
  
  // Real-time streaming state
  const [realtimeEntries, setRealtimeEntries] = useState<LogEntry[]>([]);

  // Live tail pause: while paused, new entries are queued instead of merged into the table
  const [livePaused, setLivePaused] = useState(false);
  const livePausedRef = useRef(false);
  const [pendingEntries, setPendingEntries] = useState<LogEntry[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  
  // Drawer state
  const [selectedEntry, setSelectedEntry] = useState<LogEntry | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  
  // Stats sidebar state
  const [statsSidebarOpen, setStatsSidebarOpen] = useState(false);

  // Insights panel state
  const [insightsPanelOpen, setInsightsPanelOpen] = useState(false);
  
  // Fetch data
  const { data: logsData, loading: logsLoading, refetch: refetchLogs } = useLogs(filter);
  const { stats, refetch: refetchStats } = useStats(10000, filter, timeRange);
  const { data: topStats, loading: topStatsLoading, refetch: refetchTopStats, triggerRefetch: triggerTopStatsRefetch } = useTopStats(filter, timeRange);
  const { counts: severityCounts, refetch: refetchSeverityCounts, triggerRefetch: triggerSeverityCountsRefetch } = useSeverityCounts(filter, timeRange);
  const { items: hostnameCounts, refetch: refetchHostnameCounts, triggerRefetch: triggerHostnameCountsRefetch } = useHostnameCounts(filter, timeRange, chartView === 'hostname');

  // Per-hostname trend for the stats sidebar, taken from the grouped histogram
  const hostnameTrends = useMemo(() => {
    const trends: Record<string, number[]> = {};
    for (const hostname of stats?.hostnames ?? []) {
      trends[hostname] = stats!.histogram.map(b => b.byHostname?.[hostname] ?? 0);
    }
    return trends;
  }, [stats]);
  
  // Health data (for insights panel)
  const { data: health, loading: healthLoading } = useHealth(10000);

  // Top-10 hostname list derived from topStats (already fetched, no extra call)
  const top10Hostnames = useMemo(
    () => (topStats?.hostnames ?? []).slice(0, 10).map(h => h.value),
    [topStats]
  );

  // Per-hostname histogram stats (for insights panel)
  const { statsByHostname, loading: hostnameStatsLoading } = useHostnameStats(top10Hostnames, timeRange);

  // Fetch unique values for filter dropdowns
  const { values: uniqueClients } = useUniqueValues('client');
  const { values: uniqueHostnames } = useUniqueValues('hostname');
  const { values: uniqueTags } = useUniqueValues('tag');
  
  // Handle new log entries from WebSocket
  const handleNewLogEntry = useCallback((entry: LogEntry) => {
    if (livePausedRef.current) {
      setPendingEntries(prev => [entry, ...prev].slice(0, 100));
      setPendingCount(count => count + 1);
      return;
    }
    setRealtimeEntries(prev => {
      const newEntries = [entry, ...prev].slice(0, 100); // Keep last 100 real-time entries
      return newEntries;
    });
  }, []);
  
  // Handle top stats updates from WebSocket: re-fetch with the active filters
  // rather than applying the server-pushed unfiltered payload directly.
  const handleTopStatsUpdate = useCallback(() => {
    triggerTopStatsRefetch();
    triggerSeverityCountsRefetch();
    triggerHostnameCountsRefetch();
  }, [triggerTopStatsRefetch, triggerSeverityCountsRefetch, triggerHostnameCountsRefetch]);
  
  // WebSocket connection
  const { connected } = useWebSocket({ 
    onLogEntry: handleNewLogEntry,
    onTopStats: handleTopStatsUpdate
  });
  
  // Combine real-time entries with fetched entries when on first page with no filters
  const liveMerging = useMemo(() => {
    const hasFilters = !!(filter.client || filter.hostname || filter.tag || filter.content || filter.severity?.length || filter.from || filter.to);
    return filter.page === 1 && !hasFilters;
  }, [filter]);

  const displayEntries = useMemo(() => {
    if (liveMerging && realtimeEntries.length > 0) {
      // Merge real-time entries with fetched entries, avoiding duplicates
      const fetchedIds = new Set(logsData?.entries.map(e => e.id) || []);
      const uniqueRealtime = realtimeEntries.filter(e => !fetchedIds.has(e.id));
      return [...uniqueRealtime, ...(logsData?.entries || [])];
    }
    
    return logsData?.entries || [];
  }, [liveMerging, realtimeEntries, logsData]);
  
  // Pause or resume the live tail; resuming flushes everything queued meanwhile
  const handleToggleLivePaused = useCallback(() => {
    if (livePausedRef.current) {
      livePausedRef.current = false;
      setLivePaused(false);
      setRealtimeEntries(prev => [...pendingEntries, ...prev].slice(0, 100));
      setPendingEntries([]);
      setPendingCount(0);
    } else {
      livePausedRef.current = true;
      setLivePaused(true);
    }
  }, [pendingEntries]);

  // Handle filter change
  const handleFilterChange = useCallback((newFilter: LogFilter) => {
    setFilter(newFilter);
    setRealtimeEntries([]); // Clear real-time entries when filter changes
    setPendingEntries([]);
    setPendingCount(0);
  }, [setFilter]);
  
  // Handle page change (use replace to avoid polluting history)
  const handlePageChange = useCallback((page: number) => {
    setFilter({ ...filter, page }, true);
  }, [filter, setFilter]);
  
  // Handle limit change
  const handleLimitChange = useCallback((limit: number) => {
    setFilter({ ...filter, limit, page: 1 });
  }, [filter, setFilter]);
  
  // Refresh all data
  const handleRefresh = useCallback(() => {
    refetchLogs();
    refetchStats();
    refetchTopStats();
    refetchSeverityCounts();
    refetchHostnameCounts();
  }, [refetchLogs, refetchStats, refetchTopStats, refetchSeverityCounts, refetchHostnameCounts]);
  
  // Toggle a single severity level from the histogram's severity chips
  const handleSeverityToggle = useCallback((level: number) => {
    const current = filter.severity ?? [];
    const next = current.includes(level)
      ? current.filter(l => l !== level)
      : [...current, level].sort((a, b) => a - b);
    handleFilterChange({ ...filter, severity: next.length > 0 ? next : undefined, page: 1 });
  }, [filter, handleFilterChange]);
  
  // Toggle a single hostname from the histogram's hostname chips
  const handleHostnameToggle = useCallback((hostname: string) => {
    const current = filter.hostname ?? [];
    const next = current.includes(hostname)
      ? current.filter(h => h !== hostname)
      : [...current, hostname];
    handleFilterChange({ ...filter, hostname: next.length > 0 ? next : undefined, page: 1 });
  }, [filter, handleFilterChange]);
  
  // Jump to the error-level (0-3) logs from the summary strip
  const handleShowErrors = useCallback(() => {
    handleFilterChange({ ...filter, severity: [0, 1, 2, 3], page: 1 });
  }, [filter, handleFilterChange]);
  
  // Handle histogram bucket click to filter by time range
  const handleHistogramBucketClick = useCallback((from: string, to: string) => {
    handleFilterChange({ ...filter, from, to, page: 1 });
  }, [filter, handleFilterChange]);
  
  // Handle entry selection for drawer
  const handleEntrySelect = useCallback((entry: LogEntry) => {
    setSelectedEntry(entry);
    setDrawerOpen(true);
  }, []);
  
  // Handle drawer navigation
  const handleDrawerNavigate = useCallback((direction: 'prev' | 'next') => {
    if (!selectedEntry) return;
    
    const currentIndex = displayEntries.findIndex(e => e.id === selectedEntry.id);
    if (currentIndex === -1) return;
    
    const newIndex = direction === 'prev' ? currentIndex - 1 : currentIndex + 1;
    if (newIndex >= 0 && newIndex < displayEntries.length) {
      setSelectedEntry(displayEntries[newIndex]);
    }
  }, [selectedEntry, displayEntries]);
  
  // Handle quick filter from drawer
  const handleQuickFilter = useCallback((newFilter: Partial<LogFilter>) => {
    setFilter({ ...filter, ...newFilter, page: 1 });
    setRealtimeEntries([]);
  }, [filter, setFilter]);
  
  // Calculate navigation state for drawer
  const selectedEntryIndex = selectedEntry 
    ? displayEntries.findIndex(e => e.id === selectedEntry.id) 
    : -1;
  const canNavigatePrev = selectedEntryIndex > 0;
  const canNavigateNext = selectedEntryIndex >= 0 && selectedEntryIndex < displayEntries.length - 1;

  return (
    <div className="min-h-screen bg-kumo-base text-kumo-default flex flex-col">
      {/* Header */}
      <header className="bg-kumo-base border-b border-kumo-line sticky top-0 z-10">
        <div className="mx-auto px-4 md:px-6 py-3 md:py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 md:gap-3">
              <LightningIcon size={isMobile ? 24 : 28} weight="fill" className="text-kumo-brand" />
              <h1 className="text-lg md:text-xl font-medium text-kumo-default">
                Logtail
              </h1>
            </div>
            
            <div className="flex items-center gap-2 md:gap-4">
              {/* Refresh button */}
              {isMobile ? (
                <Button variant="outline" onClick={handleRefresh} shape="square" aria-label="Refresh">
                  <ArrowClockwiseIcon size={16} />
                </Button>
              ) : (
                <Button variant="outline" onClick={handleRefresh} className="flex items-center gap-2">
                  <ArrowClockwiseIcon size={16} />
                  Refresh
                </Button>
              )}
              
              {/* Insights panel toggle */}
              <Button
                variant={insightsPanelOpen ? 'primary' : 'outline'}
                onClick={() => setInsightsPanelOpen(!insightsPanelOpen)}
                shape="square"
                aria-label={insightsPanelOpen ? 'Close insights' : 'Open insights'}
              >
                <ChartLineUpIcon size={16} />
              </Button>

              {/* Stats sidebar toggle */}
              <Button
                variant={statsSidebarOpen ? 'primary' : 'outline'}
                onClick={() => setStatsSidebarOpen(!statsSidebarOpen)}
                shape="square"
                aria-label={statsSidebarOpen ? 'Close stats sidebar' : 'Open stats sidebar'}
              >
                <ChartBarIcon size={16} />
              </Button>
              
              {/* Settings - hide on mobile */}
              {!isMobile && (
                <Settings
                  columns={columns}
                  onColumnsChange={setColumns}
                  onResetColumns={resetColumns}
                />
              )}
              
              {/* Dark mode toggle */}
              <Button
                variant="outline"
                shape="square"
                onClick={toggleDarkMode}
                aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                {isDark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
              </Button>
            </div>
          </div>
        </div>
      </header>

      <StatsStrip
        health={health}
        stats={stats}
        severityCounts={severityCounts}
        timeRange={timeRange}
        onShowErrors={handleShowErrors}
      />

      <div className="flex flex-1 overflow-hidden">
        <main className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {/* Activity Histogram */}
          {stats && stats.histogram.length > 0 && (
              <ActivityHistogram 
                data={stats.histogram}
                bucketMinutes={stats.bucketMinutes}
                timeRange={timeRange}
                onTimeRangeChange={setTimeRange}
                onBucketClick={handleHistogramBucketClick}
                hostnames={stats.hostnames}
                view={chartView}
                onViewChange={setChartView}
                units={chartUnits}
                onUnitsChange={setChartUnits}
                severityCounts={severityCounts}
                selectedSeverities={filter.severity}
                onSeverityToggle={handleSeverityToggle}
                hostnameCounts={hostnameCounts}
                selectedHostnames={filter.hostname}
                onHostnameToggle={handleHostnameToggle}
              />
          )}

          {/* Filter Panel */}
          <FilterPanel
            filter={filter}
            onFilterChange={handleFilterChange}
            uniqueClients={uniqueClients}
            uniqueHostnames={uniqueHostnames}
            uniqueTags={uniqueTags}
            connected={connected}
            realtimeCount={realtimeEntries.length}
            livePaused={livePaused}
            pendingCount={liveMerging ? pendingCount : 0}
            onToggleLivePaused={handleToggleLivePaused}
            isMobile={isMobile}
          />

          {/* Log Table */}
          <LogTable
            entries={displayEntries}
            columns={columns}
            loading={logsLoading}
            page={filter.page || 1}
            totalCount={logsData?.totalCount || 0}
            limit={filter.limit || 50}
            onPageChange={handlePageChange}
            onLimitChange={handleLimitChange}
            onEntrySelect={handleEntrySelect}
            onColumnsChange={setColumns}
            searchTerm={filter.content}
            isMobile={isMobile}
          />
        </main>
        
        {/* Stats Sidebar — desktop: inline panel; mobile: bottom sheet overlay */}
        {isMobile ? (
          <StatsSidebar
            topStats={topStats}
            loading={topStatsLoading}
            open={statsSidebarOpen}
            onClose={() => setStatsSidebarOpen(false)}
            onFilterBy={handleQuickFilter}
            hostnameTrends={hostnameTrends}
            trendBucketMinutes={stats?.bucketMinutes}
          />
        ) : (
          <div className={`overflow-hidden transition-all duration-200 ${statsSidebarOpen ? 'w-72' : 'w-0'}`}>
            <StatsSidebar
              topStats={topStats}
              loading={topStatsLoading}
              open={statsSidebarOpen}
              onClose={() => setStatsSidebarOpen(false)}
              onFilterBy={handleQuickFilter}
              hostnameTrends={hostnameTrends}
              trendBucketMinutes={stats?.bucketMinutes}
            />
          </div>
        )}
      </div>
      
      {/* Log Detail Drawer */}
      <LogDetailDrawer
        entry={selectedEntry}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        onNavigate={handleDrawerNavigate}
        onFilterBy={handleQuickFilter}
        canNavigatePrev={canNavigatePrev}
        canNavigateNext={canNavigateNext}
        searchTerm={filter.content}
      />

      {/* Insights Panel */}
      {insightsPanelOpen && (
        <InsightsPanel
          health={health}
          healthLoading={healthLoading}
          globalStats={stats}
          topStats={topStats}
          statsByHostname={statsByHostname}
          hostnameStatsLoading={hostnameStatsLoading}
          timeRange={timeRange}
          onTimeRangeChange={setTimeRange}
          onClose={() => setInsightsPanelOpen(false)}
          onFilterBy={handleQuickFilter}
        />
      )}
    </div>
  );
}

export default App;
