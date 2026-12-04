CREATE TABLE `processed_calls` (
	`call_id` text PRIMARY KEY NOT NULL,
	`processed_at` integer NOT NULL,
	`outcome` text
);
--> statement-breakpoint
CREATE TABLE `project_agent_findings` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`worker_id` text NOT NULL,
	`summary` text NOT NULL,
	`outcome` text NOT NULL,
	`evidence` text NOT NULL,
	`open_questions` text NOT NULL,
	`artifacts` text NOT NULL,
	`source` text NOT NULL,
	`dedupe_key` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_agent_findings_id_unique` ON `project_agent_findings` (`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_agent_findings_dedupe_key_unique` ON `project_agent_findings` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `project_agent_findings_worker_idx` ON `project_agent_findings` (`worker_id`);--> statement-breakpoint
CREATE TABLE `project_agent_messages` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`project_id` text NOT NULL,
	`project_agent_id` text NOT NULL,
	`from_kind` text NOT NULL,
	`from_id` text NOT NULL,
	`to_kind` text NOT NULL,
	`to_id` text NOT NULL,
	`body` text NOT NULL,
	`in_reply_to` text,
	`created_at` integer NOT NULL,
	`delivered_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_agent_messages_id_unique` ON `project_agent_messages` (`id`);--> statement-breakpoint
CREATE INDEX `project_agent_messages_team_idx` ON `project_agent_messages` (`project_agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `project_agent_messages_to_idx` ON `project_agent_messages` (`to_kind`,`to_id`);--> statement-breakpoint
CREATE INDEX `project_agent_messages_from_idx` ON `project_agent_messages` (`from_kind`,`from_id`);--> statement-breakpoint
CREATE INDEX `project_agent_messages_project_idx` ON `project_agent_messages` (`project_id`);--> statement-breakpoint
CREATE TABLE `project_agent_rule_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`project_agent_id` text NOT NULL,
	`kind` text NOT NULL,
	`rule_id` text,
	`base_revision` integer,
	`payload` text NOT NULL,
	`rationale` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer
);
--> statement-breakpoint
CREATE INDEX `project_agent_rule_proposals_project_idx` ON `project_agent_rule_proposals` (`project_id`,`status`);--> statement-breakpoint
CREATE TABLE `project_agent_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`category` text NOT NULL,
	`applies_to_roles` text NOT NULL,
	`applies_when` text,
	`enabled` integer NOT NULL,
	`position` integer NOT NULL,
	`origin` text NOT NULL,
	`revision` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `project_agent_rules_project_idx` ON `project_agent_rules` (`project_id`,`position`);--> statement-breakpoint
CREATE TABLE `project_agent_settings` (
	`project_id` text PRIMARY KEY NOT NULL,
	`config` text,
	`rules_seeded_at` integer
);
--> statement-breakpoint
CREATE TABLE `project_agent_workers` (
	`id` text PRIMARY KEY NOT NULL,
	`project_agent_id` text NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`owns_task` integer NOT NULL,
	`role` text NOT NULL,
	`title` text NOT NULL,
	`brief` text NOT NULL,
	`tier` text NOT NULL,
	`tier_reason` text NOT NULL,
	`provider` text NOT NULL,
	`requested_model` text,
	`effective_model` text,
	`rules_snapshot` text NOT NULL,
	`target_worker_id` text,
	`status` text NOT NULL,
	`status_reason` text,
	`created_at` integer NOT NULL,
	`ended_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_agent_workers_conversation_id_unique` ON `project_agent_workers` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `project_agent_workers_agent_idx` ON `project_agent_workers` (`project_agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `project_agent_workers_task_idx` ON `project_agent_workers` (`task_id`);--> statement-breakpoint
CREATE INDEX `project_agent_workers_project_idx` ON `project_agent_workers` (`project_id`);--> statement-breakpoint
CREATE INDEX `project_agent_workers_status_idx` ON `project_agent_workers` (`status`);--> statement-breakpoint
CREATE TABLE `project_agents` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`name` text NOT NULL,
	`provider` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_agents_task_id_unique` ON `project_agents` (`task_id`);--> statement-breakpoint
CREATE INDEX `project_agents_project_id_idx` ON `project_agents` (`project_id`);