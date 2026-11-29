-- POS push retry (28.11.2026): a failed push to the POS is retried by the worker
-- (1, 5, 15 min), staff are told, the panel shows the state.
-- Additive only: nullable columns and one column with a default.
ALTER TABLE "orders" ADD COLUMN "posPushAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD COLUMN "posPushNextAt" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN "posPushLastError" TEXT;
ALTER TABLE "orders" ADD COLUMN "posPushFailedAt" TIMESTAMP(3);
CREATE INDEX "orders_posPushNextAt_idx" ON "orders"("posPushNextAt");
