-- Delayed chat deletion for account deletion (see .kiro/specs/account-deletion).
-- Hand-written and ADDITIVE ONLY: two nullable columns and one index on the
-- table created by 20261208120000_add_account_deletion. No existing row changes.
-- Do NOT generate this with `prisma migrate dev`.

-- AlterTable
ALTER TABLE "account_deletion_requests"
  ADD COLUMN "chatDeleteAfter" TIMESTAMP(3),
  ADD COLUMN "chatDeletedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "account_deletion_requests_chatDeleteAfter_idx" ON "account_deletion_requests"("chatDeleteAfter");
