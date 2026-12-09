import {
  providerDisplayName,
  switchChatProvider,
  teamSwitchFor,
} from '@core/features/conversations/api/browser/provider-switch';
import { getTaskComposition } from '@core/features/workbench/api/browser/task-composition-selectors';
import { openModal } from '@core/manifests/browser/modal-api';

/**
 * Continues a chat on another provider once the user says yes: the new chat opens in its
 * place, with the turns so far. A chat that leads a team can take its workers along.
 */
export async function confirmProviderSwitch(
  target: { projectId: string; taskId: string; conversationId: string; fromProvider: string },
  provider: string,
  model: string,
  modelName: string
): Promise<void> {
  const name = providerDisplayName(provider);
  const team = teamSwitchFor({ ...target, toProvider: provider });
  const outcome = await openModal('confirmActionModal', {
    title: `Continue on ${name}?`,
    description: `This chat continues on ${name} (${modelName}), with its turns so far. Its ${providerDisplayName(target.fromProvider)} session ends.`,
    confirmLabel: `Continue on ${name}`,
    variant: 'default',
    ...(team
      ? {
          checkbox: {
            label: `Also move its ${team.count} worker${team.count === 1 ? '' : 's'} at work`,
            defaultChecked: true,
          },
        }
      : {}),
  });
  if (!outcome.success) return;
  const next =
    team && outcome.data?.checked
      ? await team.run(model)
      : await switchChatProvider(target, provider, model);
  if (!next) return;
  getTaskComposition(target.projectId, target.taskId)?.paneLayout.open(
    'acp-chat',
    { conversationId: next },
    { preview: false }
  );
}
