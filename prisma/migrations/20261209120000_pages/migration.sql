-- CreateTable
CREATE TABLE "pages" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "metaDescription" TEXT NOT NULL DEFAULT '',
    "systemKey" TEXT,
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pages_slug_key" ON "pages"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "pages_systemKey_key" ON "pages"("systemKey");

INSERT INTO "pages" ("id", "title", "slug", "content", "metaDescription", "systemKey", "isPublished", "createdAt", "updatedAt")
SELECT
    gen_random_uuid()::text,
    p.title,
    p.slug,
    COALESCE((SELECT s."value" ->> p.system_key FROM "settings" s WHERE s."key" = 'legal'), ''),
    p.description,
    p.system_key,
    true,
    CURRENT_TIMESTAMP,
    COALESCE((SELECT s."updatedAt" FROM "settings" s WHERE s."key" = 'legal'), CURRENT_TIMESTAMP)
FROM (
    VALUES
        ('terms', 'Terms & conditions', 'terms', 'The terms that apply when you browse and order from ChocoFest BD.'),
        ('privacyPolicy', 'Privacy policy', 'privacy', 'What personal information ChocoFest BD collects, why, and how we keep it safe.'),
        ('returnPolicy', 'Return & refund policy', 'returns', 'How returns, replacements, refunds and cancellations work at ChocoFest BD.'),
        ('deliveryPolicy', 'Delivery policy', 'delivery', 'Delivery areas, charges and timings for ChocoFest BD orders.')
) AS p(system_key, title, slug, description);
