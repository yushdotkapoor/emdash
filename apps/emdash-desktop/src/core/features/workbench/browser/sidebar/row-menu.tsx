import { DropdownMenu } from '@emdash/ui/react/primitives';
import { Ellipsis, type LucideIcon } from 'lucide-react';

/** One entry of a sidebar row's three-dot menu. */
export type RowMenuItem = {
  key: string;
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  destructive?: boolean;
  disabled?: boolean;
  /** Draws a divider above the entry. */
  separated?: boolean;
};

/**
 * The three-dot button of a sidebar row and the menu it opens. Every row that has actions
 * shows them here; a task row's right-click menu lists the same ones.
 */
export function RowMenu({ name, items }: { name: string; items: readonly RowMenuItem[] }) {
  if (items.length === 0) return null;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        render={
          <button
            type="button"
            data-row-menu
            aria-label={`Actions for ${name}`}
            className="flex size-5 shrink-0 items-center justify-center rounded-sm text-foreground-passive hover:bg-background-quaternary hover:text-foreground"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <Ellipsis aria-hidden className="size-3.5" />
          </button>
        }
      />
      <DropdownMenu.Content className="min-w-44" onClick={(event) => event.stopPropagation()}>
        {items.map((item) => (
          <div key={item.key} className="contents">
            {item.separated ? <DropdownMenu.Separator /> : null}
            <DropdownMenu.Item
              variant={item.destructive ? 'destructive' : undefined}
              disabled={item.disabled}
              onClick={item.onSelect}
            >
              <item.icon aria-hidden className="size-4" />
              {item.label}
            </DropdownMenu.Item>
          </div>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
