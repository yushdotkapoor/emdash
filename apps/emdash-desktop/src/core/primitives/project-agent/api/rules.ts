import { err, ok, type Result } from '@emdash/shared';
import type { Rule, RuleSnapshot, WorkerRole } from './types';

export type UnknownRuleError = {
  type: 'unknown-rule';
  ruleId: string;
  message: string;
};

function snapshot(rule: Rule): RuleSnapshot {
  return {
    id: rule.id,
    title: rule.title,
    body: rule.body,
    category: rule.category,
  };
}

/**
 * The rules handed to a worker: every enabled rule that always applies to its role (in list
 * order), then the rules the Project Agent chose, each once. A chosen id that does not exist
 * or is disabled is an error, so a Project Agent learns that the rule it relied on is gone.
 */
export function selectRules(
  rules: Rule[],
  role: WorkerRole,
  chosenIds: string[]
): Result<RuleSnapshot[], UnknownRuleError> {
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  const selected = new Map<string, RuleSnapshot>();
  const ordered = [...rules].sort((a, b) => a.position - b.position);
  for (const rule of ordered) {
    if (rule.enabled && rule.appliesToRoles.includes(role)) selected.set(rule.id, snapshot(rule));
  }
  for (const ruleId of chosenIds) {
    const rule = byId.get(ruleId);
    if (!rule || !rule.enabled) {
      return err({
        type: 'unknown-rule',
        ruleId,
        message: rule
          ? `Rule ${ruleId} is disabled. Call list_rules for the rules in force.`
          : `Rule ${ruleId} does not exist. Call list_rules for the rules in force.`,
      });
    }
    if (!selected.has(rule.id)) selected.set(rule.id, snapshot(rule));
  }
  return ok([...selected.values()]);
}

/** The editable rules every project starts with (spec 5.10). */
export const SEED_RULES: Array<
  Pick<Rule, 'title' | 'body' | 'category' | 'appliesToRoles' | 'appliesWhen'>
> = [
  {
    title: 'Run the project checks before committing',
    body: [
      "Before every commit, run the project's format, lint, typecheck and test commands and",
      'fix what they report. Find the commands in the project (for example AGENTS.md, the',
      'README or the package scripts) instead of guessing them. Do not commit while a check',
      'fails. If a check cannot be run, say so in your report with the reason.',
    ].join('\n'),
    category: 'pre-commit',
    appliesToRoles: ['implementer'],
    appliesWhen: 'The worker will change files and commit.',
  },
  {
    title: 'Independent review before pushing',
    body: [
      'Do not push until an independent adversarial review by a fresh reviewer has passed.',
      'When your work is committed, call request_review and wait for the verdict. Fix what the',
      'review finds and request review again. After a passing review, push the branch.',
      'Do not open a pull request unless a rule or the user asks for one.',
    ].join('\n'),
    category: 'review-before-push',
    appliesToRoles: ['implementer'],
    appliesWhen: 'The worker will push a branch.',
  },
  {
    title: 'Back every claim with evidence',
    body: [
      'Every claim in a report cites its source: a file and line, a command you ran, or the',
      'output you saw. Do not report a check as passing unless you ran it and saw it pass.',
      'Say plainly what you could not verify.',
    ].join('\n'),
    category: 'general',
    appliesToRoles: ['investigator', 'implementer', 'reviewer', 'custom'],
    appliesWhen: null,
  },
];
