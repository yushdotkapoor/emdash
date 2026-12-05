/** The structured chat a local slash command is offered in and run for. */
export type LocalSlashCommandContext = {
  conversationId: string;
  taskId: string;
  projectId: string;
  providerId: string;
};

/**
 * A slash command emdash itself defines. It runs in the renderer and sends nothing to the
 * agent. `name` has no leading slash and uses letters, digits, `-`, `_` and `:` only.
 */
export type LocalSlashCommand = {
  name: string;
  description: string;
  available(ctx: LocalSlashCommandContext): boolean;
  run(ctx: LocalSlashCommandContext): void | Promise<void>;
};

const commands = new Map<string, LocalSlashCommand>();

/**
 * Commands other slices contribute to the chat composer's slash menu. A slice registers from
 * its browser contributions, so the command exists before any chat renders.
 */
export const localSlashCommands = {
  /** Registers a command; the same name again replaces it. Returns the undo. */
  register(command: LocalSlashCommand): () => void {
    commands.set(command.name, command);
    return () => {
      if (commands.get(command.name) === command) commands.delete(command.name);
    };
  },

  /** The commands available in the given chat, sorted by name. */
  list(ctx: LocalSlashCommandContext): LocalSlashCommand[] {
    return [...commands.values()]
      .filter((command) => command.available(ctx))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  },
};
