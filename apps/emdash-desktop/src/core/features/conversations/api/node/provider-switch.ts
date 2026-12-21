import type { Result } from '@emdash/shared';

/** The providers a chat can move between. */
export const SWITCHABLE_PROVIDERS = ['claude', 'codex'] as const;
export type SwitchableProvider = (typeof SWITCHABLE_PROVIDERS)[number];

export function isSwitchableProvider(provider: string | null): provider is SwitchableProvider {
  return (SWITCHABLE_PROVIDERS as readonly (string | null)[]).includes(provider);
}

/** A chat about to be continued on another provider. */
export type ProviderSwitchContext = {
  conversationId: string;
  projectId: string;
  taskId: string;
  fromProvider: string;
  toProvider: string;
  /** The old chat's ACP options, keyed by provider-native config id (mode, model, ...). */
  fromOptions: Record<string, string | boolean>;
};

/** How the chat that takes over is set up, by the slice that owns the old one. */
export type ProviderSwitchSetup = {
  /** The new chat's ACP options, keyed by provider-native config id. */
  options: Record<string, string>;
  /** Instructions sent with the first prompt but not shown, as the old chat had them. */
  hiddenContext?: string;
};

/** What a slice does when one of its chats moves to another provider. */
export type ProviderSwitchHook = {
  /** The setup of the chat that takes over; null when the chat is not this slice's. */
  prepare(ctx: ProviderSwitchContext): Promise<ProviderSwitchSetup | null>;
  /**
   * The new chat exists and its session has not started. The slice moves what it keeps for
   * the old chat to the new one. Resolves true when the slice started the new session itself.
   */
  switched(ctx: ProviderSwitchContext & { newConversationId: string }): Promise<boolean>;
};

const hooks = new Set<ProviderSwitchHook>();

/** Hooks other slices register so their records follow a chat to another provider. */
export const providerSwitchHooks = {
  /** Registers a hook. Returns the undo. */
  register(hook: ProviderSwitchHook): () => void {
    hooks.add(hook);
    return () => {
      hooks.delete(hook);
    };
  },

  /** The setup from the first hook that owns the chat; null when none does. */
  async prepare(ctx: ProviderSwitchContext): Promise<ProviderSwitchSetup | null> {
    for (const hook of [...hooks]) {
      const setup = await hook.prepare(ctx);
      if (setup !== null) return setup;
    }
    return null;
  },

  /** Tells every hook; true when one of them started the new session. */
  async switched(ctx: ProviderSwitchContext & { newConversationId: string }): Promise<boolean> {
    let started = false;
    for (const hook of [...hooks]) {
      if (await hook.switched(ctx)) started = true;
    }
    return started;
  },
};

export type ProviderSwitchFailure = { message: string };
export type ProviderSwitchResult = Result<
  {
    /** The chat that took over. */
    conversationId: string;
    /** True when the app started its session; otherwise it starts when the chat is opened. */
    started: boolean;
  },
  ProviderSwitchFailure
>;

type Switcher = (
  conversationId: string,
  provider: string,
  model?: string
) => Promise<ProviderSwitchResult>;

let switcher: Switcher | null = null;

/**
 * The switch operation of the conversations slice, seeded when its wire controller is built,
 * so another slice's main-process code can continue one of its chats on another provider.
 */
export const conversationProviderSwitch = {
  /** Seeds the operation. Returns the undo. */
  set(next: Switcher): () => void {
    switcher = next;
    return () => {
      if (switcher === next) switcher = null;
    };
  },

  /** `model` is the model the new chat starts on; without it a slice's hook or the CLI picks. */
  run(conversationId: string, provider: string, model?: string): Promise<ProviderSwitchResult> {
    if (!switcher) {
      return Promise.resolve({
        success: false,
        error: { message: 'Chats cannot be switched yet: the app is still starting.' },
      });
    }
    return switcher(conversationId, provider, model);
  },
};
