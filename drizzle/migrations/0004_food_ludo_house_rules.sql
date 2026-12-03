-- Separate short-lived rooms keep cached single-die clients on their original protocol.
create table mealdeck_private.food_ludo_dice_rooms (like mealdeck_private.food_ludo_rooms including all);
alter table mealdeck_private.food_ludo_dice_rooms enable row level security;
revoke all on mealdeck_private.food_ludo_dice_rooms from public,anon,authenticated;
alter table mealdeck_private.food_ludo_dice_rooms
  add column settings jsonb not null default '{"entry":"six","movement":"split","bonus":"doubles","penalty":"three","safe":"stars","blocks":"on","finish":"exact","capture":"on","reward":"none","gate":"open","starter":"first"}',
  add column captured integer[] not null default '{}',
  add column agreed integer[] not null default '{}',
  add column started boolean not null default false,
  add column dice integer[] not null default '{}',
  add column remaining integer not null default 0,
  add column extra_roll boolean not null default false;
-- Bit mask 1 spends the first die, 2 the second, and 3 both. Only listed actions are legal.
create function mealdeck_private.food_ludo_options(r mealdeck_private.food_ludo_dice_rooms)
returns jsonb language plpgsql immutable set search_path='' as $$
declare
  choices jsonb:='[]'; stride integer:=case when r.capacity=2 then 26 else 13 end;
  pos integer; dest integer; amount integer; tile integer; blocked boolean; eligible boolean;
begin
  if r.remaining=0 or r.winner is not null then return choices; end if;
  for token in 0..3 loop
    pos:=r.pieces[r.turn*4+token+1];
    if pos=56 then continue; end if;
    for mask in 1..3 loop
      if (mask & r.remaining)<>mask then continue; end if;
      amount:=case mask when 1 then r.dice[1] when 2 then r.dice[2] else r.dice[1]+r.dice[2] end;
      if pos=-1 then
        eligible:=case r.settings->>'entry'
          when 'double-six' then mask=3 and r.dice=array[6,6]
          when 'doubles' then mask=3 and r.dice[1]=r.dice[2]
          when 'five' then amount=5
          when 'one-six' then mask<>3 and amount in (1,6)
          else mask<>3 and amount=6 end;
        if not eligible then continue; end if;
        dest:=0;
      else
        if (r.settings->>'movement'='sum' and mask<>3 and not (r.settings->>'finish'='exact' and pos+amount=56)) or
           (r.settings->>'movement'='split' and mask=3) then continue; end if;
        dest:=pos+amount;
        if dest>50 and r.settings->>'gate'='capture' and not r.turn=any(r.captured) then continue; end if;
        if dest>56 and r.settings->>'finish'='exact' then continue; end if;
        dest:=least(56,dest);
      end if;
      blocked:=false;
      if r.settings->>'blocks'='on' then
        for step in pos+1..least(dest,50) loop
          tile:=(step+r.turn*stride)%52;
          if r.settings->>'safe'='stars' and tile in (0,8,13,21,26,34,39,47) then continue; end if;
          for rival in 0..r.capacity-1 loop
            if rival<>r.turn and (select count(*) from unnest(r.pieces[rival*4+1:rival*4+4]) as t(p)
              where p between 0 and 50 and (p+rival*stride)%52=tile)>=2 then blocked:=true; exit; end if;
          end loop;
          exit when blocked;
        end loop;
      end if;
      if not blocked then choices:=choices||jsonb_build_array(jsonb_build_object('piece',token,'mask',mask,'dest',dest)); end if;
    end loop;
  end loop;
  return choices;
