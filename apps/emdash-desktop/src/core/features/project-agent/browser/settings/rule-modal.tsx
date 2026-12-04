import {
  Button,
  Checkbox,
  Dialog,
  Field,
  Input,
  Select,
  Textarea,
} from '@emdash/ui/react/primitives';
import { useState } from 'react';
import { useModalController } from '@core/manifests/browser/modal-api';
import { ConfirmButton } from '@core/primitives/keybindings/browser/confirm-button';
import { defineModal } from '@core/primitives/modals/react';
import type {
  Rule,
  RuleCategory,
  RuleDraft,
  WorkerRole,
} from '@core/primitives/project-agent/api/types';
import { ROLE_LABELS } from '../../api/browser/worker-display';

export const RULE_CATEGORY_LABELS: Record<RuleCategory, string> = {
  'pre-commit': 'Before committing',
  'review-before-push': 'Review before pushing',
  general: 'General',
};

const CATEGORIES = Object.keys(RULE_CATEGORY_LABELS) as RuleCategory[];
const ROLES = Object.keys(ROLE_LABELS) as WorkerRole[];
const MAX_TITLE_LENGTH = 200;

type RuleModalArgs = { initialRule?: Rule };

export function RuleModal({ initialRule }: RuleModalArgs) {
  const { complete, dismiss } = useModalController('projectAgentRuleModal');
  const [title, setTitle] = useState(initialRule?.title ?? '');
  const [body, setBody] = useState(initialRule?.body ?? '');
  const [category, setCategory] = useState<RuleCategory>(initialRule?.category ?? 'general');
  const [roles, setRoles] = useState<WorkerRole[]>(initialRule?.appliesToRoles ?? ROLES);
  const [appliesWhen, setAppliesWhen] = useState(initialRule?.appliesWhen ?? '');

  // A rule reaches only the roles it names, so one with no role would never apply.
  const canSave = title.trim().length > 0 && body.trim().length > 0 && roles.length > 0;
  const save = () => {
    if (!canSave) return;
    const draft: RuleDraft = {
      title: title.trim(),
      body: body.trim(),
      category,
      appliesToRoles: ROLES.filter((role) => roles.includes(role)),
      appliesWhen: appliesWhen.trim() ? appliesWhen.trim() : null,
    };
    complete(draft);
  };

  return (
    <>
      <Dialog.Header>
        <Dialog.Title>{initialRule ? 'Edit rule' : 'New rule'}</Dialog.Title>
      </Dialog.Header>
      <Dialog.Body className="gap-4 pt-0">
        <Field.Group>
          <Field.Root>
            <Field.Label>Title</Field.Label>
            <Input
              data-autofocus
              value={title}
              maxLength={MAX_TITLE_LENGTH}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Run checks before committing"
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>Rule</Field.Label>
            <Textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="What every worker this applies to must do."
              className="max-h-[40dvh] min-h-40 resize-y overflow-y-auto"
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>Category</Field.Label>
            <Select.Root
              value={category}
              onValueChange={(next) => setCategory(next as RuleCategory)}
            >
              <Select.Trigger aria-label="Category" className="w-full">
                <Select.Value>{RULE_CATEGORY_LABELS[category]}</Select.Value>
              </Select.Trigger>
              <Select.Content width="trigger">
                {CATEGORIES.map((value) => (
                  <Select.Item key={value} value={value}>
                    {RULE_CATEGORY_LABELS[value]}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </Field.Root>
          <Field.Root>
            <Field.Label>Applies to</Field.Label>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {ROLES.map((role) => (
                <label key={role} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={roles.includes(role)}
                    onCheckedChange={(value) =>
                      setRoles((current) =>
                        value ? [...current, role] : current.filter((item) => item !== role)
                      )
                    }
                  />
                  {ROLE_LABELS[role]}
                </label>
              ))}
            </div>
            <Field.Description>Workers in the ticked roles are given this rule.</Field.Description>
          </Field.Root>
          <Field.Root>
            <Field.Label>Applies when</Field.Label>
            <Input
              value={appliesWhen}
              onChange={(event) => setAppliesWhen(event.target.value)}
              placeholder="Optional, e.g. the change touches the database"
            />
          </Field.Root>
        </Field.Group>
      </Dialog.Body>
      <Dialog.Footer>
        <Button variant="secondary" onClick={dismiss}>
          Cancel
        </Button>
        <ConfirmButton variant="primary" onClick={save} disabled={!canSave}>
          Save
        </ConfirmButton>
      </Dialog.Footer>
    </>
  );
}

export const projectAgentRuleModal = defineModal<RuleDraft>()({
  id: 'projectAgentRuleModal',
  component: RuleModal,
  size: 'lg',
});
