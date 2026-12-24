import { formatHostRef, type HostRef } from '@emdash/core/primitives/host/api';
import { Button, Checkbox, Select } from '@emdash/ui/react/primitives';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useProviderSettings } from '@core/features/conversations/api/browser/provider-preferences';
import { reportedModels } from '@core/features/conversations/api/reported-models';
import {
  reviewSkipsWorkHarness,
  routeFor,
  WORK_KINDS,
} from '@core/primitives/project-agent/api/routing';
import { PROJECT_AGENT_PROVIDER_IDS } from '@core/primitives/project-agent/api/tiers';
import {
  MAX_ROUTE_ENTRIES,
  type ModelTier,
  type ProjectAgentSettings,
  type RouteEntry,
  type WorkKind,
} from '@core/primitives/project-agent/api/types';
import { modelChoices, PROVIDER_NAMES } from './tier-mapping';
import { withPerTier, withReviewSkip, withRoute } from './work-routing-updates';

const TIERS: ModelTier[] = ['light', 'standard', 'max'];
const TIER_MODEL = '__tier-model__';
const KIND_LABELS: Record<WorkKind, string> = {
  research: 'Research',
  implementation: 'Implementation',
  review: 'Review',
  plan: 'Plan',
  other: 'Other',
};

type Save = (change: (current: ProjectAgentSettings) => ProjectAgentSettings) => void;

/**
 * Which harness each kind of work runs on: a ranked list per kind, optionally one per tier.
 * A worker starts on the first entry that can start it and has usage left.
 */
export function WorkRouting({
  host,
  settings,
  save,
}: {
  host: HostRef;
  settings: ProjectAgentSettings;
  save: Save;
}) {
  return (
    <section aria-label="Who does the work" className="flex flex-col gap-3">
      <div className="flex flex-col">
        <h3 className="text-sm font-medium">Who does the work</h3>
        <p className="text-xs text-foreground-muted">
          For each kind of work, the harnesses to try in order. A worker starts on the first one
          that can start it and has usage left, unless the Project Agent names one.
        </p>
      </div>
      {WORK_KINDS.map((kind) => (
        <KindRanking key={kind} host={host} kind={kind} settings={settings} save={save} />
      ))}
    </section>
  );
}

function KindRanking({
  host,
  kind,
  settings,
  save,
}: {
  host: HostRef;
  kind: WorkKind;
  settings: ProjectAgentSettings;
  save: Save;
}) {
  const label = KIND_LABELS[kind];
  const perTier = TIERS.some((tier) => settings.workerRouting?.kinds[kind]?.[tier] !== undefined);
  const lists: Array<{ list: ModelTier | 'all'; prefix: string }> = perTier
    ? TIERS.map((tier) => ({ list: tier, prefix: `${label} ${tier}` }))
    : [{ list: 'all', prefix: label }];

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">{label}</span>
        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-foreground-muted">
          <Checkbox
            checked={perTier}
            onCheckedChange={(checked) =>
              save((current) => withPerTier(current, kind, Boolean(checked)))
            }
            aria-label={`${label} different per tier`}
          />
          Different per tier
        </label>
      </div>
      {lists.map(({ list, prefix }) => (
        <RouteList
          key={list}
          host={host}
          prefix={prefix}
          // Without tier lists every tier reads `all`, else the default, as workers do.
          entries={routeFor(settings, kind, list === 'all' ? 'standard' : list)}
          onChange={(entries) => save((current) => withRoute(current, kind, list, entries))}
        />
      ))}
      {kind === 'review' ? (
        <label className="flex cursor-pointer items-start gap-2 text-xs">
          <Checkbox
            checked={reviewSkipsWorkHarness(settings)}
            onCheckedChange={(checked) =>
              save((current) => withReviewSkip(current, Boolean(checked)))
            }
            aria-label="Skip the harness the work was done on"
          />
          <span className="flex flex-col gap-0.5">
            <span>Skip the harness the work was done on</span>
            <span className="text-foreground-muted">
              A review tries that harness only after every other one.
            </span>
          </span>
        </label>
      ) : null}
    </div>
  );
}

