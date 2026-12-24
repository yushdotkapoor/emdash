// AUTO-GENERATED — do not edit. Re-run the bundle-drizzle-migrations script.
import type { BundledMigration } from '@emdash/core/primitives/sqlite-store/api';

export const migrations: readonly BundledMigration[] = [
  {
    idx: 0,
    tag: "0000_silent_masked_marvel",
    when: 1796415594591,
    hash: "9fd0fdc69ded1e61685a0ee288c4c18304354fdbf4e4d82d3662747195408868",
    sql: "CREATE TABLE `processed_calls` (\n\t`call_id` text PRIMARY KEY NOT NULL,\n\t`processed_at` integer NOT NULL,\n\t`outcome` text\n);\n--> statement-breakpoint\nCREATE TABLE `project_agent_findings` (\n\t`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`id` text NOT NULL,\n\t`worker_id` text NOT NULL,\n\t`summary` text NOT NULL,\n\t`outcome` text NOT NULL,\n\t`evidence` text NOT NULL,\n\t`open_questions` text NOT NULL,\n\t`artifacts` text NOT NULL,\n\t`source` text NOT NULL,\n\t`dedupe_key` text,\n\t`created_at` integer NOT NULL\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX `project_agent_findings_id_unique` ON `project_agent_findings` (`id`);--> statement-breakpoint\nCREATE UNIQUE INDEX `project_agent_findings_dedupe_key_unique` ON `project_agent_findings` (`dedupe_key`);--> statement-breakpoint\nCREATE INDEX `project_agent_findings_worker_idx` ON `project_agent_findings` (`worker_id`);--> statement-breakpoint\nCREATE TABLE `project_agent_messages` (\n\t`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`id` text NOT NULL,\n\t`project_id` text NOT NULL,\n\t`project_agent_id` text NOT NULL,\n\t`from_kind` text NOT NULL,\n\t`from_id` text NOT NULL,\n\t`to_kind` text NOT NULL,\n\t`to_id` text NOT NULL,\n\t`body` text NOT NULL,\n\t`in_reply_to` text,\n\t`created_at` integer NOT NULL,\n\t`delivered_at` integer\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX `project_agent_messages_id_unique` ON `project_agent_messages` (`id`);--> statement-breakpoint\nCREATE INDEX `project_agent_messages_team_idx` ON `project_agent_messages` (`project_agent_id`,`created_at`);--> statement-breakpoint\nCREATE INDEX `project_agent_messages_to_idx` ON `project_agent_messages` (`to_kind`,`to_id`);--> statement-breakpoint\nCREATE INDEX `project_agent_messages_from_idx` ON `project_agent_messages` (`from_kind`,`from_id`);--> statement-breakpoint\nCREATE INDEX `project_agent_messages_project_idx` ON `project_agent_messages` (`project_id`);--> statement-breakpoint\nCREATE TABLE `project_agent_rule_proposals` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`project_id` text NOT NULL,\n\t`project_agent_id` text NOT NULL,\n\t`kind` text NOT NULL,\n\t`rule_id` text,\n\t`base_revision` integer,\n\t`payload` text NOT NULL,\n\t`rationale` text NOT NULL,\n\t`status` text NOT NULL,\n\t`created_at` integer NOT NULL,\n\t`resolved_at` integer\n);\n--> statement-breakpoint\nCREATE INDEX `project_agent_rule_proposals_project_idx` ON `project_agent_rule_proposals` (`project_id`,`status`);--> statement-breakpoint\nCREATE TABLE `project_agent_rules` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`project_id` text NOT NULL,\n\t`title` text NOT NULL,\n\t`body` text NOT NULL,\n\t`category` text NOT NULL,\n\t`applies_to_roles` text NOT NULL,\n\t`applies_when` text,\n\t`enabled` integer NOT NULL,\n\t`position` integer NOT NULL,\n\t`origin` text NOT NULL,\n\t`revision` integer NOT NULL\n);\n--> statement-breakpoint\nCREATE INDEX `project_agent_rules_project_idx` ON `project_agent_rules` (`project_id`,`position`);--> statement-breakpoint\nCREATE TABLE `project_agent_settings` (\n\t`project_id` text PRIMARY KEY NOT NULL,\n\t`config` text,\n\t`rules_seeded_at` integer\n);\n--> statement-breakpoint\nCREATE TABLE `project_agent_workers` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`project_agent_id` text NOT NULL,\n\t`project_id` text NOT NULL,\n\t`task_id` text NOT NULL,\n\t`conversation_id` text NOT NULL,\n\t`owns_task` integer NOT NULL,\n\t`role` text NOT NULL,\n\t`title` text NOT NULL,\n\t`brief` text NOT NULL,\n\t`tier` text NOT NULL,\n\t`tier_reason` text NOT NULL,\n\t`provider` text NOT NULL,\n\t`requested_model` text,\n\t`effective_model` text,\n\t`rules_snapshot` text NOT NULL,\n\t`target_worker_id` text,\n\t`status` text NOT NULL,\n\t`status_reason` text,\n\t`created_at` integer NOT NULL,\n\t`ended_at` integer\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX `project_agent_workers_conversation_id_unique` ON `project_agent_workers` (`conversation_id`);--> statement-breakpoint\nCREATE INDEX `project_agent_workers_agent_idx` ON `project_agent_workers` (`project_agent_id`,`created_at`);--> statement-breakpoint\nCREATE INDEX `project_agent_workers_task_idx` ON `project_agent_workers` (`task_id`);--> statement-breakpoint\nCREATE INDEX `project_agent_workers_project_idx` ON `project_agent_workers` (`project_id`);--> statement-breakpoint\nCREATE INDEX `project_agent_workers_status_idx` ON `project_agent_workers` (`status`);--> statement-breakpoint\nCREATE TABLE `project_agents` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`project_id` text NOT NULL,\n\t`task_id` text NOT NULL,\n\t`conversation_id` text NOT NULL,\n\t`name` text NOT NULL,\n\t`provider` text NOT NULL,\n\t`created_at` integer NOT NULL\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX `project_agents_task_id_unique` ON `project_agents` (`task_id`);--> statement-breakpoint\nCREATE INDEX `project_agents_project_id_idx` ON `project_agents` (`project_id`);",
  },
  {
    idx: 1,
    tag: "0001_complex_jean_grey",
    when: 1796435985248,
    hash: "1c80fc720c50bb3946907989859bab7d9d36bf621aa2fcf6ebd0c988ffaafbb9",
    sql: "CREATE TABLE `plan_items` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`project_agent_id` text NOT NULL,\n\t`title` text NOT NULL,\n\t`detail` text NOT NULL,\n\t`status` text NOT NULL,\n\t`position` integer NOT NULL,\n\t`worker_ids` text NOT NULL,\n\t`note` text,\n\t`created_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL\n);\n--> statement-breakpoint\nCREATE INDEX `plan_items_agent_idx` ON `plan_items` (`project_agent_id`,`position`);--> statement-breakpoint\nALTER TABLE `project_agent_workers` ADD `plan_item_id` text;",
  },
  {
    idx: 2,
    tag: "0002_fresh_mauler",
    when: 1796438901061,
    hash: "efa55c5c951c98e2fab92da5058ecf64d3d00172c2f1918aacc98a0ac4c0586f",
    sql: "CREATE TABLE `tool_call_records` (\n\t`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`tool_use_id` text NOT NULL,\n\t`conversation_id` text NOT NULL,\n\t`project_agent_id` text NOT NULL,\n\t`tool` text NOT NULL,\n\t`ok` integer NOT NULL,\n\t`worker_id` text,\n\t`plan_item_id` text,\n\t`label` text,\n\t`plan_status` text,\n\t`item_count` integer,\n\t`error_code` text,\n\t`error_message` text,\n\t`created_at` integer NOT NULL\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX `tool_call_records_tool_use_unique` ON `tool_call_records` (`conversation_id`,`tool_use_id`);--> statement-breakpoint\nCREATE INDEX `tool_call_records_agent_idx` ON `tool_call_records` (`project_agent_id`,`seq`);",
  },
  {
    idx: 3,
    tag: "0003_tan_blindfold",
    when: 1796784395131,
    hash: "2c6a2a5db2464f0db765604eb643809275ab21a4b87c3d2aa80cb43e392a462d",
    sql: "CREATE TABLE `project_agent_inbox` (\n\t`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`id` text NOT NULL,\n\t`project_id` text NOT NULL,\n\t`project_agent_id` text NOT NULL,\n\t`label` text NOT NULL,\n\t`body` text NOT NULL,\n\t`created_at` integer NOT NULL\n);\n--> statement-breakpoint\nCREATE UNIQUE INDEX `project_agent_inbox_id_unique` ON `project_agent_inbox` (`id`);--> statement-breakpoint\nCREATE INDEX `project_agent_inbox_agent_idx` ON `project_agent_inbox` (`project_agent_id`,`seq`);--> statement-breakpoint\nCREATE INDEX `project_agent_inbox_project_idx` ON `project_agent_inbox` (`project_id`);",
  },
  {
    idx: 4,
    tag: "0004_late_meltdown",
    when: 1797462724477,
    hash: "cad411f18f5df216a63af6887285308571b43f330528ee011da08075cf44655e",
    sql: "ALTER TABLE `project_agent_messages` ADD `tier` text;--> statement-breakpoint\nALTER TABLE `project_agent_messages` ADD `effort` text;--> statement-breakpoint\nALTER TABLE `project_agent_workers` ADD `effort` text;--> statement-breakpoint\nALTER TABLE `project_agent_workers` ADD `context_tokens` integer;--> statement-breakpoint\nALTER TABLE `project_agent_workers` ADD `last_active_at` integer;",
  },
  {
    idx: 5,
    tag: "0005_unique_thunderbird",
    when: 1798084390374,
    hash: "c6f4160c44514060c9bbc29a31031f9ddd07770a2c594ae65f2d40f9e8a0bb82",
    sql: "ALTER TABLE `project_agent_workers` ADD `kind` text;",
  },
];
