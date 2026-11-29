CREATE TABLE `invite` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invite_token_hash_unq` ON `invite` (`token_hash`);--> statement-breakpoint
ALTER TABLE `user` ADD `invited_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `user_operator_unq` ON `user` ((invited_at IS NULL)) WHERE invited_at IS NULL;