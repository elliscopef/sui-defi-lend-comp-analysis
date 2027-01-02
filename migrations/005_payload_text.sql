alter table source_last_good
  alter column payload type text
  using payload::text;
