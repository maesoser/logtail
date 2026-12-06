import { Button } from '@cloudflare/kumo';
import { CheckCircleIcon, ClockIcon, CopyIcon, FunnelIcon } from '@phosphor-icons/react';
import type { LogEntry, LogFilter } from '../types';
import { SEVERITY_LEVELS, formatRelativeTime, formatTimestamp, getFacilityName, getSeverityInfo } from '../types';
import { aroundThisTimeFilter, formatLogLine, originalSeverity, syslogSelector } from '@/lib/entryDetails';
import { AdjustedTimestampMark } from './AdjustedTimestampMark';
import { HoverPopover } from './HoverPopover';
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

// Filter buttons appear when their value is hovered or focused. Hover doesn't exist on
// touch devices, so there they are always visible.
const REVEAL = 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100';

function FilterButton({ label, onClick, icon }: { label: string; onClick: () => void; icon?: React.ReactNode }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onClick}
      className={REVEAL}
      aria-label={label}
      title={label}
    >
      {icon ?? <FunnelIcon size={12} />}
    </Button>
  );
}

function DetailField({ label, value, onFilter }: { label: string; value: string; onFilter?: () => void }) {
  return (
    <div className="group min-w-0">
      <div className="text-xs text-kumo-subtle">{label}</div>
      <div className="flex items-center gap-1 min-w-0">
        <span className="text-sm font-medium text-kumo-default truncate" title={value || undefined}>
          {value || '-'}
        </span>
        {onFilter && value && <FilterButton label={`Filter by ${label.toLowerCase()}`} onClick={onFilter} />}
      </div>
    </div>
  );
}

// Syslog details that don't deserve permanent space: shown when the severity is hovered or tapped
function SeverityInfo({ entry }: { entry: LogEntry }) {
  const rows: [string, string][] = [
    ['Severity', `${getSeverityInfo(entry.severity).name} (${entry.severity})`],
    ['Syslog', syslogSelector(entry)],
    ['Facility', `${getFacilityName(entry.facility)} (${entry.facility})`],
    ['Priority', `${entry.priority} (as sent)`],
  ];
  return (
    <dl className="space-y-1">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-4">
          <dt className="text-kumo-subtle">{label}</dt>
          <dd className="font-medium text-kumo-default font-mono text-xs">{value}</dd>
        </div>
      ))}
    </dl>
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
      {/* Summary: severity, exact time, notes */}
      <div className="px-4 py-3 border-b border-kumo-line space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="group inline-flex items-center gap-0.5">
            <HoverPopover
              popupClassName="w-64"
              triggerClassName="inline-flex rounded-full cursor-help"
              label={`Severity ${severity.name}: show syslog details`}
              content={<SeverityInfo entry={entry} />}
            >
              <span
                className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium uppercase"
                style={{ backgroundColor: severity.bgColor, color: severity.color }}
              >
                {severity.name}
              </span>
            </HoverPopover>
            <FilterButton label="Filter by severity" onClick={() => applyFilter({ severity: [entry.severity] })} />
          </span>
          {originalLevel !== undefined && (
            <span className="text-xs text-kumo-subtle">
              reclassified from <span className="uppercase">{SEVERITY_LEVELS[originalLevel].name}</span>
            </span>
          )}
          <span className="group inline-flex items-center gap-0.5 text-sm text-kumo-subtle">
            <span className="font-medium text-kumo-default">{formatTimestamp(entry.timestamp)}</span>
            <span className="ml-2 text-kumo-inactive">({formatRelativeTime(entry.timestamp)})</span>
            <FilterButton
              label={entry.hostname ? 'Show logs from this host within 1 minute of this entry' : 'Show logs within 1 minute of this entry'}
              icon={<ClockIcon size={12} />}
              onClick={() => applyFilter(aroundThisTimeFilter(entry))}
            />
          </span>
        </div>
        {entry.originalTimestamp && (
          <div className="flex items-center gap-1 text-xs text-kumo-inactive">
            <AdjustedTimestampMark original={entry.originalTimestamp} />
            Adjusted: the sender reported {formatTimestamp(entry.originalTimestamp)}
          </div>
        )}
      </div>

      {/* Origin */}
      <div className="px-4 py-3 border-b border-kumo-line grid grid-cols-2 @xl:grid-cols-3 gap-x-6 gap-y-3">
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
