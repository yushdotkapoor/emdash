import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Sync check for the fork. The Project Agent feature lives in its own folders and reaches the
 * rest of the app through a few lines added to upstream files. An upstream merge can drop one of
 * those lines without a conflict; each assertion here names one hook so the loss is caught by
 * `pnpm run test:project-agent`. The hooks are listed in agents/integrations/project-agent/README.md.
 */
const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../../../..');
const read = (path: string) => readFileSync(resolve(repoRoot, path), 'utf8');
const desktop = 'apps/emdash-desktop/src';
const core = 'packages/core/src';
const server = 'apps/workspace-server/src';

const hooks: Array<[what: string, file: string, needle: string | RegExp]> = [
  [
    'the wire contract is mounted',
    `${desktop}/core/manifests/shared/domain-contracts.ts`,
    '[projectAgentDomain]: projectAgentContract',
  ],
  [
    'the wire controller is registered',
    `${desktop}/core/manifests/node/controllers.ts`,
    'createProjectAgentWireController(',
  ],
  [
    'the app setting is contributed',
    `${desktop}/core/manifests/shared/settings-contributions.ts`,
    'projectAgents: projectAgentsSettingsContribution',
  ],
  [
    'the modals are contributed',
    `${desktop}/core/manifests/browser/browser-contributions.ts`,
    'projectAgentBrowserContributions.modalDefs',
  ],
  [
    'the service is booted',
    `${desktop}/main/bootstrap/boot/phases/services.ts`,
    'bootProjectAgentService(',
  ],
  [
    'the orchestrator is booted',
    `${desktop}/main/bootstrap/boot/phases/services.ts`,
    'bootProjectAgentOrchestrator(',
  ],
  [
    'the orchestrator notifies the user through the notification service',
    `${desktop}/main/bootstrap/boot/phases/services.ts`,
    'notify: (notification) => notificationService.publish(notification)',
  ],
  [
    'the orchestrator follows host attach and detach',
    `${desktop}/main/bootstrap/boot/phases/gateway.ts`,
    'services.projectAgentOrchestrator.attachHost(host)',
  ],
  [
    'the service reaches the controllers',
    `${desktop}/main/bootstrap/boot/wiring.ts`,
    'projectAgent: services.projectAgent',
  ],
  [
    'the stored install URL upgrade runs at boot',
    `${desktop}/main/bootstrap/boot/phases/infrastructure.ts`,
    'upgradeStoredInstallBaseUrl(',
  ],
  [
    'the desktop runs the agent channel worker',
    `${desktop}/main/gateway/desktop-workers.ts`,
    'agentChannelWorkerSpec',
  ],
  [
    'the workspace server runs the agent channel worker',
    `${server}/gateway/workspace-workers.ts`,
    'agentChannelWorkerSpec',
  ],
  [
    'the workspace server bundles the agent channel worker',
    `${server}/gateway/worker-manifest.ts`,
    '[agentChannelWorker.id]',
  ],
  [
    'the host runtimes expose the agent channel',
    `${core}/services/runtime-broker/api/contract.ts`,
    'agentChannel: agentChannelContract',
  ],
  [
    'a session start accepts injected tool servers',
    `${core}/runtimes/acp/api/schemas.ts`,
    'mcpServers: z.array(injectedMcpServerSchema).optional()',
  ],
  [
    'injected tool servers are merged into the session',
    `${core}/runtimes/acp/node/runtime/session-materializer.ts`,
    'mergeInjectedMcpServers(',
  ],
  [
    'trusted tool calls are auto-allowed',
    `${core}/runtimes/acp/node/runtime/session-manager.ts`,
    'isTrustedInjectedToolCall(params.toolCall, trusted)',
  ],
  [
    'chat sessions consult the injected server providers',
    `${desktop}/core/features/conversations/node/wire-controller.ts`,
    'sessionMcpServerProviders.resolve(',
  ],
  [
    'headless sessions build their input on the same path',
    `${desktop}/core/features/conversations/node/wire-controller.ts`,
    'export async function resolveHeadlessAcpStartInput(',
  ],
  [
    'tasks can be intercepted on archive and delete',
    `${desktop}/core/features/tasks/api/node/task-service.ts`,
    'setTaskLifecycleInterceptor(',
  ],
  [
    'the task type union has both agent types',
    `${desktop}/core/primitives/tasks/api/tasks.ts`,
    /'project-agent'[\s\S]{0,40}'agent-worker'/,
  ],
  [
    'sidebar task rows show their agents',
    `${desktop}/core/features/workbench/browser/sidebar/task-item.tsx`,
    '<StackedAgentLogos stats={taskConversationStats(task)} />',
  ],
  [
    'worker tasks are not sidebar rows',
    `${desktop}/core/features/workbench/browser/sidebar/sidebar-store.ts`,
    "task.data.type !== 'agent-worker'",
  ],
  [
    'the feature has its switch in the settings',
    `${desktop}/core/features/settings/browser/pages/general-settings-page.tsx`,
    '<ProjectAgentsSettingsRow />',
  ],
  [
    'chat is the default transport',
    `${desktop}/core/features/conversations/contributions/settings.ts`,
    "defaults: 'acp' as const",
  ],
  [
    'the chat composer consults the emdash slash commands',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-panel.tsx`,
    'const localSlash = useLocalSlashCommands(store, promptLibrary);',
  ],
  [
    'a local or unknown slash command is not sent to the agent',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-panel.tsx`,
    'if (localSlash.interceptSubmit(value)) return;',
  ],
  [
    'the slash menu lists the emdash commands',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-panel.tsx`,
    'localSlash.withLocalItems([...commands, ...prompts], query)',
  ],
  [
    'a picked emdash command runs',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-panel.tsx`,
    'onCommand={localSlash.onCommand}',
  ],
  [
    'the unknown command hint is shown by the composer',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-panel.tsx`,
    '<UnknownSlashCommandHint word={localSlash.unknownCommand} />',
  ],
  [
    'the chat store creates its item mapping',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-store.ts`,
    'this._itemMapping = createChatItemMapping(this);',
  ],
  [
    'both history loads pass their page through the item mappers',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-store.ts`,
    // Each page also gets the turns of the chats it continues (provider switch).
    /this\._itemMapping\.page\(\s*this\._withEarlierTurns\(history\.data\)\s*\)[\s\S]+this\._itemMapping\.page\(\s*this\._withEarlierTurns\(history\.data\)\s*\)/,
  ],
  [
    'the live session passes its active turn through the item mappers',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-store.ts`,
    'sessionState: this._itemMapping.source(asValueSource(session.sessionState)),',
  ],
  [
    'the chat store stops mapping when it is disposed',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-store.ts`,
    'this._itemMapping.dispose();',
  ],
  [
    'event card buttons reach the registered handlers',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-panel.tsx`,
    'onEventAction: (arg) => runChatEventAction(store, arg),',
  ],
  [
    'the chat error colour follows the app theme, light and dark',
    `${desktop}/renderer/index.css`,
    /--chat-fg-error: var\(--foreground-destructive\);[\s\S]+--chat-fg-error: var\(--foreground-destructive\);/,
  ],
  [
    'the slice registers its chat cards',
    `${desktop}/core/features/project-agent/contributions/browser.ts`,
    'registerProjectAgentChat();',
  ],
  [
    'the slice registers /team and /plan',
    `${desktop}/core/features/project-agent/contributions/browser.ts`,
    'registerProjectAgentSlashCommands();',
  ],
  [
    'the usage slice registers /usage',
    `${desktop}/core/features/usage/contributions/settings-page.ts`,
    "import './slash-commands';",
  ],
  [
    'the daemon is downloaded from the fork',
    `${desktop}/core/services/hosts/node/settings.ts`,
    '?? FORK_BASE_URL',
  ],
  [
    'the chat composer shows the mic',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-panel.tsx`,
    '<ChatDictation chat={store} />',
  ],
  [
    'the prompt editor opens live text for the mic',
    'packages/ui/src/react/components/prompt-editor/prompt-editor-model.ts',
    'openLiveText(onEnd: () => void): LiveText {',
  ],
  [
    'sending or replacing the draft ends live text',
    'packages/ui/src/react/components/prompt-editor/prompt-editor-model.ts',
    /clear\(\): void \{\n\s+this\.liveText\?\.end\(\);/,
  ],
  [
    'the dictation contract is mounted',
    `${desktop}/core/manifests/shared/domain-contracts.ts`,
    '[dictationDomain]: dictationContract,',
  ],
  [
    'the dictation controller is registered',
    `${desktop}/core/manifests/node/controllers.ts`,
    'createDictationWireController({ service: dictation, micKey })',
  ],
  [
    'the dictation service boots',
    `${desktop}/main/bootstrap/boot/phases/services.ts`,
    'const dictationService = createDictationService({',
  ],
  [
    'the mic key is bound on macOS',
    `${desktop}/main/bootstrap/boot/phases/services.ts`,
    'bindMicKey({ app, run: runLocalCommand, logger: log })',
  ],
  [
    'the mic key reaches the controllers',
    `${desktop}/main/bootstrap/boot/wiring.ts`,
    'micKey: services.micKey',
  ],
  [
    'the dictation service reaches the controllers',
    `${desktop}/main/bootstrap/boot/wiring.ts`,
    'dictation: services.dictation,',
  ],
  [
    'the PATH lookup is exported for whisper-server',
    `${desktop}/main/core/utils/exec.ts`,
    'export function findExecutableOnPath(',
  ],
  [
    'the dictation shortcut is in the command catalog',
    `${desktop}/core/manifests/shared/command-catalog.ts`,
    '...DICTATION_COMMAND_DEFS,',
  ],
  [
    'the dictation scope is in the scope catalog',
    `${desktop}/core/manifests/browser/scope-catalog.ts`,
    '  dictationScope,',
  ],
  [
    'the provider switch offers the models the other provider reported',
    `${desktop}/core/features/conversations/browser/acp/acp-chat-panel.tsx`,
    'useChatModels(targetProvider, host)',
  ],
  [
    'the terminal model picker reads the shared model list',
    `${desktop}/core/features/tasks/contributions/browser/task-config/initial-conversation-section.tsx`,
    'useTerminalModels(',
  ],
  [
    'the built-in model list lint rule is registered',
    'tooling/oxlint/index.js',
    "'no-static-model-catalog': noStaticModelCatalogRule,",
  ],
  [
    'the built-in model list lint rule is on for renderer code',
    '.oxlintrc.json',
    '"emdash/no-static-model-catalog": "error"',
  ],
  [
    'agent messages can be rewritten before they are validated',
    'packages/plugins/src/agents/helpers/acp-stdio.ts',
    'const message = rewrite(received);',
  ],
  [
    'the Pi chat adapter is bundled',
    'packages/plugins/src/agents/adapter-manifest.ts',
    'piAdapter, piSessionExtension]',
  ],
  [
    'chats are not named after the brief',
    `${desktop}/main/core/acp/session-title-action.ts`,
    "startsWith('[emdash-event ')",
  ],
  [
    'agents get the extra certificates of the login shell',
    'packages/core/src/primitives/agent-env/api/index.ts',
    "'NODE_EXTRA_CA_CERTS'",
  ],
  ['Pi has a chat mode', 'packages/plugins/src/agents/impl/pi/index.ts', 'connect: connectPi,'],
  [
    'pi-acp is patched to give Pi the worker tools',
    'package.json',
    '"pi-acp@0.0.36": "patches/pi-acp@0.0.36.patch"',
  ],
];

describe('project agent seams', () => {
  it.each(hooks)('%s', (_what, file, needle) => {
    const source = read(file);
    if (typeof needle === 'string') expect(source).toContain(needle);
    else expect(source).toMatch(needle);
  });

  it('adds nothing to the app database migrations', () => {
    const dir = resolve(repoRoot, 'apps/emdash-desktop/drizzle');
    const offenders = readdirSync(dir)
      .filter((name) => name.endsWith('.sql'))
      .filter((name) =>
        /project_agent|agent_worker/.test(readFileSync(resolve(dir, name), 'utf8'))
      );
    expect(offenders).toEqual([]);
  });
});
