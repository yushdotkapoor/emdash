import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, permissionModeFor, resolveModel } from './tiers';
import { projectAgentSettingsSchema } from './types';

describe('tiers', () => {
  it('never maps a default tier to haiku', () => {
    for (const m of Object.values(DEFAULT_SETTINGS.tierMap.claude)) expect(m).not.toMatch(/haiku/i);
    expect(JSON.stringify(DEFAULT_SETTINGS)).not.toMatch(/haiku/i);
  });

  it('has the pinned defaults and they satisfy the settings schema', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      version: '1',
      tierMap: { claude: { light: 'sonnet', standard: 'opus', max: 'fable' }, codex: {} },
      autonomy: 'balanced',
      maxConcurrentWorkers: 4,
      defaultProvider: 'claude',
    });
    expect(projectAgentSettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
  });

  it('balanced claude is auto, codex is workspace-write', () => {
    expect(permissionModeFor('balanced', 'claude')).toBe('auto');
    expect(permissionModeFor('balanced', 'codex')).toBe('workspace-write');
  });

  it('maps the other autonomy levels and returns null for an unknown provider', () => {
    expect(permissionModeFor('supervised', 'claude')).toBe('default');
    expect(permissionModeFor('supervised', 'codex')).toBe('read-only');
    expect(permissionModeFor('autonomous', 'claude')).toBe('bypassPermissions');
    expect(permissionModeFor('autonomous', 'codex')).toBe('agent-full-access');
    expect(permissionModeFor('balanced', 'gemini')).toBeNull();
  });

  it('unmapped codex tier resolves to null', () => {
    expect(resolveModel(DEFAULT_SETTINGS, 'codex', 'standard')).toBeNull();
    expect(resolveModel(DEFAULT_SETTINGS, 'unknown', 'max')).toBeNull();
  });

  it('resolves mapped tiers and treats a blank mapping as provider default', () => {
    expect(resolveModel(DEFAULT_SETTINGS, 'claude', 'light')).toBe('sonnet');
    expect(resolveModel(DEFAULT_SETTINGS, 'claude', 'standard')).toBe('opus');
    expect(resolveModel(DEFAULT_SETTINGS, 'claude', 'max')).toBe('fable');
    const blank = { ...DEFAULT_SETTINGS, tierMap: { claude: { light: '  ' } } };
    expect(resolveModel(blank, 'claude', 'light')).toBeNull();
  });
});
