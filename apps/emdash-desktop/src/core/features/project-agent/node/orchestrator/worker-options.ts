import { err, ok, type Result } from '@emdash/shared';
import { planReuse } from '@core/primitives/project-agent/api/reuse';
import { effortOptionId, resolveEffort } from '@core/primitives/project-agent/api/tiers';
import type { AgentMessage, Worker } from '@core/primitives/project-agent/api/types';
import { getAgent } from '../repo/agents-repo';
import { updateWorker } from '../repo/workers-repo';
import { errorMessage, type Failure, type HostClient, type TeamRuntime } from './ports';
import { routedModel } from './routed-model';
import type { SessionObserver, StartedSession } from './session-observer';
import { describeAcpError } from './spawner';

/**
 * Sets an option of a worker's session and saves it with the chat, as the chat's own picker
 * does: a stopped session starts again with what is saved.
 */
export async function setWorkerOption(
  { deps }: TeamRuntime,
  client: HostClient,
  option: { conversationId: string; configId: string; value: string }
): Promise<Result<void, Failure>> {
  const { conversationId, configId, value } = option;
  const changed = await client.acp.setOption(option);
  if (!changed.success) return err({ message: describeAcpError(changed.error) });
  try {
    const saved = await client.conversations.patchConfig({
      conversationId,
      patch: {},
      mapPatch: { field: 'options', entries: { [configId]: value } },
    });
    if (!saved.success) throw new Error(saved.error.message);
  } catch (error) {
    deps.logger.warn("Project Agent: a worker's option is set but not saved", {
      conversationId,
      configId,
      error: errorMessage(error),
    });
  }
  return ok<void>(undefined);
}

/**
 * Gives a worker the model and effort for the job its Project Agent sends it, on the started
 * session and before the job goes out. `worker` is as it was when the job arrived.
 */
export async function fitWorkerToJob(
  runtime: TeamRuntime,
  observer: SessionObserver,
  worker: Worker,
  job: Pick<AgentMessage, 'tier' | 'effort'>,
  { client, savedOptions }: StartedSession
): Promise<void> {
  const { deps } = runtime;
  const { db } = deps.service;
  const { conversationId, provider } = worker;
  const settings = deps.service.getSettings(worker.projectId);
  const atWork = worker.status === 'running' || worker.status === 'awaiting-input';
  let switched = false;

  if (job.tier !== undefined) {
    const configId = observer.modelOptionId(worker.id) ?? 'model';
    const saved = savedOptions[configId];
    const savedModel = typeof saved === 'string' ? saved : undefined;
    const lastActiveAt = worker.lastActiveAt ?? worker.endedAt ?? worker.createdAt;
    const routed = await routedModel(runtime, worker, job.tier);
    if (routed.warning) deps.service.addWarning(worker.projectId, routed.warning);
    const { tier, model } = planReuse(
      settings,
      worker,
      job.tier,
      {
        savedModel,
        contextTokens: worker.contextTokens,
        idleMs: atWork || observer.isWorking(worker.id) ? 0 : deps.now() - lastActiveAt,
      },
      routed.model
    );
    const moved =
      model === null
        ? ok<void>(undefined)
        : await setWorkerOption(runtime, client, { conversationId, configId, value: model });
    if (moved.success) {
      switched = model !== null;
      if (model !== null || tier !== worker.tier) {
        const requestedModel = model ?? savedModel ?? worker.requestedModel;
        updateWorker(db, worker.id, { tier, requestedModel });
      }
    } else {
      const agent = getAgent(db, worker.projectAgentId);
      if (agent) {
        await observer.notifyProjectAgent(
          agent,
          { kind: 'notice', workerId: worker.id },
          `emdash notice: your worker "${worker.title}" (id ${worker.id}) could not be moved to the ${job.tier} tier: ${moved.error.message} It does the job you sent on the model it had.`
        );
      }
    }
  }

  const effortId = effortOptionId(provider);
  if (effortId === null) return;
  let effort = job.effort ?? null;
  if (effort === null && job.tier !== undefined) {
    effort = resolveEffort(settings, provider, { role: worker.role, tier: job.tier });
  } else if (effort === null && !atWork && savedOptions[effortId] === undefined) {
    // Started before workers had an effort: it would run at the provider's own setting.
    effort = resolveEffort(settings, provider, worker);
  }
  // A switch can drop the effort the session had, so it is set again after one.
  if (effort === null || (effort === savedOptions[effortId] && !switched)) return;
  const set = await setWorkerOption(runtime, client, {
    conversationId,
    configId: effortId,
    value: effort,
  });
  // A model without this level runs at its own default.
  if (!set.success) {
    deps.logger.info('Project Agent: a worker keeps its effort', {
      workerId: worker.id,
      effort,
      error: set.error.message,
    });
  }
}
