import { Fragment, useCallback, useState, useRef, useEffect } from 'react';
import { Table, Pagination, Empty, Loader } from '@cloudflare/kumo';
import { ListDashesIcon, DotsSixVerticalIcon } from '@phosphor-icons/react';
import type { LogEntry, LogFilter, ColumnConfig } from '../types';
import { getSeverityInfo, getFacilityName, formatTimestamp } from '../types';
import { HighlightedText } from './HighlightedText';
import { AdjustedTimestampMark } from './AdjustedTimestampMark';
import { LogEntryDetails } from './LogEntryDetails';
import { hasModifier, isEditableTarget } from '@/lib/keyboard';

interface LogTableProps {
  entries: LogEntry[];
  columns: ColumnConfig[];
  loading?: boolean;
  page: number;
  totalCount: number;
  limit: number;
  onPageChange: (page: number) => void;
  onLimitChange: (limit: number) => void;
  /** Applies a filter from an expanded row's actions. */
  onFilterBy: (filter: Partial<LogFilter>) => void;
  /** Reports whether any row is expanded (the app pauses the live tail while reading). */
  onExpandedChange?: (hasExpanded: boolean) => void;
  searchTerm?: string;
  onColumnsChange?: (columns: ColumnConfig[]) => void;
  isMobile?: boolean;
}

const kbd = 'px-1 py-0.5 bg-kumo-fill rounded-md';

// Tracks an element's width (e.g. to pin full-width content inside a horizontally scrolling
// table). Returns a callback ref, because the table may mount after the first render.
function useElementWidth(): [(el: HTMLElement | null) => void, number] {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width];
}

// Columns to show on mobile (essential only)
const MOBILE_COLUMNS: Array<keyof LogEntry> = ['severity', 'timestamp', 'content'];

