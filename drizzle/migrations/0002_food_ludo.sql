-- A room lasts one day. Invite IDs and seat credentials are separate capabilities.
create table mealdeck_private.food_ludo_rooms (
  id uuid primary key,
  host uuid not null,
  guest uuid,
  pieces integer[] not null default array[-1,-1,-1,-1,-1,-1,-1,-1],
  turn integer not null default 0,
  die integer not null default 0,
  revision integer not null default 0,
  winner integer,
  notice text not null default 'Waiting for the other kitchen.',
  expires timestamptz not null default now() + interval '1 day'
);
create index food_ludo_expiry on mealdeck_private.food_ludo_rooms(expires);
alter table mealdeck_private.food_ludo_rooms enable row level security;
revoke all on mealdeck_private.food_ludo_rooms from public, anon, authenticated;
create function public.mealdeck_food_ludo(
  room_id uuid, seat_key uuid, action text, expected_revision integer default -1, piece integer default -1
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r mealdeck_private.food_ludo_rooms;
  seat integer;
  roll integer;
  pos integer;
  tile integer;
  idx integer;
  i integer;
  movable boolean := false;
begin
  if seat_key is null or room_id is null or seat_key = room_id then raise exception 'Invalid room.'; end if;
  if action = 'create' then
    delete from mealdeck_private.food_ludo_rooms where id in
      (select id from mealdeck_private.food_ludo_rooms where expires < now() limit 32);
    insert into mealdeck_private.food_ludo_rooms(id,host) values(room_id,seat_key) on conflict do nothing;
  end if;
  if action = 'read' then
    select * into r from mealdeck_private.food_ludo_rooms where id=room_id and expires>now();
  else
    select * into r from mealdeck_private.food_ludo_rooms where id=room_id and expires>now() for update;
  end if;
  if r.id is null then raise exception 'Room expired or unavailable.'; end if;
  if action='join' and r.guest is null and seat_key<>r.host then
    update mealdeck_private.food_ludo_rooms set guest=seat_key, revision=revision+1,
      notice='Both kitchens are ready. Burger rolls first.' where id=r.id returning * into r;
  end if;
  seat := case when r.host=seat_key then 0 when r.guest=seat_key then 1 else null end;
  if seat is null then raise exception 'This room has no available seat.'; end if;
  if action in ('roll','move') then
    if r.guest is null or r.turn<>seat or r.winner is not null or expected_revision is distinct from r.revision then
      raise exception 'Turn changed. Refresh the board.';
    end if;
    if action='roll' then
      if r.die<>0 then raise exception 'Choose a piece first.'; end if;
      roll := 1+floor(random()*6)::int;
      r.die := roll;
      for i in 1..4 loop
        pos := r.pieces[seat*4+i];
        movable := movable or (pos=-1 and roll=6) or (pos>=0 and pos+roll<=56);
      end loop;
      r.notice := format('%s rolled %s.',case when seat=0 then 'Burger' else 'Pizza' end, roll);
      if not movable then
        r.die:=0;
        if roll<>6 then r.turn:=1-seat; end if;
        r.notice:=r.notice || ' No piece can move.';
      end if;
    else
      if piece is null or piece not between 0 and 3 or r.die=0 then raise exception 'Choose a legal move.'; end if;
      idx:=seat*4+piece+1;
      pos:=r.pieces[idx];
      if (pos=-1 and r.die<>6) or pos+r.die>56 then raise exception 'Choose a legal move.'; end if;
      pos:=case when pos=-1 then 0 else pos+r.die end;
      r.pieces[idx]:=pos;
      tile:=(pos+seat*26)%52;
      r.notice:=format('Piece %s moved.',piece+1);
      if pos<=50 and tile not in (0,8,13,21,26,34,39,47) then
        for i in (1-seat)*4+1..(1-seat)*4+4 loop
          if r.pieces[i] between 0 and 50 and (r.pieces[i]+(1-seat)*26)%52=tile then
            r.pieces[i]:=-1;
            r.notice:='Capture! An opposing piece returns to its kitchen.';
          end if;
        end loop;
      end if;
      if r.pieces[seat*4+1:seat*4+4]=array[56,56,56,56] then r.winner:=seat; end if;
      if r.die<>6 then r.turn:=1-seat; end if;
      r.die:=0;
    end if;
    update mealdeck_private.food_ludo_rooms set pieces=r.pieces, turn=r.turn, die=r.die,
      winner=r.winner,notice=r.notice,revision=revision+1 where id=r.id returning * into r;
  elsif action not in ('create','join','read') or action is null then raise exception 'Unknown action.';
  end if;
  return jsonb_build_object('seat',seat,'ready',r.guest is not null,'pieces',r.pieces,
    'turn',r.turn,'die',r.die,'winner',r.winner,'revision',r.revision,'notice',r.notice);
end
$$;
revoke all on function public.mealdeck_food_ludo(uuid,uuid,text,integer,integer) from public;
grant execute on function public.mealdeck_food_ludo(uuid,uuid,text,integer,integer) to anon,authenticated;
notify pgrst,'reload schema';
