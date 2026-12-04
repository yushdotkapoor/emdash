import { formatHostRef, type HostRef } from '@emdash/core/primitives/host/api';
import { Select } from '@emdash/ui/react/primitives';
import { useProviderSettings } from '@core/features/conversations/api/browser/provider-preferences';
import type { ModelTier, ProjectAgentSettings } from '@core/primitives/project-agent/api/types';
import { TIER_LABELS } from '../../api/browser/worker-display';
import { PROJECT_AGENT_PROVIDER_IDS, reportedChoices } from '../provider-catalog';

const TIERS: ModelTier[] = ['light', 'standard', 'max'];
const PROVIDER_DEFAULT = '__provider-default__';
const PROVIDER_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex' };

/**
 * Which of a provider's models each tier runs on. The choices are the models the provider
 * has reported on this host plus "Provider default". Nothing is ever chosen on the user's
 * behalf: an unmapped tier stays on the provider default until the user picks a model.
 */
export function TierMapping({
  host,
  settings,
  onChange,
}: {
  /** The project's host; its providers report the models on offer. */
  host: HostRef;
  settings: ProjectAgentSettings;
  onChange: (provider: string, tier: ModelTier, model: string | null) => void;
}) {
  return (
    <section aria-label="Models" className="flex flex-col gap-3">
      <div className="flex flex-col">
        <h3 className="text-sm font-medium">Models</h3>
        <p className="text-xs text-foreground-muted">
          The Project Agent picks a tier for each worker; this is the model each tier runs on.
        </p>
      </div>
      {PROJECT_AGENT_PROVIDER_IDS.map((provider) => (
        <ProviderTiers
          key={provider}
          host={host}
          provider={provider}
          mapping={settings.tierMap[provider] ?? {}}
          onChange={(tier, model) => onChange(provider, tier, model)}
        />
      ))}
    </section>
  );
}

function ProviderTiers({
  host,
  provider,
  mapping,
  onChange,
}: {
  host: HostRef;
  provider: string;
  mapping: Partial<Record<ModelTier, string>>;
  onChange: (tier: ModelTier, model: string | null) => void;
}) {
  const { settings } = useProviderSettings({ host: formatHostRef(host), providerId: provider });
  const reported = reportedChoices(settings.catalogs, 'model');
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
      {reported.length === 0 ? (
        <span className="text-xs text-foreground-muted">
          {name} lists its models after its first chat session on this host.
        </span>
      ) : null}
    </div>
  );
}
