import type { Scope } from '@emdash/shared/concurrency';
import type { Contract, ContractImpl } from '@emdash/wire/rpc';
import { expose, family, query } from '@emdash/wire/state';
import { projectAgentContract, type TeamView } from '../api/contract';
import type { ProjectAgentService } from '../api/node/project-agent-service';

type ContractDefinitionsOf<TContract> = TContract extends Contract<infer Defs> ? Defs : never;
type ProjectAgentWireImpl = ContractImpl<ContractDefinitionsOf<typeof projectAgentContract>>;

export type ProjectAgentWireController = {
  impl: ProjectAgentWireImpl;
  dispose(): Promise<void>;
};

/**
 * Serves the Project Agent contract from the slice service. Expected failures come back from
 * the service as typed `Result` errors and pass through unchanged. The team view is one query
 * per project, refetched whenever the service pokes that project.
 */
export function createProjectAgentWireController(options: {
  service: ProjectAgentService;
}): ProjectAgentWireController {
  const { service } = options;
  const teamFamily = family(
    ({ projectId }: { projectId: string }, scope) =>
      query<TeamView>({
        fetch: async () => service.teamView(projectId),
        pokes: [service.teamPokes.subscription((poke) => poke.projectId === projectId)],
        scope,
      }),
    { name: 'project-agent-team' }
  );
  const teamProvider = expose(projectAgentContract.team, {
    value: (key: { projectId: string }, scope: Scope) => {
      scope.add(teamFamily.retain(key));
      return teamFamily(key);
    },
  });
  return {
    impl: {
      listRules: ({ projectId }) => service.listRules(projectId),
      createRule: (input) => service.createRule(input),
      updateRule: (input) => service.updateRule(input),
      deleteRule: (input) => service.deleteRule(input),
      reorderRules: (input) => service.reorderRules(input),
      resolveProposal: (input) => service.resolveProposal(input),
      getSettings: ({ projectId }) => service.getSettings(projectId),
      updateSettings: (input) => service.updateSettings(input),
      createProjectAgent: (input) => service.createProjectAgent(input),
      stopWorker: (input) => service.stopWorker(input),
      restartWorker: (input) => service.restartWorker(input),
      removeWorker: (input) => service.removeWorker(input),
      restartProjectAgent: (input) => service.restartProjectAgent(input),
      switchTeamProvider: (input) => service.switchTeamProvider(input),
      listFindings: ({ workerId }) => service.listFindings(workerId),
      readReport: ({ projectAgentId, name }) => service.readReport(projectAgentId, name),
      listMessages: ({ projectAgentId, limit }) => service.listMessages(projectAgentId, limit),
      team: teamProvider,
    },
    async dispose() {
      await teamProvider.dispose();
      await teamFamily.dispose();
    },
  };
}
