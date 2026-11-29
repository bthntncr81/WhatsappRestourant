-- Customer asked for a person (28.11.2026): panel alert + one busy notice.
-- Additive only: nullable columns and one column with a default.
ALTER TABLE "conversations" ADD COLUMN "humanRequestedAt" TIMESTAMP(3);
ALTER TABLE "conversations" ADD COLUMN "humanSeenAt" TIMESTAMP(3);
ALTER TABLE "conversations" ADD COLUMN "humanRepliedAt" TIMESTAMP(3);
ALTER TABLE "conversations" ADD COLUMN "humanBusyNoticeAt" TIMESTAMP(3);
ALTER TABLE "conversations" ADD COLUMN "humanClosedAt" TIMESTAMP(3);
CREATE INDEX "conversations_humanRequestedAt_idx" ON "conversations"("humanRequestedAt");
ALTER TABLE "tenants" ADD COLUMN "humanBusyMinutes" INTEGER NOT NULL DEFAULT 3;
