CREATE TABLE `fit_events` (
	`id` integer PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`session_id` text NOT NULL,
	`identity_hash` text NOT NULL,
	`verdict` text NOT NULL,
	`type` text NOT NULL,
	`reason` text NOT NULL,
	`input` text NOT NULL,
	`strike_count` integer NOT NULL,
	`turn` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `fit_messages` (
	`id` integer PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `fit_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `fit_messages_session_idx` ON `fit_messages` (`session_id`,`id`);--> statement-breakpoint
CREATE TABLE `fit_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`strikes` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`closed_at` integer
);
--> statement-breakpoint
CREATE TABLE `identities` (
	`hash` text PRIMARY KEY NOT NULL,
	`offense_count` integer DEFAULT 0 NOT NULL,
	`cooldown_until` integer,
	`permanent_block` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `identities_blocked_idx` ON `identities` (`cooldown_until`) WHERE "identities"."permanent_block" OR "identities"."cooldown_until" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `usage_log` (
	`id` integer PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`kind` text NOT NULL,
	`model` text NOT NULL,
	`ttl` text NOT NULL,
	`cache_write_tokens` integer NOT NULL,
	`cache_read_tokens` integer NOT NULL,
	`input_tokens` integer NOT NULL,
	`output_tokens` integer NOT NULL,
	`cost_usd` real NOT NULL,
	`status` text NOT NULL
);
