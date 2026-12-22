# Rollback: 20261208120000_add_account_deletion

Run only if the migration was applied and must be undone. Take a backup first.
This destroys all rows in `account_deletion_requests` and the new `User`
columns. It does not undo anything the purge worker already anonymized, so only
roll back before purge has ever been enabled.

```sql
DROP INDEX IF EXISTS "account_deletion_requests_one_open_per_user";
DROP TABLE IF EXISTS "account_deletion_requests";
DROP INDEX IF EXISTS "User_accountStatus_idx";

ALTER TABLE "User"
  DROP COLUMN IF EXISTS "accountStatus",
  DROP COLUMN IF EXISTS "deletionRequestedAt",
  DROP COLUMN IF EXISTS "deletionScheduledFor",
  DROP COLUMN IF EXISTS "deletedAt",
  DROP COLUMN IF EXISTS "sessionVersion";

DROP TYPE IF EXISTS "AccountDeletionOutcome";
DROP TYPE IF EXISTS "AccountDeletionStatus";
DROP TYPE IF EXISTS "AccountStatus";
```

PostgreSQL cannot remove a value from an enum, so `EmailType.ACCOUNT_DELETION`
stays after a rollback. It is harmless.

After rolling back the database, also remove the row for this migration from
`_prisma_migrations` (or `prisma migrate resolve --rolled-back
20261208120000_add_account_deletion`).
