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
    alter table source_last_good
      alter column payload type jsonb
      using payload::jsonb;
  end if;
end $$;
