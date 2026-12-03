-- The first byte of a random v4 UUID contains eight random bits. Discard the
-- incomplete bucket so each accepted face has exactly the same number of inputs.
create function mealdeck_private.food_ludo_random_index(outcomes integer)
returns integer language plpgsql volatile strict set search_path='' as $$
declare
  sample integer;
begin
  if outcomes not between 2 and 6 then raise exception 'Invalid outcome count'; end if;
  loop
    sample := get_byte(uuid_send(gen_random_uuid()),0);
    if sample < 256 - (256 % outcomes) then return sample % outcomes; end if;
  end loop;
end $$;
revoke all on function mealdeck_private.food_ludo_random_index(integer) from public;

-- Keep the deployed turn engine and its grants intact. Abort if its random
-- draws have changed since the house-rules migration was written.
do $$
declare
  definition text := pg_get_functiondef('public.mealdeck_food_ludo_dice(uuid,uuid,text,integer,integer,integer,integer,text,text)'::regprocedure);
  old_dice text := 'array[1+floor(random()*6)::integer,1+floor(random()*6)::integer]';
  old_seat text := 'floor(random()*r.capacity)::int';
begin
  if strpos(definition,old_dice)=0 or strpos(definition,old_seat)=0 then
    raise exception 'Review the Food Ludo turn engine before updating random draws';
  end if;
  execute replace(replace(definition,old_dice,
    'array[1+mealdeck_private.food_ludo_random_index(6),1+mealdeck_private.food_ludo_random_index(6)]'),
    old_seat,'mealdeck_private.food_ludo_random_index(r.capacity)');
end $$;
