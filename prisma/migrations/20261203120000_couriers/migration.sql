-- CreateEnum
CREATE TYPE "Courier" AS ENUM ('PATHAO', 'STEADFAST');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "courier" "Courier",
ADD COLUMN     "courierCodAmount" DECIMAL(12,2),
ADD COLUMN     "courierConsignmentId" TEXT,
ADD COLUMN     "courierFee" DECIMAL(12,2),
ADD COLUMN     "courierSentAt" TIMESTAMP(3),
ADD COLUMN     "courierStatus" TEXT,
ADD COLUMN     "courierTrackingCode" TEXT,
ADD COLUMN     "courierUpdatedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "courier_events" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "courier" "Courier" NOT NULL,
    "status" TEXT NOT NULL,
    "message" TEXT,
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_events_orderId_createdAt_idx" ON "courier_events"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "orders_courier_courierConsignmentId_key" ON "orders"("courier", "courierConsignmentId");

-- AddForeignKey
ALTER TABLE "courier_events" ADD CONSTRAINT "courier_events_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

