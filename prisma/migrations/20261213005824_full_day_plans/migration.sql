-- CreateEnum
CREATE TYPE "FullDayTransfer" AS ENUM ('NONE', 'INCLUDED', 'EXTRA');

-- CreateTable
CREATE TABLE "FullDayPlan" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "discountPercent" INTEGER NOT NULL DEFAULT 10,
    "minTours" INTEGER NOT NULL DEFAULT 2,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FullDayPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FullDayBlock" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" JSONB NOT NULL,
    "destination" TEXT NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "optional" BOOLEAN NOT NULL DEFAULT true,
    "transfer" "FullDayTransfer" NOT NULL DEFAULT 'NONE',
    "transferMinutes" INTEGER,
    "transferUsdCents" INTEGER,
    "transferPenCents" INTEGER,

    CONSTRAINT "FullDayBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FullDayBlockTour" (
    "blockId" TEXT NOT NULL,
    "tourRefId" TEXT NOT NULL,

    CONSTRAINT "FullDayBlockTour_pkey" PRIMARY KEY ("blockId","tourRefId")
);

-- CreateIndex
CREATE UNIQUE INDEX "FullDayPlan_slug_key" ON "FullDayPlan"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "FullDayBlock_planId_position_key" ON "FullDayBlock"("planId", "position");

-- AddForeignKey
ALTER TABLE "FullDayBlock" ADD CONSTRAINT "FullDayBlock_planId_fkey" FOREIGN KEY ("planId") REFERENCES "FullDayPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FullDayBlockTour" ADD CONSTRAINT "FullDayBlockTour_blockId_fkey" FOREIGN KEY ("blockId") REFERENCES "FullDayBlock"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FullDayBlockTour" ADD CONSTRAINT "FullDayBlockTour_tourRefId_fkey" FOREIGN KEY ("tourRefId") REFERENCES "TourRef"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
