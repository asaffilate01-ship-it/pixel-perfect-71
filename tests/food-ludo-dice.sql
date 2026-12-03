begin;
do $$
declare
  room uuid; keys uuid[]:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  b jsonb; m jsonb; actor uuid; rev integer; steps integer; options jsonb;
begin
 for size in 2..4 loop
  room:=gen_random_uuid();
  b:=public.mealdeck_food_ludo_dice(room,keys[1],'create',-1,-1,size);
  if jsonb_array_length(b->'pieces')<>size*4 then raise exception 'Each kitchen must have four pieces'; end if;
  for i in 2..size loop b:=public.mealdeck_food_ludo_dice(room,keys[i],'join'); end loop;
  b:=public.mealdeck_food_ludo_dice(room,keys[1],'agree',(b->>'revision')::int);
  b:=public.mealdeck_food_ludo_dice(room,keys[2],'configure',(b->>'revision')::int,-1,size,0,'entry','double-six');
  if b->'agreed'<>'[]'::jsonb then raise exception 'Agreement survived a change'; end if;
  begin
    perform public.mealdeck_food_ludo_dice(room,keys[1],'roll',(b->>'revision')::int);
    raise exception using errcode='XX000',message='Rolled before agreement';
  exception when raise_exception then null;
  end;
  if size=3 then
    b:=public.mealdeck_food_ludo_dice(room,keys[2],'configure',(b->>'revision')::int,-1,size,0,'movement','sum');
    b:=public.mealdeck_food_ludo_dice(room,keys[2],'configure',(b->>'revision')::int,-1,size,0,'entry','five');
  end if;
  for i in 1..size loop b:=public.mealdeck_food_ludo_dice(room,keys[i],'agree',(b->>'revision')::int); end loop;
  if not (b->>'ready')::boolean then raise exception 'Unanimous room did not start'; end if;
  begin
    perform public.mealdeck_food_ludo_dice(room,keys[1],'configure',(b->>'revision')::int,-1,size,0,'safe','none');
    raise exception using errcode='XX000',message='Changed rules after start';
  exception when raise_exception then null;
  end;
  if size=2 then
    update mealdeck_private.food_ludo_dice_rooms set dice=array[6,2],remaining=3 where id=room;
    b:=public.mealdeck_food_ludo_dice(room,keys[1],'read');
    if b->'options'<>'[]'::jsonb then raise exception 'Single six released under double-six rules'; end if;
    update mealdeck_private.food_ludo_dice_rooms set dice=array[6,6] where id=room;
    b:=public.mealdeck_food_ludo_dice(room,keys[1],'move',(b->>'revision')::int,0,size,3);
    if b->'pieces'->>0<>'0' or (b->>'remaining')::int<>0 then raise exception 'Double-six release failed'; end if;
  end if;
  steps:=0;
  while b->>'winner' is null loop
    actor:=keys[(b->>'turn')::int+1];
    rev:=(b->>'revision')::int;
    if (b->>'remaining')::int=0 then b:=public.mealdeck_food_ludo_dice(room,actor,'roll',rev);
    else
      m:=b->'options'->0;
      b:=public.mealdeck_food_ludo_dice(room,actor,'move',rev,(m->>'piece')::int,size,(m->>'mask')::int);
    end if;
    if jsonb_array_length(b->'dice')<>2 then raise exception 'Incorrect dice count'; end if;
    steps:=steps+1; if steps>15000 then raise exception 'Game stuck'; end if;
  end loop;
  for token in 0..3 loop
    if (b->'pieces'->>((b->>'winner')::int*4+token))::int<>56 then raise exception 'Winner has unserved pieces'; end if;
  end loop;
  foreach actor in array keys[1:size] loop
    if public.mealdeck_food_ludo_dice(room,actor,'read')->'pieces'<>b->'pieces' then raise exception 'Final boards differ'; end if;
  end loop;
 end loop;
end $$;
rollback;
