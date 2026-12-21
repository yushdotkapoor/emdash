import { formatHostRef, type HostRef } from '@emdash/core/primitives/host/api';
import { Select } from '@emdash/ui/react/primitives';
import { reportedModels } from '@core/features/conversations/api/browser/provider-models';
import { useProviderSettings } from '@core/features/conversations/api/browser/provider-preferences';
import {
  effortMapOf,
  isProjectAgentProvider,
  WORKER_PROVIDER_IDS,
} from '@core/primitives/project-agent/api/tiers';
import type {
  EffortSlot,
  ModelTier,
  ProjectAgentSettings,
} from '@core/primitives/project-agent/api/types';
import { TIER_LABELS } from '../../api/browser/worker-display';

const TIERS: ModelTier[] = ['light', 'standard', 'max'];
const PROVIDER_DEFAULT = '__provider-default__';
const EFFORTS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' },
];
const EFFORT_SLOTS: Array<{ slot: EffortSlot; who: string; label: string }> = [
  ...TIERS.map((tier) => ({ slot: tier, who: tier, label: `${TIER_LABELS[tier]} effort` })),
  { slot: 'reviewer', who: 'reviewer', label: 'Reviewer effort' },
  { slot: 'projectAgent', who: 'Project Agent', label: 'Project Agent effort' },
];
const PROVIDER_NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  pi: 'Pi',
};

/**
 * Which of a provider's models each tier runs on. The choices are the models the provider
 * has reported on this host plus "Provider default". Nothing is ever chosen on the user's
 * behalf: an unmapped tier stays on the provider default until the user picks a model.
 * Below each model is how hard it thinks; reviewers and the Project Agent have their own.
 */
export function TierMapping({
  host,
  settings,
  onChange,
  onEffortChange,
}: {
  /** The project's host; its providers report the models on offer. */
  host: HostRef;
  settings: ProjectAgentSettings;
  onChange: (provider: string, tier: ModelTier, model: string | null) => void;
  onEffortChange: (provider: string, slot: EffortSlot, effort: string | null) => void;
}) {
  return (
    <section aria-label="Models" className="flex flex-col gap-3">
      <div className="flex flex-col">
        <h3 className="text-sm font-medium">Models</h3>
        <p className="text-xs text-foreground-muted">
          The Project Agent picks a tier for each worker; this is the model each tier runs on and
          how hard it thinks. New chats use a change; running ones keep what they have.
        </p>
      </div>
      {WORKER_PROVIDER_IDS.map((provider) => (
        <ProviderTiers
          key={provider}
          host={host}
          provider={provider}
          mapping={settings.tierMap[provider] ?? {}}
          efforts={effortMapOf(settings)[provider] ?? {}}
          onChange={(tier, model) => onChange(provider, tier, model)}
          onEffortChange={(slot, effort) => onEffortChange(provider, slot, effort)}
        />
      ))}
    </section>
  );
}

function ProviderTiers({
  host,
  provider,
  mapping,
  efforts,
  onChange,
  onEffortChange,
}: {
  host: HostRef;
  provider: string;
  mapping: Partial<Record<ModelTier, string>>;
  efforts: Partial<Record<EffortSlot, string>>;
  onChange: (tier: ModelTier, model: string | null) => void;
  onEffortChange: (slot: EffortSlot, effort: string | null) => void;
}) {
  const { settings } = useProviderSettings({ host: formatHostRef(host), providerId: provider });
  const reported = reportedModels(settings.catalogs).map(({ value, name: label }) => ({
    value,
    label,
  }));
  const name = PROVIDER_NAMES[provider] ?? provider;

  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium">{name}</span>
      <div className="grid grid-cols-3 gap-2">
        {TIERS.map((tier) => {
          const stored = mapping[tier]?.trim() || null;
          // A stored model the provider has not (yet) reported stays selectable as itself.
          const choices =
            stored && !reported.some((choice) => choice.value === stored)
              ? [...reported, { value: stored, label: stored }]
              : reported;
          const label = stored
            ? (choices.find((choice) => choice.value === stored)?.label ?? stored)
            : 'Provider default';
          return (
            <label key={tier} className="flex min-w-0 flex-col gap-1 text-xs text-foreground-muted">
              {TIER_LABELS[tier]}
              <Select.Root
                value={stored ?? PROVIDER_DEFAULT}
                onValueChange={(next) => onChange(tier, next === PROVIDER_DEFAULT ? null : next)}
              >
                <Select.Trigger aria-label={`${name} ${tier} model`} className="w-full">
                  <Select.Value>{label}</Select.Value>
                </Select.Trigger>
                <Select.Content width="trigger">
                  <Select.Item value={PROVIDER_DEFAULT}>Provider default</Select.Item>
                  {choices.map((choice) => (
                    <Select.Item key={choice.value} value={choice.value}>
                      {choice.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </label>
          );
        })}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {EFFORT_SLOTS.filter(
          ({ slot }) => slot !== 'projectAgent' || isProjectAgentProvider(provider)
        ).map(({ slot, who, label }) => {
          const stored = efforts[slot] ?? null;
          return (
            <label key={slot} className="flex min-w-0 flex-col gap-1 text-xs text-foreground-muted">
              {label}
              <Select.Root
                value={stored ?? PROVIDER_DEFAULT}
                onValueChange={(next) =>
                  onEffortChange(slot, next === PROVIDER_DEFAULT ? null : next)
                }
              >
                <Select.Trigger aria-label={`${name} ${who} effort`} className="w-full">
                  <Select.Value>
                    {stored
                      ? (EFFORTS.find((effort) => effort.value === stored)?.label ?? stored)
                      : 'Provider default'}
                  </Select.Value>
                </Select.Trigger>
                <Select.Content width="trigger">
                  <Select.Item value={PROVIDER_DEFAULT}>Provider default</Select.Item>
                  {EFFORTS.map((effort) => (
                    <Select.Item key={effort.value} value={effort.value}>
                      {effort.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </label>
          );
        })}
      </div>
      {reported.length === 0 ? (
        <span className="text-xs text-foreground-muted">
          {name} lists its models after its first chat session on this host.
        </span>
      ) : null}
    </div>
  );
}
