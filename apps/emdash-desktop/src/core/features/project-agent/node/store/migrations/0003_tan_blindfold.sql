CREATE TABLE `project_agent_inbox` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`project_id` text NOT NULL,
	`project_agent_id` text NOT NULL,
	`label` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_agent_inbox_id_unique` ON `project_agent_inbox` (`id`);--> statement-breakpoint
CREATE INDEX `project_agent_inbox_agent_idx` ON `project_agent_inbox` (`project_agent_id`,`seq`);--> statement-breakpoint
CREATE INDEX `project_agent_inbox_project_idx` ON `project_agent_inbox` (`project_id`);