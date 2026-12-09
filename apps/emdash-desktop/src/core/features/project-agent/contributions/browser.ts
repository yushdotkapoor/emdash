import { registerChatBanner } from '@core/features/conversations/api/browser/chat-banners';
import { registerUsageLimitAction } from '@core/features/conversations/api/browser/provider-switch';
import { createProjectAgentModal } from '../browser/create-project-agent-modal';
import { projectAgentReportModal } from '../browser/report-modal';
import { projectAgentRuleModal } from '../browser/settings/rule-modal';
import { teamUsageLimitAction } from '../browser/team-usage-limit-action';
import { workerChatBanner } from '../browser/worker-banner';
import { registerProjectAgentChat } from './chat';
import { registerProjectAgentSlashCommands } from './slash-commands';

export const projectAgentBrowserContributions = {
  modalDefs: [createProjectAgentModal, projectAgentRuleModal, projectAgentReportModal],
} as const;

// The worker banner above a worker's chat. Registered here because this module is loaded
// with the browser contributions manifest, before any chat tab renders.
registerChatBanner(workerChatBanner);
// Moving a whole team off a provider that hit its usage limit, on the Project Agent's chat.
registerUsageLimitAction(teamUsageLimitAction);

// The event cards of team chats and the `/tasks` command, for the same reason.
registerProjectAgentChat();
registerProjectAgentSlashCommands();
