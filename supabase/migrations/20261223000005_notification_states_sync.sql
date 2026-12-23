-- sync_push recomputes deleted_at after every row op (sync_refresh_deleted), but
-- notification_states never had the column, so every reminder state was refused.
alter table public.notification_states add column deleted_at timestamptz;
