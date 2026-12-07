import { Button } from '@cloudflare/kumo';

interface LiveStatusProps {
  connected: boolean;
  paused: boolean;
  /** The pause was automatic (a row is expanded), not chosen by the user. */
  autoPaused?: boolean;
  /** Entries queued while paused. */
  pendingCount?: number;
  onToggle: () => void;
}

// One control for the live tail: a status dot and label that also toggles pausing.
export function LiveStatus({ connected, paused, autoPaused = false, pendingCount = 0, onToggle }: LiveStatusProps) {
  const state = !connected ? 'offline' : paused ? 'paused' : 'live';

  const dot = {
    live: 'bg-kumo-success animate-pulse',
    paused: 'bg-kumo-warning',
    offline: 'bg-current text-kumo-inactive',
  }[state];

  const label = { live: 'Live', paused: 'Paused', offline: 'Offline' }[state];

  const hint = {
    live: 'Receiving new logs. Click to pause.',
    paused: autoPaused ? 'Paused while a row is expanded. Click to resume.' : 'Paused. Click to resume.',
    offline: 'Disconnected from the server, reconnecting…',
  }[state];

  return (
    <Button
      // Kumo builds its tooltip differently for disabled buttons and doesn't re-attach it
      // when `disabled` flips, so remount when the connection state changes.
      key={connected ? 'connected' : 'disconnected'}
      variant="ghost"
      size="sm"
      disabled={!connected}
      onClick={onToggle}
      aria-label={paused ? 'Resume live updates' : 'Pause live updates'}
      title={hint}
      className="flex items-center gap-2 text-xs"
    >
      <span className={`w-2 h-2 rounded-full shrink-0 ${dot}`} />
      {label}
      {paused && pendingCount > 0 && (
        <span className="tabular-nums text-kumo-subtle">· {pendingCount.toLocaleString()} new</span>
      )}
    </Button>
  );
}