export function LogTable({
  entries,
  columns,
  loading,
  page,
  totalCount,
  limit,
  onPageChange,
  onLimitChange,
  onFilterBy,
  onExpandedChange,
  searchTerm,
  onColumnsChange,
  isMobile = false,
}: LogTableProps) {
  // On mobile, only show essential columns
  const visibleColumns = isMobile 
    ? columns.filter(c => MOBILE_COLUMNS.includes(c.key))
    : columns.filter(c => c.visible);

  // Expanded rows show the entry's details inline. Several can be open at once;
  // the most recently opened one is "active" and is the target of j/k/c.
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [activeId, setActiveId] = useState<number | null>(null);
  const [scrollContainerRef, containerWidth] = useElementWidth();

  const toggleExpanded = useCallback((id: number) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setActiveId(prev => (expandedIds.has(id) ? (prev === id ? null : prev) : id));
  }, [expandedIds]);

  const handleRowClick = useCallback((id: number) => {
    // Dragging to select text inside a row must not toggle it
    if (window.getSelection()?.toString()) return;
    toggleExpanded(id);
  }, [toggleExpanded]);

  // Collapse rows that are no longer in the list (page, filter or refresh changes)
  useEffect(() => {
    const present = new Set(entries.map(e => e.id));
    setExpandedIds(prev => {
      const next = new Set([...prev].filter(id => present.has(id)));
      return next.size === prev.size ? prev : next;
    });
    setActiveId(prev => (prev !== null && !present.has(prev) ? null : prev));
  }, [entries]);

  // Tell the app when anything is expanded, without re-firing on unrelated changes
  const hasExpanded = expandedIds.size > 0;
  const onExpandedChangeRef = useRef(onExpandedChange);
  useEffect(() => { onExpandedChangeRef.current = onExpandedChange; }, [onExpandedChange]);
  useEffect(() => { onExpandedChangeRef.current?.(hasExpanded); }, [hasExpanded]);

  // Keep the active row's details in view when it changes
  useEffect(() => {
    if (activeId === null) return;
    document.getElementById(`log-details-${activeId}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  // j/k move the active expansion through the list, Esc collapses everything
  useEffect(() => {
    if (!hasExpanded) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target) || hasModifier(e)) return;

      if (e.key === 'Escape') {
        setExpandedIds(new Set());
        setActiveId(null);
        return;
      }
      if (e.key !== 'j' && e.key !== 'k') return;
      if (activeId === null) return;

      const index = entries.findIndex(entry => entry.id === activeId);
      const target = entries[index + (e.key === 'j' ? 1 : -1)];
      if (index === -1 || !target) return;

      e.preventDefault();
      setExpandedIds(prev => {
        const next = new Set(prev);
        next.delete(activeId);
        next.add(target.id);
        return next;
      });
      setActiveId(target.id);
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [hasExpanded, activeId, entries]);

  // Column resize state
  const [resizing, setResizing] = useState<{
    columnKey: string;
    startX: number;
    startWidth: number;
  } | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);

  // Column drag state
  const [dragging, setDragging] = useState<{
    columnKey: string;
    overColumnKey: string | null;
  } | null>(null);

  // Handle column resize
  const handleResizeStart = useCallback((
    e: React.MouseEvent,
    columnKey: string,
    currentWidth: number
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setResizing({
      columnKey,
      startX: e.clientX,
      startWidth: currentWidth,
    });
  }, []);

  useEffect(() => {
    if (!resizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      const delta = e.clientX - resizing.startX;
      const newWidth = Math.max(60, Math.min(500, resizing.startWidth + delta));
      
      // Update column width
      const newColumns = columns.map(col => 
        col.key === resizing.columnKey 
          ? { ...col, width: `${newWidth}px` }
          : col
      );
      onColumnsChange?.(newColumns);
    };

    const handleMouseUp = () => {
      setResizing(null);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [resizing, columns, onColumnsChange]);

  // Handle column drag and drop
  const handleDragStart = useCallback((e: React.DragEvent, columnKey: string) => {
    // Don't allow dragging the content column
    if (columnKey === 'content') {
      e.preventDefault();
      return;
    }
    
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', columnKey);
    setDragging({ columnKey, overColumnKey: null });
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, columnKey: string) => {
    e.preventDefault();
    if (dragging && dragging.columnKey !== columnKey && columnKey !== 'content') {
      setDragging(prev => prev ? { ...prev, overColumnKey: columnKey } : null);
    }
  }, [dragging]);

  const handleDragEnd = useCallback(() => {
    setDragging(null);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent, targetColumnKey: string) => {
    e.preventDefault();
    
    if (!dragging || targetColumnKey === 'content') {
      setDragging(null);
      return;
    }

    const sourceKey = dragging.columnKey;
    if (sourceKey === targetColumnKey) {
      setDragging(null);
      return;
    }

    // Reorder columns
    const sourceIndex = columns.findIndex(c => c.key === sourceKey);
    const targetIndex = columns.findIndex(c => c.key === targetColumnKey);
    
    if (sourceIndex === -1 || targetIndex === -1) {
      setDragging(null);
      return;
    }

    const newColumns = [...columns];
    const [removed] = newColumns.splice(sourceIndex, 1);
    newColumns.splice(targetIndex, 0, removed);
    
    onColumnsChange?.(newColumns);
    setDragging(null);
  }, [dragging, columns, onColumnsChange]);

  // Get column width as number
  const getColumnWidth = (col: ColumnConfig): number => {
    if (!col.width) return 100;
    const width = parseInt(col.width, 10);
    return isNaN(width) ? 100 : width;
  };

  // Get severity-specific badge styles
  const getSeverityBadgeStyle = (severity: number): React.CSSProperties => {
    const info = getSeverityInfo(severity);
    return {
      backgroundColor: info.bgColor,
      color: info.color,
      borderColor: info.bgColor,
    };
  };

  const renderCellContent = (entry: LogEntry, column: ColumnConfig) => {
    const value = entry[column.key];

    switch (column.key) {
      case 'timestamp':
        return (
          <span className="inline-flex items-center gap-1 text-xs whitespace-nowrap text-kumo-strong">
            {formatTimestamp(value as string)}
            {entry.originalTimestamp && <AdjustedTimestampMark original={entry.originalTimestamp} />}
          </span>
        );

      case 'severity': {
        const severity = getSeverityInfo(value as number);
        const badgeStyle = getSeverityBadgeStyle(value as number);
        return (
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-flex items-center px-1.5 py-0.5 rounded-md text-xs uppercase font-medium"
              style={badgeStyle}
            >
              {severity.name}
            </span>
            {entry.reclassified && (
              <span
                title="Severity reclassified from original value"
                className="text-kumo-inactive text-xs leading-none select-none"
              >
                ~
              </span>
            )}
          </span>
        );
      }

      case 'facility':
        return (
          <span className="text-xs text-kumo-strong" title={String(value)}>
            {getFacilityName(value as number)}
          </span>
        );

      case 'priority':
        return (
          <span className="text-xs text-kumo-subtle">
            {value}
          </span>
        );

      case 'content':
        return (
          <span className="font-mono text-xs truncate block text-kumo-default">
            {searchTerm ? (
              <HighlightedText text={String(value)} highlight={searchTerm} />
            ) : (
              value
            )}
          </span>
        );

      default:
        return (
          <span className="text-xs truncate text-kumo-strong" title={String(value)}>
            {value || '-'}
          </span>
        );
    }
  };

  if (loading && entries.length === 0) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader size="lg" />
      </div>
    );
  }

  if (!loading && entries.length === 0) {
    return (
      <Empty
        icon={<ListDashesIcon size={48} className="text-kumo-subtle" />}
        title="No logs found"
        description="Try adjusting your filters or wait for new log entries."
      />
    );
  }

  return (
    <div className="space-y-3">
      <div 
        ref={tableRef}
        className={`bg-kumo-elevated border border-kumo-line rounded-xl overflow-hidden ${resizing ? 'select-none' : ''}`}
      >
        <div ref={scrollContainerRef} className="overflow-x-auto">
          <Table layout="fixed">
            <colgroup>
              {visibleColumns.map(col => (
                <col
                  key={col.key}
                  style={{ width: col.width || 'auto' }}
                />
              ))}
            </colgroup>
            <Table.Header>
              <Table.Row>
                {visibleColumns.map(col => {
                  const isDragging = dragging?.columnKey === col.key;
                  const isDragOver = dragging?.overColumnKey === col.key;
                  const isContentCol = col.key === 'content';
                  
                  return (
                    <Table.Head
                      key={col.key}
                      className={`
                        text-xs font-medium text-kumo-subtle uppercase tracking-wider 
                        py-1 px-1.5 bg-kumo-tint relative group
                        ${!isContentCol ? 'cursor-grab' : ''}
                        ${isDragging ? 'opacity-50' : ''}
                        ${isDragOver ? 'bg-kumo-info-tint' : ''}
                      `}
                      draggable={!isContentCol}
                      onDragStart={(e) => handleDragStart(e, col.key)}
                      onDragOver={(e) => handleDragOver(e, col.key)}
                      onDragEnd={handleDragEnd}
                      onDrop={(e) => handleDrop(e, col.key)}
                    >
                      <div className="flex items-center gap-1">
                        {!isContentCol && (
                          <DotsSixVerticalIcon
                            size={12} 
                            className="text-kumo-subtle opacity-0 group-hover:opacity-100 transition-opacity cursor-grab" 
                          />
                        )}
                        <span className="flex-1">{col.label}</span>
                      </div>
                      
                      {/* Resize handle */}
                      {!isContentCol && (
                        <div
                          className="absolute top-0 right-0 w-1 h-full cursor-col-resize hover:bg-kumo-brand transition-colors"
                          onMouseDown={(e) => handleResizeStart(e, col.key, getColumnWidth(col))}
                        />
                      )}
                    </Table.Head>
                  );
                })}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {entries.map(entry => {
                const expanded = expandedIds.has(entry.id);
                return (
                  <Fragment key={entry.id}>
                    <Table.Row
                      className={`hover:bg-kumo-tint transition-colors cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-kumo-brand ${expanded ? 'bg-kumo-tint' : ''}`}
                      tabIndex={0}
                      aria-expanded={expanded}
                      aria-controls={expanded ? `log-details-${entry.id}` : undefined}
                      onClick={() => handleRowClick(entry.id)}
                      onKeyDown={(e) => {
                        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                          e.preventDefault();
                          toggleExpanded(entry.id);
                        }
                      }}
                    >
                      {visibleColumns.map(col => (
                        <Table.Cell
                          key={`${entry.id}-${col.key}`}
                          className={`!py-1 px-1.5 ${col.key === 'content' ? 'max-w-0' : ''}`}
                        >
                          {renderCellContent(entry, col)}
                        </Table.Cell>
                      ))}
                    </Table.Row>
                    {expanded && (
                      <Table.Row id={`log-details-${entry.id}`} className="bg-kumo-base hover:bg-kumo-base">
                        <Table.Cell colSpan={visibleColumns.length} className="!p-0 border-b border-kumo-line">
                          {/* Pinned to the visible width so the panel doesn't scroll sideways with wide tables */}
                          <div className="sticky left-0" style={{ width: containerWidth || undefined }}>
                            <LogEntryDetails
                              entry={entry}
                              searchTerm={searchTerm}
                              onFilterBy={onFilterBy}
                              active={entry.id === activeId}
                              footerHint={
                                <>
                                  Keyboard: <kbd className={kbd}>j</kbd>/<kbd className={kbd}>k</kbd> next/previous, <kbd className={kbd}>c</kbd> copy, <kbd className={kbd}>Esc</kbd> collapse all
                                </>
                              }
                            />
                          </div>
                        </Table.Cell>
                      </Table.Row>
                    )}
                  </Fragment>
                );
              })}
            </Table.Body>
          </Table>
        </div>
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-between">
        <Pagination
          page={page}
          setPage={onPageChange}
          perPage={limit}
          totalCount={totalCount}
        >
          <Pagination.Info />
          <div className="flex items-center gap-2">
            <Pagination.PageSize
              value={limit}
              onChange={(size) => {
                onLimitChange(size);
                onPageChange(1);
              }}
              options={[25, 50, 100, 250]}
            />
            <Pagination.Controls />
          </div>
        </Pagination>
      </div>
    </div>
  );
}

// Compact row component for real-time streaming view
export function LogRow({ entry, columns }: { entry: LogEntry; columns: ColumnConfig[] }) {
  const visibleColumns = columns.filter(c => c.visible);
  const severity = getSeverityInfo(entry.severity);

  // Get severity-specific badge styles
  const badgeStyle: React.CSSProperties = {
    backgroundColor: severity.bgColor,
    color: severity.color,
    borderColor: severity.bgColor,
  };

  return (
    <div className="flex items-center gap-2 py-1 px-2 border-b border-kumo-line hover:bg-kumo-tint animate-fade-in">
      <span className="inline-flex items-center gap-1 shrink-0">
        <span
          className="inline-flex items-center px-1.5 py-0.5 rounded-full text-xs uppercase font-medium"
          style={badgeStyle}
        >
          {severity.name}
        </span>
        {entry.reclassified && (
          <span
            title="Severity reclassified from original value"
            className="text-kumo-inactive text-xs leading-none select-none"
          >
            ~
          </span>
        )}
      </span>
      <span className="inline-flex items-center gap-1 text-xs text-kumo-subtle shrink-0 w-36">
        {formatTimestamp(entry.timestamp)}
        {entry.originalTimestamp && <AdjustedTimestampMark original={entry.originalTimestamp} />}
      </span>
      {visibleColumns.some(c => c.key === 'hostname') && (
        <span className="text-xs text-kumo-strong shrink-0 w-32 truncate">
          {entry.hostname || '-'}
        </span>
      )}
      {visibleColumns.some(c => c.key === 'tag') && (
        <span className="text-xs text-kumo-subtle shrink-0 w-24 truncate">
          {entry.tag || '-'}
        </span>
      )}
      <span className="font-mono text-xs flex-1 truncate text-kumo-default">
        {entry.content}
      </span>
    </div>
  );
}
