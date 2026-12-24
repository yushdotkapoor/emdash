import { randomUUID } from 'node:crypto';
import type { RuntimeBroker } from '@emdash/core/services/runtime-broker/api';
import type { Logger } from '@emdash/shared/logger';
import { resolveHeadlessAcpStartInput } from '@core/features/conversations/node/wire-controller';
import type { ProjectAgentService } from '@core/features/project-agent/api/node/project-agent-service';
import { connectProjectAgentTaskLifecycle } from '@core/features/project-agent/api/node/project-agent-task-handler';
import { createDesktopOrchestratorPorts } from '@core/features/project-agent/node/orchestrator/desktop-ports';
import { ProjectAgentOrchestrator } from '@core/features/project-agent/node/orchestrator/orchestrator';
import type { OrchestratorDeps } from '@core/features/project-agent/node/orchestrator/ports';
import type { ProjectAttachmentManager } from '@core/features/projects/api/node/project-attachment-manager';
import { projectEvents } from '@core/features/projects/api/node/project-events';
import { getProjectById, getProjects } from '@core/features/projects/node/operations/getProjects';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import type { TaskSessionLaunchContextResolver } from '@core/features/tasks/api/node/task-session-launch-context';
import type { WorkspaceIdentityService } from '@core/features/workspaces/api/node/workspace-identity-service';
import type { TelemetryService } from '@core/primitives/telemetry/api/telemetry';
import type { AppDb } from '@core/services/app-db/node/db';
import type { AppSettingsService } from '@core/services/settings/node';
import type { ProviderOverrideSettings } from '@core/services/settings/node/provider-settings-service';

export type BootProjectAgentOrchestratorOptions = {
  service: ProjectAgentService;
  appDb: AppDb;
  appSettings: Pick<AppSettingsService, 'get'>;
  taskService: TaskService;
  projects: ProjectAttachmentManager;
  runtimes: RuntimeBroker;
  workspaceIdentity: WorkspaceIdentityService;
  sessionLaunchContexts: TaskSessionLaunchContextResolver;
  providerSettings: ProviderOverrideSettings;
  telemetry: TelemetryService;
  logger: Logger;
  /** The models a provider last reported on a host, from the stored provider settings. */
  modelsOf: OrchestratorDeps['modelsOf'];
  /** Raises an app notification; the notification service starts after the orchestrator. */
  notify: OrchestratorDeps['notify'];
};

/**
 * Desktop composition of the Project Agent orchestrator: its ports on the real task,
 * conversation and project services. Headless sessions get their ACP input from the
 * conversations slice, the same way a renderer-started session does.
 */
export function bootProjectAgentOrchestrator(
  options: BootProjectAgentOrchestratorOptions
): ProjectAgentOrchestrator {
  const { appDb, logger } = options;
  const ports = createDesktopOrchestratorPorts({
    appDb,
    taskService: options.taskService,
    projects: options.projects,
    runtimes: options.runtimes,
    telemetry: options.telemetry,
    getProjectById: (projectId) => getProjectById(appDb, projectId),
    listProjects: () => getProjects(appDb),
    resolveAcpStartInput: (conversationId) =>
      resolveHeadlessAcpStartInput(conversationId, {
        db: appDb,
        workspaceIdentity: options.workspaceIdentity,
        sessionLaunchContexts: options.sessionLaunchContexts,
        getProviderEnv: async (providerId) =>
          (await options.providerSettings.getItem(providerId))?.env,
        logger,
      }),
    getAppBranchPrefix: async () => (await options.appSettings.get('project')).branchPrefix,
    settingsEnabled: async () => (await options.appSettings.get('projectAgents')).enabled,
    modelsOf: options.modelsOf,
    notify: options.notify,
  });
  const orchestrator = new ProjectAgentOrchestrator({
    ...ports,
    service: options.service,
    newId: randomUUID,
    now: Date.now,
    logger,
  });
  orchestrator.start();
  // Archive and delete of a Project Agent's task run as its cascade; a worker's task that
  // goes stops the workers on it.
  orchestrator.onDispose(connectProjectAgentTaskLifecycle(options.taskService, orchestrator));
  orchestrator.onDispose(
    projectEvents.on('project:created', (project) => {
      void orchestrator.onProjectCreated(project.id);
    })
  );
  return orchestrator;
}
