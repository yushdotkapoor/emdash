import { defineCommand } from '@core/primitives/commands/api';
import { keybinding } from '@core/primitives/keybindings/api';

export const toggleDictationCommand = defineCommand({
  id: 'dictation.toggle',
  title: 'Toggle Dictation',
  description: 'Start or stop voice input in the chat',
  category: 'Conversations',
  icon: 'mic',
  keybinding: keybinding.fixed('Mod+Shift+Space'),
});

export const DICTATION_COMMAND_DEFS = [toggleDictationCommand] as const;
