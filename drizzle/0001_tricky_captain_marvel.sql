CREATE TABLE "pool_locks" (
	"key" text PRIMARY KEY NOT NULL,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Add columns with safe defaults; legacy rows will be reclassified below.
ALTER TABLE "sentences" ADD COLUMN "topic_norm" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "sentences" ADD COLUMN "status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "sentences" ADD COLUMN "wrong_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sentences" ADD COLUMN "served_at" timestamp with time zone;--> statement-breakpoint
-- Backfill: legacy sentences are marked 'passed' so they stay out of the new pool;
-- topic_norm is computed from the original topic.
UPDATE "sentences" SET "status" = 'passed', "topic_norm" = lower(trim("topic"));--> statement-breakpoint
CREATE INDEX "sentences_pool_idx" ON "sentences" USING btree ("level","topic_norm","length","status","created_at");--> statement-breakpoint
CREATE INDEX "sentences_status_idx" ON "sentences" USING btree ("status");
