import { DropdownMenu, toast } from '@emdash/ui/react/primitives';
import { Ellipsis, RotateCw } from 'lucide-react';
import { getProjectAgentClient } from '@core/features/project-agent/api/browser/client';
import { useOpenModal } from '@core/manifests/browser/modal-api';

type RestartTarget =
  | { kind: 'project-agent'; id: string; name: string }
  | { kind: 'worker'; id: string; name: string };

/**
 * The three-dot menu of a Project Agent row or a worker row in the sidebar. Restarting ends
 * the session and starts it again from its saved conversation, after a confirmation.
 */
export function AgentRowMenu({ target }: { target: RestartTarget }) {
  const openConfirm = useOpenModal('confirmActionModal');
  const isAgent = target.kind === 'project-agent';
  const label = isAgent ? 'Restart Project Agent' : 'Restart worker';

  const restart = async () => {
    const outcome = await openConfirm({
      title: `${label}?`,
      description: isAgent
        ? `"${target.name}" will be interrupted and its session started again. Its conversation is kept and its workers are left as they are.`
        : `"${target.name}" will be interrupted and its session started again. Its conversation and files are kept, and it is told to carry on.`,
      confirmLabel: 'Restart',
    });
    if (!outcome.success) return;
    try {
      const client = await getProjectAgentClient();
      const result = isAgent
        ? await client.restartProjectAgent({ projectAgentId: target.id })
        : await client.restartWorker({ workerId: target.id });
      if (result.success) toast.success(`Restarted "${target.name}"`);
      else toast.error('Could not restart', { description: result.error.message });
    } catch (error) {
      toast.error('Could not restart', {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        render={
          <button
            type="button"
            data-agent-row-menu={target.kind}
            aria-label={`Actions for ${target.name}`}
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
        <DropdownMenu.Item onClick={() => void restart()}>
          <RotateCw aria-hidden className="size-3.5" />
          {label}
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
