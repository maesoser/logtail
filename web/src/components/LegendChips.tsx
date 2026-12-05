export interface LegendItem {
  key: string;
  label: string;
  color: string;
  count?: number;
  selected?: boolean;
  /** When set the chip is a toggle button; otherwise it is a static legend entry. */
  onToggle?: () => void;
  title?: string;
}

interface LegendChipsProps {
  items: LegendItem[];
}

export function LegendChips({ items }: LegendChipsProps) {
  const anySelected = items.some(item => item.selected);

  return (
    <div className="flex flex-wrap gap-1.5 text-xs">
      {items.map(item => {
        const swatch = <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: item.color }} />;
        const count = item.count !== undefined && (
          <span className="tabular-nums text-kumo-default">{item.count.toLocaleString()}</span>
        );

        if (!item.onToggle) {
          return (
            <span
              key={item.key}
              className={`flex items-center gap-1.5 px-2 py-0.5 text-kumo-subtle ${item.count === undefined ? 'px-1' : ''}`}
            >
              {swatch}
              <span>{item.label}</span>
              {count}
            </span>
          );
        }

        const dimmed = anySelected && !item.selected;
        return (
          <button
            key={item.key}
            type="button"
            aria-pressed={item.selected ?? false}
            onClick={item.onToggle}
            title={item.title}
            className={`flex items-center gap-1.5 px-2 py-0.5 rounded-full border transition-colors cursor-pointer ${
              item.selected
                ? 'border-kumo-brand bg-kumo-tint text-kumo-default'
                : 'border-kumo-line hover:bg-kumo-tint text-kumo-subtle'
            } ${dimmed ? 'opacity-60 hover:opacity-100' : ''}`}
          >
            {swatch}
            <span>{item.label}</span>
            {count}
          </button>
        );
      })}
    </div>
  );
}
