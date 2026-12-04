import type { HostRef } from '@emdash/core/primitives/host/api';
import { ProjectAgentSettingsSection } from '../../browser/settings/project-agent-settings-section';

/**
 * The "Project Agents" section at the end of a project's settings page. Renders nothing
 * while the "Project Agents" app setting is off. `host` is the project's host, whose
 * providers supply the model lists.
 */
export function ProjectAgentProjectSettings({
  projectId,
  host,
}: {
  projectId: string;
  host: HostRef;
}) {
  return <ProjectAgentSettingsSection projectId={projectId} host={host} />;
}
