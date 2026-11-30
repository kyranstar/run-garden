-- 0041: LifeOS build 2b-A (the spec review's §3: research runs on run-garden's server). lifeos_research_runs: one row per research run the owner's phone asked for, keyed by the phone's own run id (a repeated create is the same run), with its account, the phone's opaque request ref, its status (active, stepping — a step's claim — ready, stopped, expired or failed) and why it ended; its content — the request's scrubbed words (input), the model conversation (messages), the pages its searches returned (seen) and the checked result — deleted at pickup + 24 hours, and in any case 7 days after it ended (purged_at says when); its IDs-only telemetry (calls, searches, repairs, retries, takeovers, cost, the checker's warning codes, the times); its $6 ceiling and its 30-minute expiry. Costs stay in llm_usage. Purely additive: one new table and two indexes, no backfill, no existing table touched. Rolling the code back leaves the table idle — but the older code's delete-all doesn't know it, so after a rollback an account's delete-all leaves its rows here (the request's words for up to 7 days): delete that account's rows by user_id by hand, or roll forward; dropping the table is a migration of its own.
CREATE TABLE `lifeos_research_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`ref` text NOT NULL,
	`status` text NOT NULL,
	`stop_reason` text,
	`input` text,
	`messages` text,
	`seen` text,
	`result` text,
	`warnings` text DEFAULT '[]' NOT NULL,
	`calls` integer DEFAULT 0 NOT NULL,
	`searches` integer DEFAULT 0 NOT NULL,
	`repairs` integer DEFAULT 0 NOT NULL,
	`retries` integer DEFAULT 0 NOT NULL,
	`takeovers` integer DEFAULT 0 NOT NULL,
	`cost_micros` integer DEFAULT 0 NOT NULL,
	`ceiling_micros` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`finished_at` text,
	`picked_up_at` text,
	`purged_at` text
);
--> statement-breakpoint
CREATE INDEX `lifeos_research_runs_user_status_idx` ON `lifeos_research_runs` (`user_id`,`status`);
--> statement-breakpoint
CREATE INDEX `lifeos_research_runs_ref_idx` ON `lifeos_research_runs` (`user_id`,`ref`);
