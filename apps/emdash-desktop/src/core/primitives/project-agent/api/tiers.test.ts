import { describe, expect, it } from 'vitest';
import {
  autonomyForMode,
  DEFAULT_SETTINGS,
  otherProvider,
  permissionModeFor,
  resolveModel,
} from './tiers';
import { projectAgentSettingsSchema } from './types';

describe('tiers', () => {
  it('maps only the light tier to haiku by default', () => {
    const { light, ...rest } = DEFAULT_SETTINGS.tierMap.claude ?? {};
    expect(light).toBe('haiku');
    for (const m of Object.values(rest)) expect(m).not.toMatch(/haiku/i);
  });

  it('has the pinned defaults and they satisfy the settings schema', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      version: '1',
      tierMap: { claude: { light: 'haiku', standard: 'opus', max: 'fable' }, codex: {} },
      autonomy: 'balanced',
      maxConcurrentWorkers: 4,
      defaultProvider: 'claude',
      crossProviderReviews: true,
    });
    expect(projectAgentSettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
  });

  it('reads the autonomy back from a mode and pairs the two providers', () => {
    expect(autonomyForMode('claude', 'bypassPermissions')).toBe('autonomous');
    expect(autonomyForMode('codex', 'read-only')).toBe('supervised');
    expect(autonomyForMode('claude', 'agent')).toBeNull();
    expect(autonomyForMode('pi', 'auto')).toBeNull();
    expect(autonomyForMode('claude', undefined)).toBeNull();
    expect(otherProvider('claude')).toBe('codex');
    expect(otherProvider('codex')).toBe('claude');
    expect(otherProvider('pi')).toBeNull();
  });

  it('balanced claude is auto, codex is agent', () => {
    expect(permissionModeFor('balanced', 'claude')).toBe('auto');
    expect(permissionModeFor('balanced', 'codex')).toBe('agent');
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
    expect(resolveModel(DEFAULT_SETTINGS, 'claude', 'light')).toBe('haiku');
    expect(resolveModel(DEFAULT_SETTINGS, 'claude', 'standard')).toBe('opus');
    expect(resolveModel(DEFAULT_SETTINGS, 'claude', 'max')).toBe('fable');
    const blank = { ...DEFAULT_SETTINGS, tierMap: { claude: { light: '  ' } } };
    expect(resolveModel(blank, 'claude', 'light')).toBeNull();
  });
});
