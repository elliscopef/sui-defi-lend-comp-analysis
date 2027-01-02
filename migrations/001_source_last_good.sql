create table if not exists source_last_good (
  source_key text primary key,
  payload jsonb not null,
  fetched_at timestamptz not null,
  updated_at timestamptz not null default now()
);
