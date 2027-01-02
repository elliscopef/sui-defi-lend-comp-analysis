do $$
begin
  if exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'source_last_good'
       and column_name = 'payload'
       and data_type = 'jsonb'
  ) then
    alter table source_last_good
      alter column payload type text
      using payload::text;
  end if;
end $$;
