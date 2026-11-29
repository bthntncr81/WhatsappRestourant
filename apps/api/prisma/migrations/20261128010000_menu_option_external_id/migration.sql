-- POS id of an option (28.11.2026): sent with the order. Additive only; filled by the next menu sync.
ALTER TABLE "menu_options" ADD COLUMN "externalOptionId" TEXT;
