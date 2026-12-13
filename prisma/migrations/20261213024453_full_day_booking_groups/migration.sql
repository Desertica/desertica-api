-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "groupId" TEXT;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "leadPaymentId" TEXT;

-- CreateTable
CREATE TABLE "BookingGroup" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "currency" "Currency" NOT NULL,
    "discountCents" INTEGER NOT NULL,
    "transferCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingGroup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Booking_groupId_idx" ON "Booking"("groupId");

-- CreateIndex
CREATE INDEX "Payment_leadPaymentId_idx" ON "Payment"("leadPaymentId");

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "BookingGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_leadPaymentId_fkey" FOREIGN KEY ("leadPaymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingGroup" ADD CONSTRAINT "BookingGroup_planId_fkey" FOREIGN KEY ("planId") REFERENCES "FullDayPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
