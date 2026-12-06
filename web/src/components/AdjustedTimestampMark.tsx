import { ClockCounterClockwiseIcon } from '@phosphor-icons/react';
import { formatTimestamp } from '../types';

interface AdjustedTimestampMarkProps {
  /** Timestamp the sender reported before the server replaced it with the arrival time. */
  original: string;
  size?: number;
}

export function AdjustedTimestampMark({ original, size = 12 }: AdjustedTimestampMarkProps) {
  const label = `Timestamp adjusted: the sender reported ${formatTimestamp(original)}`;
  return (
    <span title={label} role="img" aria-label={label} className="inline-flex shrink-0 text-kumo-inactive">
      <ClockCounterClockwiseIcon size={size} />
    </span>
  );
}
