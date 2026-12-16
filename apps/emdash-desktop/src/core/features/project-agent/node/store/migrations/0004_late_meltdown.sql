ALTER TABLE `project_agent_messages` ADD `tier` text;--> statement-breakpoint
ALTER TABLE `project_agent_messages` ADD `effort` text;--> statement-breakpoint
ALTER TABLE `project_agent_workers` ADD `effort` text;--> statement-breakpoint
ALTER TABLE `project_agent_workers` ADD `context_tokens` integer;--> statement-breakpoint
ALTER TABLE `project_agent_workers` ADD `last_active_at` integer;