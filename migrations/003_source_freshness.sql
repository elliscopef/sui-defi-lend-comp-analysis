create table if not exists source_freshness (
  source_key text primary key,
  fetched_at timestamptz not null
);
