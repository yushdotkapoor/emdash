import { formatHostRef } from '@emdash/core/primitives/host/api';
import { Alert, Button, Dialog, Field, Input, Select } from '@emdash/ui/react/primitives';
import { useState } from 'react';
import { hostRefFromConnectionId } from '@core/features/agents/api/browser/client';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import { useProviderSettings } from '@core/features/conversations/api/browser/provider-preferences';
import { getProjectAgentClient } from '@core/features/project-agent/api/browser/client';
import { useProjectAgentTeam } from '@core/features/project-agent/api/browser/use-project-agent-team';
import type { HostSupport } from '@core/features/project-agent/api/contract';
import { getProjectSshConnectionId } from '@core/features/projects/api/browser/stores/project-selectors';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import { useModalController } from '@core/manifests/browser/modal-api';
import { agentSupportsAcp } from '@core/primitives/agents/api';
import { ConfirmButton } from '@core/primitives/keybindings/browser/confirm-button';
import { defineModal } from '@core/primitives/modals/react';
import { useCloseGuard } from '@core/primitives/modals/react/use-close-guard';
import { useNavigate } from '@core/primitives/navigation/browser/navigation-hooks';
import {
  permissionModeFor,
  PROJECT_AGENT_PROVIDER_IDS,
} from '@core/primitives/project-agent/api/tiers';
import type { ProjectAgent } from '@core/primitives/project-agent/api/types';
import { permissionModeChoices } from './provider-catalog';

const HOST_BLOCKED_REASON: Partial<Record<HostSupport, string>> = {
  'needs-update': 'Update the workspace server on this host to use Project Agents',
  offline: 'This project’s host is not connected',
};

const MAX_NAME_LENGTH = 120;

export function CreateProjectAgentModal({ projectId }: { projectId: string }) {
  const { complete, dismiss } = useModalController('createProjectAgentModal');
  const { navigate } = useNavigate();
  const team = useProjectAgentTeam(projectId);
  const connectionId = getProjectSshConnectionId(projectId);
  const host = hostRefFromConnectionId(connectionId);
  const { data: agents } = useAgents(host);

  const providers = PROJECT_AGENT_PROVIDER_IDS.flatMap((id) => {
    const agent = agents?.find((candidate) => candidate.id === id);
    return agent && agentSupportsAcp(agent.capabilities) ? [{ id, name: agent.name }] : [];
  });

  const [name, setName] = useState('');
  const [chosenProvider, setChosenProvider] = useState<string | null>(null);
  const [chosenMode, setChosenMode] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useCloseGuard(submitting);

  const provider = providers.find((p) => p.id === chosenProvider)?.id ?? providers[0]?.id ?? null;
  const { settings } = useProviderSettings(
    provider ? { host: formatHostRef(host), providerId: provider } : null
  );
  const modes = provider ? permissionModeChoices(provider, settings.catalogs) : [];
  const balancedMode = provider ? permissionModeFor('balanced', provider) : null;
  const mode =
    modes.find((m) => m.value === chosenMode)?.value ??
    modes.find((m) => m.value === balancedMode)?.value ??
    modes[0]?.value ??
    null;

  const blockedReason = team ? HOST_BLOCKED_REASON[team.hostSupport] : undefined;
  const trimmedName = name.trim();
  const canSubmit =
    !submitting && !blockedReason && trimmedName.length > 0 && provider !== null && mode !== null;

  const handleSubmit = async () => {
    if (!canSubmit || !provider || !mode) return;
    setSubmitting(true);
    setError(null);
    try {
      const client = await getProjectAgentClient();
      const result = await client.createProjectAgent({
        projectId,
        name: trimmedName,
        provider,
        mode,
      });
      if (!result.success) {
        setError(result.error.message);
        return;
      }
      complete(result.data);
      navigate(taskViewDef({ projectId, taskId: result.data.taskId }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Dialog.Header>
        <Dialog.Title>New Project Agent</Dialog.Title>
        <Dialog.Description>
          A Project Agent takes a goal, spawns workers for it and reports back with their evidence.
        </Dialog.Description>
      </Dialog.Header>
      <Dialog.Body className="gap-4 pt-0">
        {blockedReason ? (
          <Alert.Root status="warning">
            <Alert.Description>{blockedReason}</Alert.Description>
          </Alert.Root>
        ) : null}
        <Field.Group>
          <Field.Root>
            <Field.Label>Name</Field.Label>
            <Input
              data-autofocus
              value={name}
              maxLength={MAX_NAME_LENGTH}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleSubmit();
              }}
              placeholder="Release manager"
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>Provider</Field.Label>
            <Select.Root
              value={provider}
              onValueChange={(next) => {
                setChosenProvider(next);
                setChosenMode(null);
              }}
              disabled={providers.length === 0}
            >
              <Select.Trigger aria-label="Provider" className="w-full">
                <Select.Value>
                  {providers.find((p) => p.id === provider)?.name ?? 'No chat provider available'}
                </Select.Value>
              </Select.Trigger>
              <Select.Content width="trigger">
                {providers.map((p) => (
                  <Select.Item key={p.id} value={p.id}>
                    {p.name}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            {agents && providers.length === 0 ? (
              <Field.Description>
                Project Agents run on Claude Code, Codex or Pi in chat mode. Install one on this
                host.
              </Field.Description>
            ) : null}
          </Field.Root>
          <Field.Root>
            <Field.Label>Permission mode</Field.Label>
            <Select.Root
              value={mode}
              onValueChange={(next) => setChosenMode(next)}
              disabled={modes.length === 0}
            >
              <Select.Trigger aria-label="Permission mode" className="w-full">
                <Select.Value>{modes.find((m) => m.value === mode)?.label ?? '—'}</Select.Value>
              </Select.Trigger>
              <Select.Content width="trigger">
                {modes.map((m) => (
                  <Select.Item key={m.value} value={m.value}>
                    {m.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            <Field.Description>
              Applies to the Project Agent’s own session. Workers follow the project’s autonomy
              setting.
            </Field.Description>
          </Field.Root>
        </Field.Group>
        {error ? (
          <Alert.Root status="destructive">
            <Alert.Description>{error}</Alert.Description>
          </Alert.Root>
        ) : null}
      </Dialog.Body>
      <Dialog.Footer>
        <Button variant="secondary" onClick={dismiss} disabled={submitting}>
          Cancel
        </Button>
        <ConfirmButton variant="primary" onClick={() => void handleSubmit()} disabled={!canSubmit}>
          Create Project Agent
        </ConfirmButton>
      </Dialog.Footer>
    </>
  );
}

export const createProjectAgentModal = defineModal<ProjectAgent>()({
  id: 'createProjectAgentModal',
  component: CreateProjectAgentModal,
  size: 'sm',
});
