import type { HostRef } from '@emdash/core/primitives/host/api';
import type { ChannelCall, ToolsetId } from '@emdash/core/runtimes/agent-channel/api';
import type { HostRuntimesClient } from '@emdash/core/services/runtime-broker/api';
import type { Result } from '@emdash/shared';
import type { Logger } from '@emdash/shared/logger';
import type { GitBranchRef } from '@core/primitives/git/api';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import type { CreateTaskParams, DeleteTaskOptions } from '@core/primitives/tasks/api';
import type { PublishNotification } from '@core/services/notifications/api/schemas';
import type { ProjectAgentService } from '../../api/node/project-agent-service';
import type { ChannelLink } from './channel-link';

/** The agent-channel client of one host. */
export type ChannelClient = HostRuntimesClient['agentChannel'];

/** The part of a host's ACP client the orchestrator drives. */
export type AcpClient = Pick<
  HostRuntimesClient['acp'],
  | 'attach'
  | 'startSession'
  | 'sendPrompt'
  | 'cancelTurn'
  | 'terminate'
  | 'setOption'
  | 'loadHistory'
  | 'session'
>;

/**
 * What the orchestrator needs of a host: its agent channel, its ACP runtime, its saved chats,
 * and the usage readings of its providers.
 */
export type HostClient = {
  agentChannel: ChannelClient;
  acp: AcpClient;
  conversations: Pick<HostRuntimesClient['conversations'], 'patchConfig'>;
  providerUsage: HostRuntimesClient['providerUsage'];
};

export type AcpStartInput = Parameters<AcpClient['attach']>[0];

export type Failure = { message: string };

/** A typed error a tool call returns to the calling agent. */
export type ToolFailure = { code: string; message: string };
export type ToolResult<T = unknown> = Result<T, ToolFailure>;

export function toolFailure(code: string, message: string): ToolFailure {
  return { code, message };
}

export type ProjectInfo = {
  id: string;
  name: string;
  host: HostRef;
  /** The project's repository-root workspace; null while the project is not mounted. */
  repositoryWorkspaceId: string | null;
  /** The project's effective default branch; null when the repository has none yet. */
  baseRef: GitBranchRef | null;
  /** Effective branch prefix (project override, then app default); may be empty. */
  branchPrefix: string;
};

/** Who a registered conversation is: a Project Agent itself, or one of its workers. */
export type SessionIdentity = {
  projectAgentId: string;
  workerId: string | null;
  toolset: ToolsetId;
};

export type OrchestratorTaskType = 'project-agent' | 'agent-worker';

/**
 * Everything the orchestrator needs from the rest of the app, as narrow ports: the desktop
 * wires them to the task, conversation and project services (`desktop-ports.ts`); tests wire
 * them to `FakeHost`.
 */
export type OrchestratorDeps = {
  service: ProjectAgentService;
  tasks: {
    /** Creates a task of the given type, with its initial conversation when the config has one. */
    create(params: CreateTaskParams, type: OrchestratorTaskType): Promise<Result<void, Failure>>;
    /** Activates the task's workspace in main, which also keeps the task in memory. */
    provision(taskId: string): Promise<Result<void, Failure>>;
    /** True while the task exists and is not deleted. An archived task exists. */
    exists(taskId: string): Promise<boolean>;
    /** The workspace the task is attached to; null when the task is gone or has none. */
    workspaceOf(taskId: string): Promise<string | null>;
    /** The ref the task's branch was created from, as a reviewer should diff against. */
    baseRefOf(taskId: string): Promise<string | null>;
    /** The normal archive operation of one task. Throws on failure. */
    archive(projectId: string, taskId: string): Promise<void>;
    /**
     * The normal delete operation of one task. Resolves with the reason its worktree stayed
     * on the host, or null; throws when the task itself could not be deleted.
     */
    delete(projectId: string, taskId: string, options?: DeleteTaskOptions): Promise<string | null>;
  };
  conversations: {
    /**
     * The ACP start input of a conversation, built the one way the conversations slice
     * builds it for `acp.attach` and `acp.startSession`: provider env, task env and the
     * tool servers registered slices inject.
     */
    resolveStart(conversationId: string): Promise<Result<AcpStartInput, Failure>>;
    /** Files an existing conversation under another task. Its id and history stay. */
    moveToTask(conversationId: string, taskId: string): Promise<void>;
  };
  projects: {
    get(projectId: string): Promise<ProjectInfo | null>;
    /** Every project whose sessions run on the host. */
    listOnHost(host: HostRef): Promise<string[]>;
  };
  /** The runtime client of a host; fails while the host is unreachable. */
  clientFor(host: HostRef): Promise<Result<HostClient, Failure>>;
  /** The "Project Agents" app setting. */
  settingsEnabled(): Promise<boolean>;
  /**
   * The model ids of the provider's newest report on the host (another host's while it has
   * none), most capable first; empty before any report.
   */
  modelsOf(host: HostRef, providerId: string): Promise<string[]>;
  /** Raises an app notification for the user. */
  notify(notification: PublishNotification): void;
  newId: () => string;
  now: () => number;
  logger: Logger;
  /** How long a spawn waits for the session to report its model. Defaults to 5 s. */
  modelCheckTimeoutMs?: number;
  /** Overrides how long a held call of an unknown conversation is left for another emdash. */
  strangerGraceMs?: number;
  /** How long a prompt sent from an inbox may take to show as a running turn; for tests. */
  inboxSettleMs?: number;
};

export type ToolContext = {
  call: ChannelCall;
  projectAgent: ProjectAgent;
  /** The calling worker; null when the Project Agent itself made the call. */
  worker: Worker | null;
  /**
   * Runs `writes` and records the call as processed with `outcome` in one synchronous
   * transaction, so a redelivered call is answered from the record and never applied twice.
   * Returns false, running nothing, when the call was already processed.
   */
  commit(outcome: ToolResult, writes?: () => void): boolean;
};

export type ToolHandler = (ctx: ToolContext, input: never) => Promise<ToolResult>;
export type ToolHandlers = Record<string, ToolHandler>;

/** Types a handler by its tool's input; the channel validated the input against the schema. */
export function tool<Input>(
  handler: (ctx: ToolContext, input: Input) => Promise<ToolResult>
): ToolHandler {
  return handler as ToolHandler;
}

/** The attached, channel-capable host a project's sessions run on. */
export type TeamAccess = { project: ProjectInfo; client: HostClient; link: ChannelLink };

/** What the orchestrator's parts share: the ports, and the live access to a project's host. */
export type TeamRuntime = {
  deps: OrchestratorDeps;
  /** The live access to a project's host, or the typed reason there is none. */
  access(projectId: string): Promise<Result<TeamAccess, ToolFailure>>;
};

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}
