/**
 * Recognises a permission request for a tool of a server the host injected into the session
 * and marked trusted. This is the only case in which the runtime answers a permission request
 * itself; every other request stays pending for the user.
 *
 * The match rests on provenance the adapter reports, never on anything a model, a tool server
 * or a provider configuration can choose: `claude-agent-acp` attaches
 * `_meta.claudeCode.mcpServer = { name, source }` to the tool call, where `source` says where
 * the server definition came from. Servers passed in `session/new` / `session/load` read
 * `dynamic`, and the runtime builds that whole list itself (an injected server replaces a
 * provider-configured one of the same name), so within `dynamic` a name identifies one server.
 * Titles, tool-name prefixes (`mcp__<server>__<tool>`) and `rawInput` are never consulted.
 *
 * Adapters that report no such provenance (Codex) never match. Findings and payloads:
 * `packages/core/src/runtimes/agent-channel/README.md`.
 */
export function isTrustedInjectedToolCall(
  toolCall: unknown,
  trustedNames: ReadonlySet<string>
): boolean {
  if (trustedNames.size === 0) return false;
  const server = ownRecord(ownRecord(ownRecord(toolCall, '_meta'), 'claudeCode'), 'mcpServer');
  if (!server) return false;
  const name = ownValue(server, 'name');
  return (
    ownValue(server, 'source') === 'dynamic' && typeof name === 'string' && trustedNames.has(name)
  );
}

/**
 * The option to select for a trusted call: allow this one call. A request that offers no
 * `allow_once` option is not answered; "always allow" is never chosen on the user's behalf.
 */
export function pickAllowOnce(
  options: readonly { optionId: string; kind: string }[]
): string | null {
  return options.find((option) => option.kind === 'allow_once')?.optionId ?? null;
}

function ownValue(value: object, key: string): unknown {
  return Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}

function ownRecord(value: unknown, key: string): object | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const child = ownValue(value, key);
  return typeof child === 'object' && child !== null && !Array.isArray(child) ? child : null;
}
