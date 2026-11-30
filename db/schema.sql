-- Munster U16 Cup: storage table for Supabase.
-- Run once in the Supabase dashboard (SQL Editor). Safe to run again.
-- For a second site in the same Supabase project, replace u16cup_state everywhere below with another
-- name and set SUPABASE_TABLE to that name for that site.

create table if not exists public.u16cup_state (
  id         integer primary key check (id = 1),   -- single row holding the whole dataset
  data       jsonb       not null default '{}'::jsonb,
  version    integer     not null default 0,        -- bumped on every save (optimistic locking)
  updated_at timestamptz not null default now()
);

-- Row level security with no policies: the publishable (anon) key cannot read or write this table.
-- The app uses the secret key on the server, which bypasses RLS.
alter table public.u16cup_state enable row level security;

revoke all on public.u16cup_state from anon, authenticated;
