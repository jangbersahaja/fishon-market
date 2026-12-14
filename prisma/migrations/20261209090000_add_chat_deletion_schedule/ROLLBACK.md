# Rollback: 20261209090000_add_chat_deletion_schedule

Run only if the migration was applied and must be undone. Take a backup first.
This forgets which chats are scheduled for deletion; it does not bring back any
chat that was already deleted, so only roll back before chat deletion has run.

```sql
DROP INDEX IF EXISTS "account_deletion_requests_chatDeleteAfter_idx";

ALTER TABLE "account_deletion_requests"
  DROP COLUMN IF EXISTS "chatDeleteAfter",
  DROP COLUMN IF EXISTS "chatDeletedAt";
```

After rolling back the database, also run
`prisma migrate resolve --rolled-back 20261209090000_add_chat_deletion_schedule`
(or remove its row from `_prisma_migrations`).
