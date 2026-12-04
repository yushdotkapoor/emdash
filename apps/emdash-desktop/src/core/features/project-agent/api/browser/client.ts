import type { ContractClient } from '@emdash/wire/rpc';
import { domainClient } from '@core/primitives/wire/browser/connection';
import { projectAgentContract, projectAgentDomain } from '../contract';

export type ProjectAgentClient = ContractClient<typeof projectAgentContract>;

export function getProjectAgentClient(): Promise<ProjectAgentClient> {
  return domainClient<ProjectAgentClient>(projectAgentDomain, projectAgentContract);
}
