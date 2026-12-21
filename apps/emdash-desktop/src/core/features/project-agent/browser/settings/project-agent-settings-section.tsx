import type { HostRef } from '@emdash/core/primitives/host/api';
import { Alert, Checkbox, Input, Select } from '@emdash/ui/react/primitives';
import { useEffect, useState } from 'react';
import { effortMapOf } from '@core/primitives/project-agent/api/tiers';
import {
  MAX_CONCURRENT_WORKERS,
  MIN_CONCURRENT_WORKERS,
  type Autonomy,
  type EffortSlot,
  type ProjectAgentSettings,
} from '@core/primitives/project-agent/api/types';
import { useProjectAgentTeam } from '../../api/browser/use-project-agent-team';
import { useProjectAgentsEnabled } from '../../api/browser/use-project-agents-enabled';
import { ProposalsList } from './proposals-list';
import { RulesList } from './rules-list';
import { TierMapping } from './tier-mapping';
import { useProjectAgentSettings, useRules } from './use-rules';

const AUTONOMY: Array<{ value: Autonomy; label: string; description: string }> = [
  {
    value: 'supervised',
    label: 'Supervised',
    description: 'Workers ask before acting (Claude default, Codex read-only, Pi asks)',
  },
  {
    value: 'balanced',
    label: 'Balanced',
    description:
      'Claude decides which actions are safe; Codex is sandboxed to the worktree; Pi has no such guard and acts without asking',
  },
  {
    value: 'autonomous',
    label: 'Autonomous',
    description: 'Workers act without asking (Claude bypassPermissions, Codex agent-full-access)',
  },
];

/**
 * The per-project Project Agent settings: rules, proposed rule changes, the model and effort
 * behind each tier, worker autonomy, the worker limit and cross-provider reviews. Absent while the "Project Agents" app
 * setting is off (spec 5.15).
 */
export function ProjectAgentSettingsSection({
  projectId,
  host,
}: {
  projectId: string;
  host: HostRef;
}) {
  const enabled = useProjectAgentsEnabled();
  const team = useProjectAgentTeam(projectId, { enabled });
  const rules = useRules(projectId, { enabled });
  const { settings, error, save } = useProjectAgentSettings(projectId, { enabled });
  if (!enabled) return null;

  return (
    <section
      aria-label="Project Agents"
      className="flex w-full flex-col gap-6 border-t border-border px-0.5 py-6"
    >
      <div className="flex flex-col">
        <h2 className="text-sm font-medium">Project Agents</h2>
        <p className="text-xs text-foreground-muted">
          How this project’s Project Agents and their workers run.
        </p>
      </div>
      <ProposalsList
        projectId={projectId}
        proposals={team?.pendingProposals ?? []}
        rules={rules.rules}
      />
      <RulesList model={rules} />
      {error ? (
        <Alert.Root status="destructive">
          <Alert.Description>{error}</Alert.Description>
        </Alert.Root>
      ) : null}
      {settings ? (
        <>
          <TierMapping
            host={host}
            settings={settings}
            onChange={(provider, tier, model) =>
              void save((current) => withTier(current, provider, tier, model))
            }
            onEffortChange={(provider, slot, effort) =>
              void save((current) => withEffort(current, provider, slot, effort))
            }
          />
          <section aria-label="Workers" className="flex flex-col gap-3">
            <h3 className="text-sm font-medium">Workers</h3>
            <label className="flex flex-col gap-1 text-xs text-foreground-muted">
              Worker autonomy
              <Select.Root
                value={settings.autonomy}
                onValueChange={(next) =>
                  void save((current) => ({ ...current, autonomy: next as Autonomy }))
                }
              >
                <Select.Trigger aria-label="Worker autonomy" className="w-full">
                  <Select.Value>
                    {AUTONOMY.find((option) => option.value === settings.autonomy)?.label}
                  </Select.Value>
                </Select.Trigger>
                <Select.Content width="trigger">
                  {AUTONOMY.map((option) => (
                    <Select.Item key={option.value} value={option.value}>
                      <span className="flex flex-col">
                        <span>{option.label}</span>
                        <span className="text-xs text-foreground-muted">{option.description}</span>
                      </span>
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </label>
            <label className="flex flex-col gap-1 text-xs text-foreground-muted">
              Maximum concurrent workers
              <WorkerLimitInput
                value={settings.maxConcurrentWorkers}
                onCommit={(maxConcurrentWorkers) =>
                  void save((current) => ({ ...current, maxConcurrentWorkers }))
                }
              />
            </label>
            <label className="flex cursor-pointer items-start gap-2 text-xs">
              <Checkbox
                checked={settings.crossProviderReviews !== false}
                onCheckedChange={(checked) =>
                  void save((current) => ({ ...current, crossProviderReviews: Boolean(checked) }))
                }
                aria-label="Review on the other provider"
              />
              <span className="flex flex-col gap-0.5">
                <span>Review on the other provider</span>
                <span className="text-foreground-muted">
                  A reviewer runs on Codex when the work was done on Claude, and the other way
                  round, unless the Project Agent names a provider.
                </span>
              </span>
            </label>
          </section>
        </>
      ) : null}
    </section>
  );
}

function withTier(
  settings: ProjectAgentSettings,
  provider: string,
  tier: 'light' | 'standard' | 'max',
  model: string | null
): ProjectAgentSettings {
  const mapping = { ...settings.tierMap[provider] };
  if (model === null) delete mapping[tier];
  else mapping[tier] = model;
  return { ...settings, tierMap: { ...settings.tierMap, [provider]: mapping } };
}

function withEffort(
  settings: ProjectAgentSettings,
  provider: string,
  slot: EffortSlot,
  effort: string | null
): ProjectAgentSettings {
  const efforts = effortMapOf(settings);
  const mapping = { ...efforts[provider] };
  if (effort === null) delete mapping[slot];
  else mapping[slot] = effort;
  return { ...settings, effortMap: { ...efforts, [provider]: mapping } };
}

/** A number field that saves on blur or Enter, clamped to the allowed range. */
function WorkerLimitInput({
  value,
  onCommit,
}: {
  value: number;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);

  const commit = () => {
    const parsed = Number.parseInt(text, 10);
    if (!Number.isFinite(parsed)) {
      setText(String(value));
      return;
    }
    const clamped = Math.min(MAX_CONCURRENT_WORKERS, Math.max(MIN_CONCURRENT_WORKERS, parsed));
    setText(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };

  return (
    <Input
      type="number"
      aria-label="Maximum concurrent workers"
      className="w-24"
      min={MIN_CONCURRENT_WORKERS}
      max={MAX_CONCURRENT_WORKERS}
      step={1}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
      }}
    />
  );
}
