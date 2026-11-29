-- Courier fee the bot told the customer (29.11.2026), sent to the POS. Additive only.
ALTER TABLE "orders" ADD COLUMN "deliveryFee" DECIMAL(10,2);