end $$;
revoke all on function mealdeck_private.food_ludo_options(mealdeck_private.food_ludo_dice_rooms) from public;
create function public.mealdeck_food_ludo_dice(
  room_id uuid, seat_key uuid, action text, expected_revision integer default -1, piece integer default -1, table_size integer default 2, choice integer default 0, setting text default null, selection text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r mealdeck_private.food_ludo_dice_rooms;
  seat integer;
  occupied integer;
  opponent integer;
  stride integer;
  candidate jsonb;
  options jsonb;
  allowed text[];
  pos integer;
  tile integer;
  idx integer;
  i integer;
  movable boolean := false;
begin
  if seat_key is null or room_id is null or seat_key = room_id then raise exception 'Invalid room.'; end if;
  if action = 'create' then
    if table_size is null or table_size not between 2 and 4 then raise exception 'Choose two, three or four players.'; end if;
    delete from mealdeck_private.food_ludo_dice_rooms where id in
      (select id from mealdeck_private.food_ludo_dice_rooms where expires < now() limit 32);
    insert into mealdeck_private.food_ludo_dice_rooms(id,host,capacity,pieces) values(room_id,seat_key,table_size,array_fill(-1,array[4*table_size])) on conflict do nothing;
  end if;
  if action = 'read' then
    select * into r from mealdeck_private.food_ludo_dice_rooms where id=room_id and expires>now();
  else
    select * into r from mealdeck_private.food_ludo_dice_rooms where id=room_id and expires>now() for update;
  end if;
  if r.id is null then raise exception 'Room expired or unavailable.'; end if;
  seat := array_position(array[r.host,r.guest] || r.extra_seats,seat_key)-1;
  occupied := 1+(r.guest is not null)::integer+cardinality(r.extra_seats);
  stride := case when r.capacity=2 then 26 else 13 end;
  if action='join' and seat is null and occupied<r.capacity then
    seat:=occupied;
    occupied:=occupied+1;
    update mealdeck_private.food_ludo_dice_rooms
      set guest=case when seat=1 then seat_key else guest end,
          extra_seats=case when seat>1 then array_append(extra_seats,seat_key) else extra_seats end,
          revision=revision+1,notice=case when occupied=capacity then 'All kitchens have joined. Agree the rules to start.' else 'Share the invite to fill the table.' end
      where id=r.id returning * into r;
  end if;
  if seat is null then raise exception 'This room has no available seat.'; end if;

  if action not in ('read','create','join') and expected_revision is distinct from r.revision then
    raise exception 'The table changed. Review the latest board.';
  end if;
  if action in ('configure','agree') then
    if r.started then raise exception 'House rules are locked for this game.'; end if;
    if action='configure' then
      allowed:=case setting when 'entry' then array['six','double-six','doubles','five','one-six']
        when 'movement' then array['split','sum'] when 'bonus' then array['six','doubles','none']
        when 'penalty' then array['three','none'] when 'safe' then array['stars','none']
        when 'blocks' then array['on','off'] when 'capture' then array['on','off']
        when 'finish' then array['exact','reach']
        when 'reward' then array['none','capture','finish','either'] when 'gate' then array['open','capture']
        when 'starter' then array['first','random'] else array[]::text[] end;
      if selection is null or not selection=any(allowed) then raise exception 'Unknown rule option.'; end if;
      if (setting='gate' and selection='capture' and r.settings->>'capture'='off') or
         (setting='capture' and selection='off' and r.settings->>'gate'='capture') then
        raise exception 'Capture before home needs captures enabled.';
      end if;
      if r.settings->>setting is distinct from selection then
        r.settings:=jsonb_set(r.settings,array[setting],to_jsonb(selection));
        r.agreed:='{}'; r.notice:='Rules changed. Every kitchen must agree again.';
      end if;
    else
      if not seat=any(r.agreed) then r.agreed:=array_append(r.agreed,seat); end if;
      r.started:=occupied=r.capacity and cardinality(r.agreed)=r.capacity;
      if r.started then
        if r.settings->>'starter'='random' then r.turn:=floor(random()*r.capacity)::int; end if;
        r.notice:=format('Everyone agreed. %s rolls first.',(array['Burger','Pizza','Fries','Taco'])[r.turn+1]);
      end if;
    end if;
  elsif action in ('roll','move') then
    if not r.started or r.turn<>seat or r.winner is not null then raise exception 'Wait for your turn.'; end if;
    if action='roll' then
      if r.remaining<>0 then raise exception 'Spend your dice first.'; end if;
      r.dice:=array[1+floor(random()*6)::integer,1+floor(random()*6)::integer];
      r.remaining:=3;
      r.extra_roll:=case r.settings->>'bonus' when 'six' then 6=any(r.dice)
        when 'doubles' then r.dice[1]=r.dice[2] else false end;
      r.sixes:=case when r.extra_roll then r.sixes+1 else 0 end;
      r.notice:=format('%s rolled %s and %s.',(array['Burger','Pizza','Fries','Taco'])[seat+1],r.dice[1],r.dice[2]);
      if r.settings->>'penalty'='three' and r.sixes=3 then
        r.extra_roll:=false; r.remaining:=0; r.sixes:=0; r.notice:=r.notice||' Third bonus roll forfeited.';
      end if;
    else
      select value into candidate from jsonb_array_elements(mealdeck_private.food_ludo_options(r))
        where (value->>'piece')::int=piece and (value->>'mask')::int=choice;
      if candidate is null then raise exception 'Choose an available piece and die.'; end if;
      pos:=(candidate->>'dest')::int;
      r.pieces[seat*4+piece+1]:=pos;
      r.remaining:=case when r.settings->>'movement'='sum' then 0 else r.remaining & ~choice end;
      tile:=(pos+seat*stride)%52;
      r.notice:=format('Piece %s moved.',piece+1);
      if r.settings->>'capture'='on' and pos<=50 and
        (r.settings->>'safe'='none' or tile not in (0,8,13,21,26,34,39,47)) then
        for i in 1..cardinality(r.pieces) loop
          opponent:=(i-1)/4;
          if opponent<>seat and r.pieces[i] between 0 and 50 and (r.pieces[i]+opponent*stride)%52=tile then
            if not seat=any(r.captured) then r.captured:=array_append(r.captured,seat); end if;
            if r.settings->>'reward' in ('capture','either') then r.extra_roll:=true; end if;
            r.pieces[i]:=-1; r.notice:='Capture! The opposing piece returns to its kitchen.';
          end if;
        end loop;
      end if;
      if pos=56 and r.settings->>'reward' in ('finish','either') then r.extra_roll:=true; end if;
      if r.pieces[seat*4+1:seat*4+4]=array[56,56,56,56] then r.winner:=seat; end if;
    end if;
    if r.remaining<>0 and mealdeck_private.food_ludo_options(r)='[]'::jsonb then
      r.remaining:=0;
      if r.winner is null then r.notice:=r.notice||' No further move.'; end if;
    end if;
    if r.remaining=0 and not r.extra_roll and r.winner is null then r.turn:=(seat+1)%r.capacity; end if;
  elsif action not in ('create','join','read') or action is null then raise exception 'Unknown action.'; end if;
  if action in ('configure','agree','roll','move') then
    update mealdeck_private.food_ludo_dice_rooms set pieces=r.pieces,captured=r.captured,settings=r.settings,agreed=r.agreed,started=r.started,
      dice=r.dice,remaining=r.remaining,extra_roll=r.extra_roll,sixes=r.sixes,turn=r.turn,winner=r.winner,
      notice=r.notice,revision=revision+1 where id=r.id returning * into r;
  end if;
  return jsonb_build_object('seat',seat,'capacity',r.capacity,'occupied',occupied,'ready',r.started,'pieces',r.pieces,
    'settings',r.settings,'agreed',r.agreed,'dice',r.dice,'remaining',r.remaining,'options',mealdeck_private.food_ludo_options(r),
    'turn',r.turn,'winner',r.winner,'revision',r.revision,'notice',r.notice);
end $$;
revoke all on function public.mealdeck_food_ludo_dice(uuid,uuid,text,integer,integer,integer,integer,text,text) from public;
grant execute on function public.mealdeck_food_ludo_dice(uuid,uuid,text,integer,integer,integer,integer,text,text) to anon,authenticated;
notify pgrst,'reload schema';
