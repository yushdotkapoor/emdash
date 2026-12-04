import { Collapsible } from '@emdash/ui/react/primitives';
import { ChevronRight } from 'lucide-react';
import type { RuleSnapshot } from '@core/primitives/project-agent/api/types';
import { countNoun } from '../api/browser/worker-display';

/**
 * "N rules", expanding to the titles and bodies a worker was given. This is the snapshot
 * taken when the worker started, never the rules as they are now. Rule text is written by
 * people and by agents, so it renders as plain text.
 */
export function RuleSnapshots({ rules }: { rules: readonly RuleSnapshot[] }) {
  const label = countNoun(rules.length, 'rule');
  if (rules.length === 0) return <span className="text-xs text-foreground-muted">{label}</span>;
  return (
    <Collapsible.Root className="min-w-0">
      <Collapsible.Trigger hideChevron className="group" aria-label={label}>
        <span className="flex items-center gap-1 text-xs text-foreground-muted">
          <ChevronRight
            aria-hidden
            className="size-3 transition-transform group-data-[panel-open]:rotate-90"
          />
          {label}
        </span>
      </Collapsible.Trigger>
      <Collapsible.Panel>
        <ul className="mt-1 flex flex-col gap-2">
          {rules.map((rule) => (
            <li key={rule.id} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-xs font-medium">{rule.title}</span>
              <span className="text-xs break-words whitespace-pre-wrap text-foreground-muted">
                {rule.body}
              </span>
            </li>
          ))}
        </ul>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
