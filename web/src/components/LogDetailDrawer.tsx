import React, { useEffect } from 'react';
import { Button } from '@cloudflare/kumo';
import { Drawer } from '@cloudflare/kumo/primitives/drawer';
import { XIcon, CaretLeftIcon, CaretRightIcon } from '@phosphor-icons/react';
import type { LogEntry, LogFilter } from '../types';
import { LogEntryDetails } from './LogEntryDetails';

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

const kbd = 'px-1 py-0.5 bg-kumo-fill rounded-md';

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
  
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange} modal>
      <Drawer.Portal>
        <Drawer.Backdrop 
          className="fixed inset-0 z-50 bg-black/50 transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" 
        />
        <Drawer.Popup
          className="fixed top-0 right-0 z-50 h-full w-full max-w-xl bg-kumo-base shadow-xl flex flex-col transition-transform duration-200 data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-kumo-line">
            <span className="text-sm font-medium text-kumo-default">Log entry</span>
            <div className="flex items-center gap-1">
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
          
          <div className="flex-1 overflow-y-auto">
            <LogEntryDetails
              entry={entry}
              searchTerm={searchTerm}
              onFilterBy={onFilterBy}
              onAfterFilter={() => onOpenChange(false)}
              active={open}
              footerHint={
                <>
                  Keyboard: <kbd className={kbd}>j</kbd>/<kbd className={kbd}>k</kbd> navigate, <kbd className={kbd}>c</kbd> copy, <kbd className={kbd}>Esc</kbd> close
                </>
              }
            />
          </div>
        </Drawer.Popup>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
