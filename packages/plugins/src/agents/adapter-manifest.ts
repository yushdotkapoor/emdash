import { claudeAdapter } from './impl/claude/adapter';
import { codexAdapter } from './impl/codex/adapter';
import { piAdapter, piSessionExtension } from './impl/pi/adapter';

export const adapterAssets = [claudeAdapter, codexAdapter, piAdapter, piSessionExtension] as const;
