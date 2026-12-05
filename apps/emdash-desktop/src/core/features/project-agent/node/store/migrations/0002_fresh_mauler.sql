CREATE TABLE `tool_call_records` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`tool_use_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`project_agent_id` text NOT NULL,
	`tool` text NOT NULL,
	`ok` integer NOT NULL,
	`worker_id` text,
	`plan_item_id` text,
	`label` text,
	`plan_status` text,
	`item_count` integer,
	`error_code` text,
	`error_message` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tool_call_records_tool_use_unique` ON `tool_call_records` (`conversation_id`,`tool_use_id`);--> statement-breakpoint
CREATE INDEX `tool_call_records_agent_idx` ON `tool_call_records` (`project_agent_id`,`seq`);