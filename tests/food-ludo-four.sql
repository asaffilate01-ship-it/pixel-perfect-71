-- Run after the Food Ludo migrations. Test rooms are rolled back.
begin;
do $$
declare
  room uuid;
  keys uuid[] := array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  board jsonb;
  actor uuid;
  rev integer;
  actions integer:=0;
  piece integer;
  pos integer;
  die integer;
begin
  -- Seat two stacks on shared tile 5 (relative position 44 in a four-seat room).
  if 0=any(mealdeck_private.food_ludo_moves(array[3,-1,-1,-1,44,44,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1],0,3,4)) then
    raise exception 'Passed a rival blockade';
  end if;
  if 0=any(mealdeck_private.food_ludo_moves(array[55,-1,-1,-1,-1,-1,-1,-1],0,2,2)) then
    raise exception 'Overshot home';
  end if;
  for capacity in 2..4 loop
  room:=gen_random_uuid();
  actions:=0;
  board:=public.mealdeck_food_ludo_table(room,keys[1],'create',-1,-1,capacity);
  for i in 2..capacity loop
    if (board->>'ready')::boolean then raise exception 'Table started early'; end if;
    board:=public.mealdeck_food_ludo_table(room,keys[i],'join');
    if (board->>'seat')::integer<>i-1 then raise exception 'Unexpected seat'; end if;
  end loop;
  if not (board->>'ready')::boolean or jsonb_array_length(board->'pieces')<>4*capacity then
    raise exception 'Incorrect piece count at start';
  end if;
  begin
    perform public.mealdeck_food_ludo_table(room,gen_random_uuid(),'join');
    raise exception using errcode='XX000',message='Extra seat admitted';
  exception when raise_exception then null;
  end;
  -- A stale replay or a request from the wrong kitchen cannot advance the game.
  begin
    perform public.mealdeck_food_ludo_table(room,keys[2],'roll',(board->>'revision')::integer);
    raise exception using errcode='XX000',message='Wrong kitchen rolled';
  exception when raise_exception then null;
  end;
  if capacity=4 then
    -- Seat one goes from relative 3 to 5. Seat two's relative 44 is the same cell.
    update mealdeck_private.food_ludo_rooms set die=2,pieces[1]=3,pieces[5]=44 where id=room;
    board:=public.mealdeck_food_ludo_table(room,keys[1],'move',(board->>'revision')::integer,0);
    if (board->'pieces'->>4)::int<>-1 then raise exception 'Missed capture'; end if;
    update mealdeck_private.food_ludo_rooms set turn=0,die=3,pieces[5]=47 where id=room;
    board:=public.mealdeck_food_ludo_table(room,keys[1],'move',(board->>'revision')::integer,0);
    if (board->'pieces'->>4)::int<>47 then raise exception 'Captured on safe star'; end if;
    for attempt in 1..200 loop
      update mealdeck_private.food_ludo_rooms set turn=0,die=0,sixes=2 where id=room;
      board:=public.mealdeck_food_ludo_table(room,keys[1],'roll',(board->>'revision')::integer);
      exit when board->>'notice' like 'Third six%';
    end loop;
    if board->>'notice' not like 'Third six%' or (board->>'turn')::int<>1 or (board->>'die')::int<>0 then
      raise exception 'Third consecutive six must forfeit the roll';
    end if;
  end if;
  while board->>'winner' is null loop
    rev:=(board->>'revision')::integer;
    actor:=keys[(board->>'turn')::integer+1];
    die:=(board->>'die')::integer;
    if die=0 then
      board:=public.mealdeck_food_ludo_table(room,actor,'roll',rev);
    else
      piece:=(board->'legal'->>0)::integer;
      board:=public.mealdeck_food_ludo_table(room,actor,'move',rev,piece);
    end if;
    actions:=actions+1;
    if actions>10000 then raise exception 'Game did not finish'; end if;
  end loop;
  foreach actor in array keys[1:capacity] loop
    if public.mealdeck_food_ludo_table(room,actor,'read')->'pieces'<>board->'pieces' then
      raise exception 'Final boards differ';
    end if;
  end loop;
end loop;
end $$;
rollback;
