import { EmptyState } from '@emdash/ui/react/components';
import { Alert, Badge, Button, DropdownMenu, Switch } from '@emdash/ui/react/primitives';
import { ArrowDown, ArrowUp, EllipsisIcon, Pencil, Plus, Trash2 } from 'lucide-react';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import type { Rule } from '@core/primitives/project-agent/api/types';
import { ROLE_LABELS } from '../../api/browser/worker-display';
import { RULE_CATEGORY_LABELS } from './rule-modal';
import type { useRules } from './use-rules';

type RulesModel = ReturnType<typeof useRules>;

/**
 * The project's rules in the order workers receive them. Order is meaningful, so the list
 * is not searchable or sortable; rows move up and down from their menu.
 */
export function RulesList({ model }: { model: RulesModel }) {
  const openRuleModal = useOpenModal('projectAgentRuleModal');
  const openConfirm = useOpenModal('confirmActionModal');
  const { rules } = model;

  const addRule = () => {
    void openRuleModal({}).then((outcome) => {
      if (outcome.success) void model.createRule(outcome.data);
    });
  };
  const editRule = (rule: Rule) => {
    void openRuleModal({ initialRule: rule }).then((outcome) => {
      if (outcome.success) void model.updateRule(rule, outcome.data);
    });
  };
  const deleteRule = (rule: Rule) => {
    void openConfirm({
      title: 'Delete rule?',
      description: `"${rule.title}" will be removed. Workers already running keep the copy they were given.`,
      confirmLabel: 'Delete',
    }).then((outcome) => {
      if (outcome.success) void model.deleteRule(rule);
    });
  };

  return (
    <section aria-label="Rules" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <h3 className="text-sm font-medium">Rules</h3>
          <p className="text-xs text-foreground-muted">
            Given to each worker when it starts, in this order.
          </p>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={addRule}>
          <Plus aria-hidden className="size-3.5" />
          Add rule
        </Button>
      </div>
      {model.notice ? (
        <Alert.Root status="warning">
          <Alert.Description>{model.notice}</Alert.Description>
        </Alert.Root>
      ) : null}
      {rules.length === 0 && !model.isLoading ? (
        <EmptyState
          label="No rules"
          description="Add a rule to tell workers how to work in this project."
        />
      ) : (
        <ul className="flex flex-col rounded-md border border-border">
          {rules.map((rule, index) => (
            <li
              key={rule.id}
              data-rule-row
              aria-label={rule.title}
              className="flex items-center gap-3 border-b border-border px-3 py-2 last:border-b-0"
            >
              <Switch
                checked={rule.enabled}
                onCheckedChange={(enabled) => void model.updateRule(rule, { enabled })}
                aria-label={`Enable ${rule.title}`}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm">{rule.title}</span>
                  <Badge variant="outline">{RULE_CATEGORY_LABELS[rule.category]}</Badge>
                  {rule.origin === 'agent' ? <Badge>Proposed by an agent</Badge> : null}
                </div>
                <span className="line-clamp-1 text-xs text-foreground-muted">{rule.body}</span>
                <span className="truncate text-xs text-foreground-muted">
                  {rule.appliesToRoles.length > 0
                    ? rule.appliesToRoles.map((role) => ROLE_LABELS[role]).join(', ')
                    : 'No role'}
                  {rule.appliesWhen ? ` · when ${rule.appliesWhen}` : ''}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  icon
                  aria-label={`Edit ${rule.title}`}
                  onClick={() => editRule(rule)}
                >
                  <Pencil />
                </Button>
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        icon
                        aria-label={`Actions for ${rule.title}`}
                      />
                    }
                  >
                    <EllipsisIcon className="size-3.5" />
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    <DropdownMenu.Item
                      disabled={index === 0}
                      onClick={() => void model.moveRule(rule, -1)}
                    >
                      <ArrowUp />
                      Move up
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      disabled={index === rules.length - 1}
                      onClick={() => void model.moveRule(rule, 1)}
                    >
                      <ArrowDown />
                      Move down
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item variant="destructive" onClick={() => deleteRule(rule)}>
                      <Trash2 />
                      Delete…
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
