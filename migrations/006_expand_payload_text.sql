alter table source_last_good add column if not exists payload_text text;
alter table source_last_good add column if not exists input_hash text;

do $$
begin
  if exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'source_last_good'
       and column_name = 'payload'
       and data_type = 'text'
  ) then
    update source_last_good
       set payload_text = payload
     where payload_text is null;
    alter table source_last_good
      alter column payload type jsonb
      using payload::jsonb;
  else
    update source_last_good
       set payload_text = payload::text
     where payload_text is null;
  end if;
end $$;
