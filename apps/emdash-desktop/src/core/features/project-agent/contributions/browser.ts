import { registerChatBanner } from '@core/features/conversations/api/browser/chat-banners';
import { createProjectAgentModal } from '../browser/create-project-agent-modal';
import { projectAgentRuleModal } from '../browser/settings/rule-modal';
import { workerChatBanner } from '../browser/worker-banner';

export const projectAgentBrowserContributions = {
  modalDefs: [createProjectAgentModal, projectAgentRuleModal],
} as const;

// The worker banner above a worker's chat. Registered here because this module is loaded
// with the browser contributions manifest, before any chat tab renders.
registerChatBanner(workerChatBanner);
