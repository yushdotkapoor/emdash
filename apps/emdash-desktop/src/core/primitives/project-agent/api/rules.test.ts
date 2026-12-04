import { describe, expect, it } from 'vitest';
import { SEED_RULES, selectRules } from './rules';
import { workerRoleSchema, type Rule } from './types';

function rule(patch: Partial<Rule> & Pick<Rule, 'id'>): Rule {
  return {
    projectId: 'p1',
    title: `Rule ${patch.id}`,
    body: `Body of ${patch.id}`,
    category: 'general',
    appliesToRoles: [],
    appliesWhen: null,
    enabled: true,
    position: 0,
    origin: 'user',
    revision: 1,
    ...patch,
  };
}

describe('selectRules', () => {
  it('always attaches enabled role rules and adds chosen ones once', () => {
    const rules = [
      rule({ id: 'role', appliesToRoles: ['implementer'], position: 0 }),
      rule({ id: 'chosen', position: 1 }),
      rule({ id: 'other-role', appliesToRoles: ['reviewer'], position: 2 }),
    ];
    const result = selectRules(rules, 'implementer', ['chosen', 'chosen', 'role']);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toEqual([
      { id: 'role', title: 'Rule role', body: 'Body of role', category: 'general' },
      { id: 'chosen', title: 'Rule chosen', body: 'Body of chosen', category: 'general' },
    ]);
  });

  it('skips disabled role rules but errors on a chosen disabled or unknown id', () => {
    const rules = [
      rule({ id: 'off', appliesToRoles: ['implementer'], enabled: false }),
      rule({ id: 'on', appliesToRoles: ['implementer'] }),
    ];
    const roleOnly = selectRules(rules, 'implementer', []);
    expect(roleOnly.success && roleOnly.data.map((r) => r.id)).toEqual(['on']);

    const disabled = selectRules(rules, 'implementer', ['off']);
    expect(disabled.success).toBe(false);
    if (!disabled.success) {
      expect(disabled.error.type).toBe('unknown-rule');
      expect(disabled.error.ruleId).toBe('off');
    }

    const unknown = selectRules(rules, 'implementer', ['nope']);
    expect(unknown.success).toBe(false);
    if (!unknown.success) {
      expect(unknown.error).toMatchObject({ type: 'unknown-rule', ruleId: 'nope' });
    }
  });

  it('orders role rules by position', () => {
    const rules = [
      rule({ id: 'b', appliesToRoles: ['reviewer'], position: 2 }),
      rule({ id: 'a', appliesToRoles: ['reviewer'], position: 1 }),
    ];
    const result = selectRules(rules, 'reviewer', []);
    expect(result.success && result.data.map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('SEED_RULES', () => {
  it('holds the three seeded rules of the design', () => {
    expect(SEED_RULES.map((r) => r.category)).toEqual([
      'pre-commit',
      'review-before-push',
      'general',
    ]);
    expect(SEED_RULES[0].appliesToRoles).toEqual(['implementer']);
    expect(SEED_RULES[1].appliesToRoles).toEqual(['implementer']);
    expect(SEED_RULES[1].body).toMatch(/push the branch/i);
    expect(SEED_RULES[1].body).toMatch(/do not open a pull request unless/i);
    expect([...SEED_RULES[2].appliesToRoles].sort()).toEqual([...workerRoleSchema.options].sort());
  });
});
