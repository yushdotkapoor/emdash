import { runWireComponentWorker } from '@emdash/wire/worker';
import { initWorkerProcessLogging } from '@emdash/wire/worker/node';
import { createAgentChannelComponent } from './component';

const logger = initWorkerProcessLogging('agent-channel-runtime');
void runWireComponentWorker(createAgentChannelComponent(), { logger });
