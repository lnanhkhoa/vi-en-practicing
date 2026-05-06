CREATE TABLE "attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sentence_id" uuid NOT NULL,
	"user_answer" text NOT NULL,
	"score" integer NOT NULL,
	"verdict" text NOT NULL,
	"mistakes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"alternatives" text[] DEFAULT '{}' NOT NULL,
	"timing" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sentences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vn" text NOT NULL,
	"vn_hash" text NOT NULL,
	"reference_en" text NOT NULL,
	"chips" text[] NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"level" text NOT NULL,
	"topic" text DEFAULT '' NOT NULL,
	"length" text NOT NULL,
	"timing" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_sentence_id_sentences_id_fk" FOREIGN KEY ("sentence_id") REFERENCES "public"."sentences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attempts_sentence_id_idx" ON "attempts" USING btree ("sentence_id");--> statement-breakpoint
CREATE INDEX "attempts_created_at_idx" ON "attempts" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sentences_vn_hash_uq" ON "sentences" USING btree ("vn_hash");--> statement-breakpoint
CREATE INDEX "sentences_created_at_idx" ON "sentences" USING btree ("created_at");