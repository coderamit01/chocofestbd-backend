-- AlterTable
ALTER TABLE "products" ADD COLUMN "boughtTogetherAuto" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "product_bought_together" (
    "productId" TEXT NOT NULL,
    "relatedId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "product_bought_together_pkey" PRIMARY KEY ("productId","relatedId")
);

-- CreateIndex
CREATE INDEX "product_bought_together_relatedId_idx" ON "product_bought_together"("relatedId");

-- AddForeignKey
ALTER TABLE "product_bought_together" ADD CONSTRAINT "product_bought_together_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_bought_together" ADD CONSTRAINT "product_bought_together_relatedId_fkey" FOREIGN KEY ("relatedId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
