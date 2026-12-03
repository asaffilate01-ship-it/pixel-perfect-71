do $$ begin
  if to_regprocedure('public.mealdeck_food_ludo_dice(uuid,uuid,text,integer,integer)') is null
     and not exists (select 1 from pg_proc where proname='mealdeck_food_ludo_dice') then
    raise exception 'Food Ludo dice function missing after pending migrations';
  end if;
end $$;