import { Button } from '@emdash/ui/react/primitives';
import { Bot } from 'lucide-react';
import { useProjectAgentsEnabled } from '@core/features/project-agent/api/browser/use-project-agents-enabled';
import { useOpenModal } from '@core/manifests/browser/modal-api';

/**
 * The Project Agent surfaces other slices mount. Each one renders nothing while the
 * "Project Agents" app setting is off (spec 5.15), so hosts mount them unconditionally.
 */

/** "New Project Agent" for the project view header. */
export function ProjectAgentCreateButton({ projectId }: { projectId: string }) {
  const enabled = useProjectAgentsEnabled();
  const openCreate = useOpenModal('createProjectAgentModal');
  if (!enabled) return null;
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      aria-label="New Project Agent"
      onClick={() => void openCreate({ projectId })}
    >
      <Bot aria-hidden className="size-3.5" />
      New Project Agent
    </Button>
  );
}
