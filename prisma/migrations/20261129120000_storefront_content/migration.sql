ALTER TABLE "coupons" ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "faqs" ADD COLUMN "topic" TEXT;

CREATE INDEX "coupons_isPublic_isActive_deletedAt_idx" ON "coupons"("isPublic", "isActive", "deletedAt");
