import { TOOLSETS } from '@emdash/core/runtimes/agent-channel/api';
import { err } from '@emdash/shared';
import { toolFailure, type ToolHandler, type ToolHandlers } from './ports';

/** Every tool name either toolset offers. */
export function allToolNames(): string[] {
  return [
    ...new Set([...TOOLSETS.manager, ...TOOLSETS.worker].map((definition) => definition.name)),
  ];
}

const MANAGER_TOOLS = new Set(TOOLSETS.manager.map((definition) => definition.name));
const WORKER_TOOLS = new Set(TOOLSETS.worker.map((definition) => definition.name));

const notImplemented: ToolHandler = async (ctx) =>
  err(toolFailure('not-implemented', `The tool ${ctx.call.tool} is not available yet.`));

/** Refuses a tool that is not in the caller's toolset, whatever the channel let through. */
function forToolset(name: string, handler: ToolHandler): ToolHandler {
  return async (ctx, input) => {
    const offered = ctx.worker ? WORKER_TOOLS : MANAGER_TOOLS;
    if (!offered.has(name)) {
      return err(
        toolFailure(
          'not-allowed',
          ctx.worker ? `Only a Project Agent can call ${name}.` : `Only a worker can call ${name}.`
        )
      );
    }
    return handler(ctx, input);
  };
}

/**
 * The handler table the channel link dispatches to: one entry per tool name of either
 * toolset. Input reaches a handler already validated against the tool's schema by the channel.
 */
export function createToolHandlers(implemented: ToolHandlers = {}): ToolHandlers {
  const handlers: ToolHandlers = {};
  for (const name of allToolNames()) {
    handlers[name] = forToolset(name, implemented[name] ?? notImplemented);
  }
  return handlers;
}
