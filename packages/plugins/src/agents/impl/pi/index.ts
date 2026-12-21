import {
  definePlugin,
  registerPluginBehavior,
} from '@emdash/core/services/agent-plugins/api/plugins';
import {
  buildStandardCommand,
  createFileDropPlugin,
  envConfigRoot,
  npmDependency,
} from '@emdash/core/services/agent-plugins/api/plugins/helpers';
import { connectStdioAcp } from '../../helpers/acp-stdio';
import { resolveAdapterAsset } from '../../helpers/adapter-assets';
import { createPiAcpRewriter, enrichPiUpdate, isPiSessionNotFound } from './acp-updates';
import { piAdapter } from './adapter';
import { PI_EXTENSION_CONTENT } from './plugin-file';

const PI_EXTENSION_PATH = 'extensions/emdash-hook.ts';
import { icon } from './icon';

export const plugin = definePlugin(
  {
    id: 'pi',
    name: 'Pi',
    description:
      'Minimal terminal coding agent with multi-provider model support and extensible custom tools.',
    websiteUrl: 'https://github.com/earendil-works/pi/tree/main/packages/coding-agent',
  },
  {
    acp: {
      kind: 'supported',
    },
    hooks: {
      kind: 'plugin',
      scope: 'global',
      supportedEvents: ['session', 'stop'],
    },
    hostDependency: npmDependency({
      id: 'pi',
      package: '@earendil-works/pi-coding-agent',
      installFlags: '--ignore-scripts',
    }),
    plugins: {
      kind: 'file-drop',
      scope: 'global',
    },
    prompt: {
      kind: 'argv',
      flag: '',
    },
    sessions: {
      kind: 'resumable',
    },
  },
  { icon }
);

export const provider = registerPluginBehavior(plugin, {
  acp: {
    buildSpawn: (ctx) => ({
      command: process.execPath,
      args: [resolveAdapterAsset(piAdapter)],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        PI_ACP_PI_COMMAND: ctx.cli,
        // The check runs `npm view` before every new chat opens; Emdash reports CLI updates itself.
        PI_SKIP_VERSION_CHECK: '1',
      },
    }),
    connect: (io, toClient) => connectStdioAcp(io, toClient, createPiAcpRewriter()),
    enrich: enrichPiUpdate,
    isSessionNotFound: isPiSessionNotFound,
  },
  prompt: {
    buildCommand: (ctx) =>
      buildStandardCommand(ctx, {
        initialPromptFlag: '',
        resumeFlag: '--session',
        sessionIdFlag: '--session',
        sessionIdOnResumeOnly: true,
      }),
  },
  plugins: createFileDropPlugin({
    resolveConfigRoot: envConfigRoot('PI_CODING_AGENT_DIR', '.pi/agent'),
    relativePath: PI_EXTENSION_PATH,
    content: PI_EXTENSION_CONTENT,
  }),
});
