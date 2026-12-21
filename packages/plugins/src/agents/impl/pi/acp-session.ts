import type {
  RequestPermissionRequest,
  SessionConfigOption,
  SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk';
import type {
  AcpAgentApi,
  AcpClientFactory,
  AcpProcessIo,
} from '@emdash/core/services/agent-plugins/api/plugins';
import { connectStdioAcp } from '../../helpers/acp-stdio';
import { createPiAcpRewriter } from './acp-updates';
import { PERMISSION_TITLE } from './session-extension';

const MODE_ID = 'mode';
/** Pi itself never asks, so that stays the mode of a chat nobody set otherwise. */
const DEFAULT_MODE = 'full';
const MODES = [
  { value: 'full', name: 'Act without asking', description: 'Runs every command and edit' },
  { value: 'ask', name: 'Ask before acting', description: 'Asks before commands and edits' },
];

type ToolCall = RequestPermissionRequest['toolCall'];

/** What the extension wants to do, from its dialog; undefined for any other dialog. */
function requestedAction(toolCall: ToolCall): ToolCall | undefined {
  if (toolCall.title !== PERMISSION_TITLE) return undefined;
  const { message } = toolCall.rawInput as { message: string };
  const { toolCallId, toolName, input } = JSON.parse(message) as {
    toolCallId: string;
    toolName: string;
    input: { command?: string; path?: string };
  };
  const command = toolName === 'bash' ? input.command : undefined;
  return {
    toolCallId,
    title: command ?? `${toolName} ${input.path ?? JSON.stringify(input).slice(0, 300)}`,
    kind: command === undefined ? 'other' : 'execute',
    rawInput: input,
  };
}

/**
 * Connects to pi-acp and gives its sessions the permission mode Pi lacks: the extension asks
 * about every action, and here the question is answered or passed on to the user.
 */
export function connectPi(io: AcpProcessIo, toClient: AcpClientFactory): AcpAgentApi {
  const modes = new Map<string, string>();
  const reported = new Map<string, SessionConfigOption[]>();

  const withMode = (sessionId: string, options: SessionConfigOption[]): SessionConfigOption[] => {
    reported.set(sessionId, options);
    const currentValue = modes.get(sessionId) ?? DEFAULT_MODE;
    const mode = { id: MODE_ID, name: 'Permissions', category: 'mode', currentValue } as const;
    return [...options, { ...mode, type: 'select', options: MODES }];
  };

  const agent = connectStdioAcp(
    io,
    (connection) => {
      const client = toClient(connection);
      return {
        ...client,
        sessionUpdate: (params) => {
          const { sessionId, update } = params;
          if (update.sessionUpdate !== 'config_option_update') return client.sessionUpdate(params);
          const configOptions = withMode(sessionId, update.configOptions);
          return client.sessionUpdate({ ...params, update: { ...update, configOptions } });
        },
        requestPermission: async (params) => {
          const toolCall = requestedAction(params.toolCall);
          if (!toolCall) return client.requestPermission(params);
          const allow = params.options.find((option) => option.kind === 'allow_once');
          if (modes.get(params.sessionId) !== 'ask' && allow)
            return { outcome: { outcome: 'selected', optionId: allow.optionId } };
          return client.requestPermission({ ...params, toolCall });
        },
      };
    },
    createPiAcpRewriter()
  );

  return {
    get signal() {
      return agent.signal;
    },
    initialize: (params) => agent.initialize(params),
    prompt: (params) => agent.prompt(params),
    cancel: (params) => agent.cancel(params),
    async newSession(params) {
      const response = await agent.newSession(params);
      const { sessionId, configOptions } = response;
      return { ...response, configOptions: withMode(sessionId, configOptions ?? []) };
    },
    async loadSession(params) {
      const response = await agent.loadSession!(params);
      return {
        ...response,
        configOptions: withMode(params.sessionId, response.configOptions ?? []),
      };
    },
    async setSessionConfigOption(params): Promise<SetSessionConfigOptionResponse> {
      const { sessionId, configId, value } = params;
      if (configId === MODE_ID) {
        if (!MODES.some((mode) => mode.value === value))
          throw new Error(`Unknown permission mode: ${String(value)}`);
        modes.set(sessionId, value as string);
        return { configOptions: withMode(sessionId, reported.get(sessionId) ?? []) };
      }
      const { configOptions } = await agent.setSessionConfigOption!(params);
      return { configOptions: withMode(sessionId, configOptions) };
    },
    async closeSession(params) {
      modes.delete(params.sessionId);
      reported.delete(params.sessionId);
      return agent.closeSession?.(params);
    },
  };
}
