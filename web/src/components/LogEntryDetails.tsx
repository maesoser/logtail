import { Button } from '@cloudflare/kumo';
import { CheckCircleIcon, ClockIcon, CopyIcon, FunnelIcon } from '@phosphor-icons/react';
import type { LogEntry, LogFilter } from '../types';
import { SEVERITY_LEVELS, formatRelativeTime, formatTimestamp, getSeverityInfo } from '../types';
import { aroundThisTimeFilter, formatLogLine, originalSeverity, syslogSelector } from '@/lib/entryDetails';
import { AdjustedTimestampMark } from './AdjustedTimestampMark';
import { LogContentViewer, useCopyToClipboard } from './LogContentViewer';

interface LogEntryDetailsProps {
  entry: LogEntry;
  searchTerm?: string;
  onFilterBy: (filter: Partial<LogFilter>) => void;
  /** Called after a filter action, e.g. to close the container that shows the details. */
  onAfterFilter?: () => void;
  /** Enables the "c" copy shortcut (only one details view should be active at a time). */
  active?: boolean;
  footerHint?: React.ReactNode;
}

function DetailField({ label, value, onFilter }: { label: string; value: string; onFilter?: () => void }) {
  return (
    <div className="group min-w-0">
      <div className="text-xs text-kumo-subtle">{label}</div>
      <div className="flex items-center gap-1 min-w-0">
        <span className="text-sm font-medium text-kumo-default truncate" title={value || undefined}>
          {value || '-'}
        </span>
        {onFilter && value && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onFilter}
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:opacity-100"
            aria-label={`Filter by ${label.toLowerCase()}`}
          >
            <FunnelIcon size={12} />
          </Button>
        )}
      </div>
    </div>
  );
}

// Everything about one log entry: where it came from, when, the formatted content,
// and one-click filters. Adapts to its container width (inline row, or any narrower container).
export function LogEntryDetails({
  entry,
  searchTerm,
  onFilterBy,
  onAfterFilter,
  active = false,
  footerHint,
}: LogEntryDetailsProps) {
  const { copied: copiedLine, copy: copyLine } = useCopyToClipboard();
  const severity = getSeverityInfo(entry.severity);
  const originalLevel = originalSeverity(entry);

  const applyFilter = (filter: Partial<LogFilter>) => {
    onFilterBy(filter);
    onAfterFilter?.();
  };

  return (
    <div className="@container">
      {/* Summary: severity, exact time, syslog selector, notes */}
      <div className="px-4 py-3 border-b border-kumo-line flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span
              className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium uppercase"
              style={{ backgroundColor: severity.bgColor, color: severity.color }}
            >
              {severity.name}
            </span>
            {originalLevel !== undefined && (
              <span className="text-xs text-kumo-subtle">
                reclassified from <span className="uppercase">{SEVERITY_LEVELS[originalLevel].name}</span>
              </span>
            )}
            <span className="text-sm text-kumo-subtle">
              <span className="font-medium text-kumo-default">{formatTimestamp(entry.timestamp)}</span>
              <span className="ml-2 text-kumo-inactive">({formatRelativeTime(entry.timestamp)})</span>
            </span>
          </div>
          {entry.originalTimestamp && (
            <div className="flex items-center gap-1 text-xs text-kumo-inactive">
              <AdjustedTimestampMark original={entry.originalTimestamp} />
              Adjusted: the sender reported {formatTimestamp(entry.originalTimestamp)}
            </div>
          )}
        </div>
        <div className="text-xs text-kumo-subtle font-mono whitespace-nowrap">
          {syslogSelector(entry)} · PRI {entry.priority}
        </div>
      </div>

      {/* Origin */}
      <div className="px-4 py-3 border-b border-kumo-line grid grid-cols-2 @xl:grid-cols-4 gap-x-6 gap-y-3">
        <DetailField
          label="Hostname"
          value={entry.hostname}
          onFilter={() => applyFilter({ hostname: [entry.hostname] })}
        />
        <DetailField
          label="Client"
          value={entry.client}
          onFilter={() => applyFilter({ client: [entry.client] })}
        />
        <DetailField label="Tag" value={entry.tag} onFilter={() => applyFilter({ tag: [entry.tag] })} />
        <DetailField label="Entry ID" value={`#${entry.id}`} />
      </div>

      {/* Content */}
      <div className="px-4 py-3">
        <LogContentViewer entry={entry} searchTerm={searchTerm} copyShortcut={active} />
      </div>

      {/* Actions */}
      <div className="px-4 py-3 border-t border-kumo-line bg-kumo-tint space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-kumo-subtle">
          <span>Filter:</span>
          {entry.hostname && (
            <Button variant="outline" size="sm" className="text-xs" onClick={() => applyFilter({ hostname: [entry.hostname] })}>
              <FunnelIcon size={12} className="mr-1" />
              This host
            </Button>
          )}
          {entry.client && (
            <Button variant="outline" size="sm" className="text-xs" onClick={() => applyFilter({ client: [entry.client] })}>
              <FunnelIcon size={12} className="mr-1" />
              This client
            </Button>
          )}
          {entry.tag && (
            <Button variant="outline" size="sm" className="text-xs" onClick={() => applyFilter({ tag: [entry.tag] })}>
              <FunnelIcon size={12} className="mr-1" />
              This tag
            </Button>
          )}
          <Button variant="outline" size="sm" className="text-xs" onClick={() => applyFilter({ severity: [entry.severity] })}>
            <FunnelIcon size={12} className="mr-1" />
            This severity
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-xs"
            title={entry.hostname ? 'Same host, within 1 minute either side' : 'Within 1 minute either side'}
            onClick={() => applyFilter(aroundThisTimeFilter(entry))}
          >
            <ClockIcon size={12} className="mr-1" />
            Around this time (±1 min)
          </Button>
          <span className="ml-auto" />
          <Button variant="ghost" size="sm" className="text-xs" onClick={() => copyLine(formatLogLine(entry))}>
            {copiedLine ? (
              <>
                <CheckCircleIcon size={14} className="mr-1 text-kumo-success" />
                Copied!
              </>
            ) : (
              <>
                <CopyIcon size={14} className="mr-1" />
                Copy line
              </>
            )}
          </Button>
        </div>
        {/* Keyboard hints are noise in narrow (touch) layouts */}
        {footerHint && <div className="hidden @lg:block text-xs text-kumo-inactive">{footerHint}</div>}
      </div>
    </div>
  );
}
