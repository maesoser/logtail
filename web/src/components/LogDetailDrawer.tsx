import React, { useEffect } from 'react';
import { Button } from '@cloudflare/kumo';
import { Drawer } from '@cloudflare/kumo/primitives/drawer';
import { 
  XIcon, 
  CaretLeftIcon, 
  CaretRightIcon, 
  FunnelIcon,
} from '@phosphor-icons/react';
import type { LogEntry, LogFilter } from '../types';
import { getSeverityInfo, getFacilityName, formatTimestamp, formatRelativeTime } from '../types';
import { AdjustedTimestampMark } from './AdjustedTimestampMark';
import { LogContentViewer } from './LogContentViewer';

interface LogDetailDrawerProps {
  entry: LogEntry | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: (direction: 'prev' | 'next') => void;
  onFilterBy: (filter: Partial<LogFilter>) => void;
  canNavigatePrev: boolean;
  canNavigateNext: boolean;
  searchTerm?: string;
}

export function LogDetailDrawer({
  entry,
  open,
  onOpenChange,
  onNavigate,
  onFilterBy,
  canNavigatePrev,
  canNavigateNext,
  searchTerm,
}: LogDetailDrawerProps) {
  // Keyboard navigation
  useEffect(() => {
    if (!open) return;
    
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't handle if user is typing in an input
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      
      switch (e.key) {
        case 'ArrowUp':
        case 'k':
          if (canNavigatePrev) {
            e.preventDefault();
            onNavigate('prev');
          }
          break;
        case 'ArrowDown':
        case 'j':
          if (canNavigateNext) {
            e.preventDefault();
            onNavigate('next');
          }
          break;
      }
    };
    
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, canNavigatePrev, canNavigateNext, onNavigate]);
  
  if (!entry) return null;
  
  const severity = getSeverityInfo(entry.severity);
  
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange} modal>
      <Drawer.Portal>
        <Drawer.Backdrop 
          className="fixed inset-0 z-50 bg-black/50 transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" 
        />
        <Drawer.Popup
          className="fixed top-0 right-0 z-50 h-full w-full max-w-xl bg-kumo-base shadow-xl flex flex-col transition-transform duration-200 data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-kumo-line">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <span
                  className="inline-flex items-center px-2 py-1 rounded-full text-sm font-medium uppercase"
                  style={{
                    backgroundColor: severity.bgColor,
                    color: severity.color,
                  }}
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
              <div className="text-sm text-kumo-subtle">
                <span className="font-medium text-kumo-default">{formatTimestamp(entry.timestamp)}</span>
                <span className="ml-2 text-kumo-inactive">
                  ({formatRelativeTime(entry.timestamp)})
                </span>
                {entry.originalTimestamp && (
                  <div className="mt-0.5 flex items-center gap-1 text-xs text-kumo-inactive">
                    <AdjustedTimestampMark original={entry.originalTimestamp} />
                    Adjusted: the sender reported {formatTimestamp(entry.originalTimestamp)}
                  </div>
                )}
              </div>
            </div>
            
            <div className="flex items-center gap-1">
              {/* Navigation */}
              <Button
                variant="ghost"
                shape="square"
                size="sm"
                onClick={() => onNavigate('prev')}
                disabled={!canNavigatePrev}
                aria-label="Previous entry (k)"
              >
                <CaretLeftIcon size={16} />
              </Button>
              <Button
                variant="ghost"
                shape="square"
                size="sm"
                onClick={() => onNavigate('next')}
                disabled={!canNavigateNext}
                aria-label="Next entry (j)"
              >
                <CaretRightIcon size={16} />
              </Button>
              
              <div className="w-px h-4 bg-kumo-line mx-1" />
              
              <Drawer.Close
                render={(props: React.HTMLAttributes<HTMLButtonElement>) => (
                  <Button
                    {...props}
                    variant="ghost"
                    shape="square"
                    size="sm"
                    aria-label="Close drawer"
                  >
                    <XIcon size={16} />
                  </Button>
                )}
              />
            </div>
          </div>
          
          {/* Scrollable content */}
          <div className="flex-1 overflow-y-auto">
            {/* Metadata grid */}
            <div className="px-4 py-3 border-b border-kumo-line">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <MetadataItem
                  label="Hostname"
                  value={entry.hostname}
                  onFilter={() => {
                    onFilterBy({ hostname: [entry.hostname] });
                    onOpenChange(false);
                  }}
                />
                <MetadataItem
                  label="Client"
                  value={entry.client}
                  onFilter={() => {
                    onFilterBy({ client: [entry.client] });
                    onOpenChange(false);
                  }}
                />
                <MetadataItem
                  label="Tag"
                  value={entry.tag}
                  onFilter={() => {
                    onFilterBy({ tag: [entry.tag] });
                    onOpenChange(false);
                  }}
                />
                <MetadataItem
                  label="Severity"
                  value={severity.name}
                  onFilter={() => {
                    onFilterBy({ severity: [entry.severity] });
                    onOpenChange(false);
                  }}
                />
                <MetadataItem
                  label="Facility"
                  value={`${getFacilityName(entry.facility)} (${entry.facility})`}
                />
                <MetadataItem
                  label="Priority"
                  value={String(entry.priority)}
                />
              </div>
            </div>
            
            {/* Content section */}
            <div className="px-4 py-3">
              <LogContentViewer entry={entry} searchTerm={searchTerm} copyShortcut={open} />
            </div>
          </div>
          
          {/* Footer with quick actions */}
          <div className="px-4 py-3 border-t border-kumo-line bg-kumo-tint">
            <div className="flex items-center gap-2 text-xs text-kumo-subtle">
              <span>Quick filters:</span>
              <Button
                variant="outline"
                size="sm"
                className="text-xs"
                onClick={() => {
                  onFilterBy({ hostname: [entry.hostname] });
                  onOpenChange(false);
                }}
              >
                <FunnelIcon size={12} className="mr-1" />
                This host
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="text-xs"
                onClick={() => {
                  onFilterBy({ tag: [entry.tag] });
                  onOpenChange(false);
                }}
              >
                <FunnelIcon size={12} className="mr-1" />
                This tag
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="text-xs"
                onClick={() => {
                  onFilterBy({ severity: [entry.severity] });
                  onOpenChange(false);
                }}
              >
                <FunnelIcon size={12} className="mr-1" />
                This severity
              </Button>
            </div>
            <div className="mt-2 text-xs text-kumo-inactive">
              Keyboard: <kbd className="px-1 py-0.5 bg-kumo-fill rounded-md">j</kbd>/<kbd className="px-1 py-0.5 bg-kumo-fill rounded-md">k</kbd> navigate, <kbd className="px-1 py-0.5 bg-kumo-fill rounded-md">c</kbd> copy, <kbd className="px-1 py-0.5 bg-kumo-fill rounded-md">Esc</kbd> close
            </div>
          </div>
        </Drawer.Popup>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

// Metadata item component
function MetadataItem({ 
  label, 
  value, 
  onFilter 
}: { 
  label: string; 
  value: string; 
  onFilter?: () => void;
}) {
  return (
    <div className="flex items-center justify-between group">
      <div>
        <span className="text-kumo-subtle">{label}:</span>
        <span className="ml-2 font-medium text-kumo-default">
          {value || '-'}
        </span>
      </div>
      {onFilter && value && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onFilter}
          className="text-xs opacity-0 group-hover:opacity-100 hover:opacity-100"
          aria-label={`Filter by ${label}`}
        >
          <FunnelIcon size={12} />
        </Button>
      )}
    </div>
  );
}
