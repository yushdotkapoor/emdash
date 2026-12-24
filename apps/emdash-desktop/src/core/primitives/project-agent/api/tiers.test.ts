import { describe, expect, it } from 'vitest';
import {
  autonomyForMode,
  concreteModel,
  DEFAULT_SETTINGS,
  otherProvider,
  permissionModeFor,
  resolveEffort,
  resolveModel,
  teamOptions,
} from './tiers';
import { projectAgentSettingsSchema } from './types';

describe('tiers', () => {
  it('maps only the light tier to sonnet by default', () => {
    const { light, ...rest } = DEFAULT_SETTINGS.tierMap.claude ?? {};
    expect(light).toBe('sonnet');
    for (const m of Object.values(rest)) expect(m).not.toMatch(/sonnet/i);
  });

  it('has the pinned defaults and they satisfy the settings schema', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      version: '1',
      tierMap: {
        claude: { light: 'sonnet', standard: 'opus', max: 'fable' },
        codex: { light: 'latest:sol' },
      },
      autonomy: 'balanced',
      maxConcurrentWorkers: 4,
      crossProviderReviews: true,
      effortMap: {
        claude: {
          light: 'medium',
          standard: 'medium',
          max: 'high',
          reviewer: 'high',
          projectAgent: 'high',
        },
        codex: {
          light: 'medium',
          standard: 'high',
          max: 'xhigh',
          reviewer: 'high',
          projectAgent: 'high',
        },
        pi: { light: 'low', standard: 'high', max: 'xhigh', reviewer: 'high', projectAgent: 'high' },
      },
    });
    expect(projectAgentSettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
  });

  it('reads the autonomy back from a mode and pairs the two providers', () => {
    expect(autonomyForMode('claude', 'bypassPermissions')).toBe('autonomous');
    expect(autonomyForMode('codex', 'read-only')).toBe('supervised');
    expect(autonomyForMode('claude', 'agent')).toBeNull();
    expect(autonomyForMode('pi', 'ask')).toBe('supervised');
    expect(autonomyForMode('gemini', 'auto')).toBeNull();
    expect(autonomyForMode('claude', undefined)).toBeNull();
    expect(otherProvider('claude')).toBe('codex');
    expect(otherProvider('codex')).toBe('claude');
    expect(otherProvider('gemini')).toBeNull();
  });

  it('balanced claude is auto, codex is agent', () => {
    expect(permissionModeFor('balanced', 'claude')).toBe('auto');
    expect(permissionModeFor('balanced', 'codex')).toBe('agent');
  });

  it('asks on supervised pi only, and pairs it with no other provider', () => {
    expect(permissionModeFor('supervised', 'pi')).toBe('ask');
    expect(permissionModeFor('balanced', 'pi')).toBe('full');
    expect(permissionModeFor('autonomous', 'pi')).toBe('full');
    expect(otherProvider('pi')).toBeNull();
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

  it('concreteModel resolves the newest model of a family', () => {
    const models = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol'];
    expect(concreteModel('latest:sol', models)).toBe('gpt-6.2-sol');
    expect(concreteModel('latest:sol', [])).toBeNull();
    expect(concreteModel('latest:sol')).toBeNull();
    expect(concreteModel('opus', models)).toBe('opus');
    expect(concreteModel(null, models)).toBeNull();
    expect(resolveModel(DEFAULT_SETTINGS, 'codex', 'light', models)).toBe('gpt-6.2-sol');
  });

  it('teamOptions uses a model it is given', () => {
    const member = { role: 'investigator', tier: 'light' } as const;
    expect(teamOptions(DEFAULT_SETTINGS, 'claude', 'auto', member, 'fable').model).toBe('fable');
    expect(teamOptions(DEFAULT_SETTINGS, 'claude', 'auto', member, null)).not.toHaveProperty(
      'model'
    );
    // `latest:sol` without the host's model list is the provider default, never the raw value.
    expect(teamOptions(DEFAULT_SETTINGS, 'codex', 'agent', member)).not.toHaveProperty('model');
  });

  it('takes the effort from the tier, but from the role for reviewers and the Project Agent', () => {
    const effort = (member: Parameters<typeof resolveEffort>[2]) =>
      resolveEffort(DEFAULT_SETTINGS, 'claude', member);
    expect(effort({ role: 'implementer', tier: 'standard' })).toBe('medium');
    expect(effort({ role: 'implementer', tier: 'max' })).toBe('high');
    expect(effort({ role: 'reviewer', tier: 'standard' })).toBe('high');
    expect(effort('project-agent')).toBe('high');
  });

  it('gives settings stored before efforts existed the default efforts, and keeps cleared ones', () => {
    const { effortMap: _, ...older } = DEFAULT_SETTINGS;
    expect(resolveEffort(older, 'claude', 'project-agent')).toBe('high');
    const cleared = { ...DEFAULT_SETTINGS, effortMap: { claude: {} } };
    expect(resolveEffort(cleared, 'claude', 'project-agent')).toBeNull();
  });

  it('builds the options a session starts with, under the name each provider uses', () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      effortMap: { ...DEFAULT_SETTINGS.effortMap, codex: { standard: 'high' } },
    };
    const worker = { role: 'implementer', tier: 'standard' } as const;
    expect(teamOptions(settings, 'claude', 'auto', worker)).toEqual({
      mode: 'auto',
      model: 'opus',
      effort: 'medium',
    });
    expect(teamOptions(settings, 'codex', null, worker)).toEqual({ reasoning_effort: 'high' });
    expect(teamOptions(settings, 'codex', 'agent', 'project-agent')).toEqual({ mode: 'agent' });
    const pi = {
      ...settings,
      tierMap: { pi: { standard: 'local/qwen' } },
      effortMap: { pi: { standard: 'low' } },
    };
    expect(teamOptions(pi, 'pi', 'full', worker)).toEqual({
      mode: 'full',
      model: 'local/qwen',
      thought_level: 'low',
    });
    expect(teamOptions(settings, 'gemini', null, worker)).toEqual({});
  });
});
