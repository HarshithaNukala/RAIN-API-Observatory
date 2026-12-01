CREATE TABLE "billing_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"provider" varchar(24) NOT NULL,
	"provider_session_id" varchar(160) NOT NULL,
	"plan_tier" varchar(16) NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" varchar(8) DEFAULT 'usd' NOT NULL,
	"status" varchar(16) DEFAULT 'PENDING' NOT NULL,
	"idempotency_key" varchar(120),
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp (3) with time zone,
	CONSTRAINT "billing_orders_provider_valid" CHECK ("billing_orders"."provider" IN ('STRIPE_TEST', 'SANDBOX')),
	CONSTRAINT "billing_orders_plan_valid" CHECK ("billing_orders"."plan_tier" IN ('FREE', 'PRO')),
	CONSTRAINT "billing_orders_status_valid" CHECK ("billing_orders"."status" IN ('PENDING', 'SUCCEEDED', 'FAILED', 'CANCELED')),
	CONSTRAINT "billing_orders_amount_non_negative" CHECK ("billing_orders"."amount_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "billing_orders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing_subscriptions" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"plan" varchar(16) DEFAULT 'FREE' NOT NULL,
	"status" varchar(16) DEFAULT 'ACTIVE' NOT NULL,
	"provider_customer_id" varchar(120),
	"provider_subscription_id" varchar(120),
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_subscriptions_plan_valid" CHECK ("billing_subscriptions"."plan" IN ('FREE', 'PRO')),
	CONSTRAINT "billing_subscriptions_status_valid" CHECK ("billing_subscriptions"."status" IN ('ACTIVE', 'PAST_DUE', 'CANCELED'))
);
--> statement-breakpoint
ALTER TABLE "billing_subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "billing_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" varchar(24) NOT NULL,
	"provider_event_id" varchar(160) NOT NULL,
	"event_type" varchar(80) NOT NULL,
	"order_id" uuid,
	"signature_verified" boolean NOT NULL,
	"payload_hash" varchar(64) NOT NULL,
	"processed_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_webhook_events_provider_valid" CHECK ("billing_webhook_events"."provider" IN ('STRIPE_TEST', 'SANDBOX'))
);
--> statement-breakpoint
ALTER TABLE "billing_webhook_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "scheduled_jobs" (
	"name" varchar(64) PRIMARY KEY NOT NULL,
	"cron_expression" varchar(64) NOT NULL,
	"timezone" varchar(64) DEFAULT 'UTC' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp (3) with time zone,
	"lease_token" uuid,
	"last_run_at" timestamp (3) with time zone,
	"last_status" varchar(16),
	"last_error" text,
	"run_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduled_jobs_lease_complete" CHECK (("scheduled_jobs"."lease_until" IS NULL) = ("scheduled_jobs"."lease_token" IS NULL)),
	CONSTRAINT "scheduled_jobs_run_count_non_negative" CHECK ("scheduled_jobs"."run_count" >= 0),
	CONSTRAINT "scheduled_jobs_last_status_valid" CHECK ("scheduled_jobs"."last_status" IS NULL OR "scheduled_jobs"."last_status" IN ('SUCCEEDED', 'FAILED'))
);
--> statement-breakpoint
ALTER TABLE "scheduled_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "billing_orders" ADD CONSTRAINT "billing_orders_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_subscriptions" ADD CONSTRAINT "billing_subscriptions_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_webhook_events" ADD CONSTRAINT "billing_webhook_events_order_id_billing_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."billing_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_orders_session_uq" ON "billing_orders" USING btree ("provider_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_orders_owner_idempotency_uq" ON "billing_orders" USING btree ("owner_id","idempotency_key") WHERE "billing_orders"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "billing_orders_owner_created_idx" ON "billing_orders" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_webhook_events_provider_event_uq" ON "billing_webhook_events" USING btree ("provider","provider_event_id");--> statement-breakpoint
CREATE INDEX "scheduled_jobs_due_idx" ON "scheduled_jobs" USING btree ("enabled","next_run_at");