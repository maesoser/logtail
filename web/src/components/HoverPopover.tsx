import { Popover } from '@cloudflare/kumo/primitives/popover';

interface HoverPopoverProps {
  /** Content of the trigger button. */
  children: React.ReactNode;
  /** Popover body, mounted only while open. */
  content: React.ReactNode;
  /** Accessible name for the trigger when its visible text isn't enough. */
  label?: string;
  triggerClassName?: string;
  popupClassName?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
}

// Opens on hover (desktop) and on click/tap (touch), and is reachable by keyboard
// because the trigger is a real button.
export function HoverPopover({
  children,
  content,
  label,
  triggerClassName,
  popupClassName = 'w-72',
  side = 'bottom',
  align = 'start',
}: HoverPopoverProps) {
  return (
    <Popover.Root>
      <Popover.Trigger
        openOnHover
        delay={150}
        closeDelay={150}
        aria-label={label}
        className={triggerClassName}
      >
        {children}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side={side} align={align} sideOffset={8} collisionPadding={8} className="z-50">
          <Popover.Popup className={`${popupClassName} rounded-lg bg-kumo-elevated border border-kumo-line shadow-lg p-3 text-sm`}>
            {content}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
