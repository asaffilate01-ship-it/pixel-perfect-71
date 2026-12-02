alter table mealdeck_private.food_ludo_rooms
  add column capacity integer not null default 2 check (capacity between 2 and 4),
  add column sixes integer not null default 0,
  add column extra_seats uuid[] not null default '{}';
-- Zero-based piece choices. An opposing pair on a shared track cell blocks passage.
create function mealdeck_private.food_ludo_moves(pieces integer[], seat integer, die integer, capacity integer)
returns integer[] language plpgsql immutable set search_path='' as $$
declare
  stride integer:=case when capacity=2 then 26 else 13 end;
  choices integer[]:='{}'; origin integer; dest integer; step integer; tile integer; rival integer;
  blocked boolean;
begin
  if die not between 1 and 6 then return choices; end if;
  for token in 0..3 loop
    origin:=pieces[seat*4+token+1];
    if (origin=-1 and die<>6) or origin+die>56 then continue; end if;
    dest:=case when origin=-1 then 0 else origin+die end;
    blocked:=false;
    for step in origin+1..least(dest,50) loop
      tile:=(step+seat*stride)%52;
      -- Stars and starts are shared shelters; players may pass through freely.
      if tile in (0,8,13,21,26,34,39,47) then continue; end if;
      for rival in 0..capacity-1 loop
        if rival<>seat and (select count(*) from unnest(pieces[rival*4+1:rival*4+4]) as t(pos)
          where pos between 0 and 50 and (pos+rival*stride)%52=tile)>=2 then blocked:=true; exit; end if;
      end loop;
      exit when blocked;
    end loop;
    if not blocked then choices:=array_append(choices,token); end if;
  end loop;
  return choices;
