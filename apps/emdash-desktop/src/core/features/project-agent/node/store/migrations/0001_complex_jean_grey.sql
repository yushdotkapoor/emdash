CREATE TABLE `plan_items` (
	`id` text PRIMARY KEY NOT NULL,
	`project_agent_id` text NOT NULL,
	`title` text NOT NULL,
	`detail` text NOT NULL,
	`status` text NOT NULL,
	`position` integer NOT NULL,
	`worker_ids` text NOT NULL,
	`note` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `plan_items_agent_idx` ON `plan_items` (`project_agent_id`,`position`);--> statement-breakpoint
ALTER TABLE `project_agent_workers` ADD `plan_item_id` text;