function RouteList({
  host,
  prefix,
  entries,
  onChange,
}: {
  host: HostRef;
  prefix: string;
  entries: RouteEntry[];
  onChange: (entries: RouteEntry[]) => void;
}) {
  const replace = (index: number, entry: RouteEntry) =>
    onChange(entries.map((current, at) => (at === index ? entry : current)));
  const move = (index: number, by: -1 | 1) => {
    const next = [...entries];
    const [entry] = next.splice(index, 1);
    if (entry) next.splice(index + by, 0, entry);
    onChange(next);
  };
  const add = () => {
    const provider =
      PROJECT_AGENT_PROVIDER_IDS.find((id) => !entries.some((entry) => entry.provider === id)) ??
      'claude';
    onChange([...entries, { provider }]);
  };

  return (
    <div className="flex flex-col gap-1.5">
      {entries.map((entry, index) => {
        const n = index + 1;
        return (
          <div key={index} className="flex items-center gap-2">
            <span className="w-4 text-right text-xs text-foreground-muted">{n}</span>
            <Select.Root
              value={entry.provider}
              onValueChange={(provider) => replace(index, { provider: provider as string })}
            >
              <Select.Trigger aria-label={`${prefix} ${n} harness`} className="w-36">
                <Select.Value>{PROVIDER_NAMES[entry.provider] ?? entry.provider}</Select.Value>
              </Select.Trigger>
              <Select.Content width="trigger">
                {PROJECT_AGENT_PROVIDER_IDS.map((provider) => (
                  <Select.Item key={provider} value={provider}>
                    {PROVIDER_NAMES[provider] ?? provider}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            <EntryModel
              host={host}
              label={`${prefix} ${n} model`}
              entry={entry}
              onChange={(model) =>
                replace(index, model === null ? { provider: entry.provider } : { ...entry, model })
              }
            />
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                icon
                aria-label={`Move ${prefix} ${n} up`}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                icon
                aria-label={`Move ${prefix} ${n} down`}
                disabled={index === entries.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                icon
                aria-label={`Remove ${prefix} ${n}`}
                disabled={entries.length === 1}
                onClick={() => onChange(entries.filter((_, at) => at !== index))}
              >
                <Trash2 />
              </Button>
            </div>
          </div>
        );
      })}
      <div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label={`Add to ${prefix}`}
          disabled={entries.length >= MAX_ROUTE_ENTRIES}
          onClick={add}
        >
          <Plus />
          Add
        </Button>
      </div>
    </div>
  );
}

/** An entry's model: the tier's model, or one the harness reports on this host. */
function EntryModel({
  host,
  label,
  entry,
  onChange,
}: {
  host: HostRef;
  label: string;
  entry: RouteEntry;
  onChange: (model: string | null) => void;
}) {
  const { settings } = useProviderSettings({
    host: formatHostRef(host),
    providerId: entry.provider,
  });
  const stored = entry.model ?? null;
  const choices = modelChoices(reportedModels(settings.catalogs), stored);
  return (
    <Select.Root
      value={stored ?? TIER_MODEL}
      onValueChange={(next) => onChange(next === TIER_MODEL ? null : (next as string))}
    >
      <Select.Trigger aria-label={label} className="min-w-0 flex-1">
        <Select.Value>
          {stored
            ? (choices.find((choice) => choice.value === stored)?.label ?? stored)
            : "Tier's model"}
        </Select.Value>
      </Select.Trigger>
      <Select.Content width="trigger">
        <Select.Item value={TIER_MODEL}>Tier&apos;s model</Select.Item>
        {choices.map((choice) => (
          <Select.Item key={choice.value} value={choice.value}>
            {choice.label}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}