end $$;
revoke all on function mealdeck_private.food_ludo_moves(integer[],integer,integer,integer) from public;
create function public.mealdeck_food_ludo_table(
  room_id uuid, seat_key uuid, action text, expected_revision integer default -1, piece integer default -1, table_size integer default 2
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r mealdeck_private.food_ludo_rooms;
  seat integer;
  occupied integer;
  opponent integer;
  stride integer;
  roll integer;
  pos integer;
  tile integer;
  idx integer;
  i integer;
  movable boolean := false;
begin
  if seat_key is null or room_id is null or seat_key = room_id then raise exception 'Invalid room.'; end if;
  if action = 'create' then
    if table_size is null or table_size not between 2 and 4 then raise exception 'Choose two, three or four players.'; end if;
    delete from mealdeck_private.food_ludo_rooms where id in
      (select id from mealdeck_private.food_ludo_rooms where expires < now() limit 32);
    insert into mealdeck_private.food_ludo_rooms(id,host,capacity,pieces) values(room_id,seat_key,table_size,array_fill(-1,array[4*table_size])) on conflict do nothing;
  end if;
  if action = 'read' then
    select * into r from mealdeck_private.food_ludo_rooms where id=room_id and expires>now();
  else
    select * into r from mealdeck_private.food_ludo_rooms where id=room_id and expires>now() for update;
  end if;
  if r.id is null then raise exception 'Room expired or unavailable.'; end if;
  seat := array_position(array[r.host,r.guest] || r.extra_seats,seat_key)-1;
  occupied := 1+(r.guest is not null)::integer+cardinality(r.extra_seats);
  stride := case when r.capacity=2 then 26 else 13 end;
  if action='join' and seat is null and occupied<r.capacity then
    seat:=occupied;
    occupied:=occupied+1;
    update mealdeck_private.food_ludo_rooms
      set guest=case when seat=1 then seat_key else guest end,
          extra_seats=case when seat>1 then array_append(extra_seats,seat_key) else extra_seats end,
          revision=revision+1,notice=case when occupied=capacity then 'All kitchens are ready. Burger rolls first.' else 'Share the invite to fill the table.' end
      where id=r.id returning * into r;
  end if;
  if seat is null then raise exception 'This room has no available seat.'; end if;
  if action in ('roll','move') then
    if occupied<>r.capacity or r.turn<>seat or r.winner is not null or expected_revision is distinct from r.revision then
      raise exception 'Turn changed. Refresh the board.';
    end if;
    if action='roll' then
      if r.die<>0 then raise exception 'Choose a piece first.'; end if;
      roll := 1+floor(random()*6)::int;
      r.die := roll;
      r.sixes:=case when roll=6 then r.sixes+1 else 0 end;
      movable:=cardinality(mealdeck_private.food_ludo_moves(r.pieces,seat,roll,r.capacity))>0;
      r.notice := format('%s rolled %s.',(array['Burger','Pizza','Fries','Taco'])[seat+1], roll);
      if r.sixes=3 then
        r.die:=0; r.sixes:=0; r.turn:=(seat+1)%r.capacity;
        r.notice:='Third six. The roll is forfeited and play passes.';
      elsif not movable then
        r.die:=0;
        if roll<>6 then r.turn:=(seat+1)%r.capacity; end if;
        r.notice:=r.notice || ' No piece can move.';
      end if;
    else
      if piece is null or piece not between 0 and 3 or r.die=0 then raise exception 'Choose a legal move.'; end if;
      if not piece=any(mealdeck_private.food_ludo_moves(r.pieces,seat,r.die,r.capacity)) then raise exception 'Choose a legal move.'; end if;
      idx:=seat*4+piece+1;
      pos:=r.pieces[idx];
      if (pos=-1 and r.die<>6) or pos+r.die>56 then raise exception 'Choose a legal move.'; end if;
      pos:=case when pos=-1 then 0 else pos+r.die end;
      r.pieces[idx]:=pos;
      tile:=(pos+seat*stride)%52;
      r.notice:=format('Piece %s moved.',piece+1);
      if pos<=50 and tile not in (0,8,13,21,26,34,39,47) then
        for i in 1..cardinality(r.pieces) loop
          opponent:=(i-1)/4;
          if opponent<>seat and r.pieces[i] between 0 and 50 and (r.pieces[i]+opponent*stride)%52=tile then
            r.pieces[i]:=-1;
            r.notice:='Capture! An opposing piece returns to its kitchen.';
          end if;
        end loop;
      end if;
      if r.pieces[seat*4+1:seat*4+4]=array[56,56,56,56] then r.winner:=seat; end if;
      if r.die<>6 then r.turn:=(seat+1)%r.capacity; end if;
      r.die:=0;
    end if;
    update mealdeck_private.food_ludo_rooms set pieces=r.pieces, sixes=r.sixes, turn=r.turn, die=r.die,
      winner=r.winner,notice=r.notice,revision=revision+1 where id=r.id returning * into r;
  elsif action not in ('create','join','read') or action is null then raise exception 'Unknown action.';
  end if;
  return jsonb_build_object('seat',seat,'capacity',r.capacity,'occupied',occupied,'ready',occupied=r.capacity,'pieces',r.pieces,
    'legal',mealdeck_private.food_ludo_moves(r.pieces,r.turn,r.die,r.capacity),'turn',r.turn,'die',r.die,'winner',r.winner,'revision',r.revision,'notice',r.notice);
end
$$;
revoke all on function public.mealdeck_food_ludo_table(uuid,uuid,text,integer,integer,integer) from public;
grant execute on function public.mealdeck_food_ludo_table(uuid,uuid,text,integer,integer,integer) to anon,authenticated;
notify pgrst,'reload schema';

-- Keep previously released clients and their two-seat rooms on the same turn engine.
create or replace function public.mealdeck_food_ludo(
 room_id uuid, seat_key uuid, action text, expected_revision integer default -1, piece integer default -1
) returns jsonb language sql security invoker set search_path='' as $$
 select public.mealdeck_food_ludo_table(room_id,seat_key,action,expected_revision,piece,2)
$$;
