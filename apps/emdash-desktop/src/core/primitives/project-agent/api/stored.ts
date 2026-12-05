import { defineVersionedSchema } from '@emdash/core/primitives/versioned-schema/api';
import { z } from 'zod';
import {
  evidenceSchema,
  findingArtifactsSchema,
  projectAgentSettingsSchema,
  ruleProposalPayloadSchema,
  ruleSnapshotSchema,
  workerRoleSchema,
} from './types';

/**
 * Versioned envelopes for the JSON columns of the Project Agent store. Each column holds an
 * object with a `version` field, so its shape can change in a later release while rows written
 * by this one stay readable (agents/conventions/versioned-schemas.md).
 */

/** `project_agent_workers.rules_snapshot`: the exact rule texts handed to the worker. */
export const storedRulesSnapshot = defineVersionedSchema()
  .initial('1', z.object({ version: z.literal('1'), rules: z.array(ruleSnapshotSchema) }))
  .build();

/** `project_agent_rules.applies_to_roles`. */
export const storedAppliesToRoles = defineVersionedSchema()
  .initial('1', z.object({ version: z.literal('1'), roles: z.array(workerRoleSchema) }))
  .build();

/** `project_agent_rule_proposals.payload`. */
export const storedProposalPayload = defineVersionedSchema()
  .initial('1', z.object({ version: z.literal('1'), fields: ruleProposalPayloadSchema }))
  .build();

/** `project_agent_settings.config`. The settings object carries its own version field. */
export const storedSettings = defineVersionedSchema()
  .initial('1', projectAgentSettingsSchema)
  .build();

/** `project_agent_findings.evidence`. */
export const storedEvidence = defineVersionedSchema()
  .initial('1', z.object({ version: z.literal('1'), items: z.array(evidenceSchema) }))
  .build();

/** `project_agent_findings.open_questions`. */
export const storedOpenQuestions = defineVersionedSchema()
  .initial('1', z.object({ version: z.literal('1'), items: z.array(z.string()) }))
  .build();

/** `project_agent_findings.artifacts`. */
export const storedArtifacts = defineVersionedSchema()
  .initial('1', z.object({ version: z.literal('1'), artifacts: findingArtifactsSchema }))
  .build();

/** `plan_items.worker_ids`: the workers assigned to a plan item, in assignment order. */
export const storedPlanWorkerIds = defineVersionedSchema()
  .initial('1', z.object({ version: z.literal('1'), ids: z.array(z.string()) }))
  .build();
