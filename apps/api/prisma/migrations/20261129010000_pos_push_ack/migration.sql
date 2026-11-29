-- POS alert acknowledged (29.11.2026): staff pressed "Elle girdim" on the panel
-- POS band after entering the order by hand; the alert stops. Additive only.
ALTER TABLE "orders" ADD COLUMN "posPushAcknowledgedAt" TIMESTAMP(3);
