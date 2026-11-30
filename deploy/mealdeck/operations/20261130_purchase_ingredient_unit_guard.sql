-- Reviewed additive operation for the independent MealDeck database only.
-- A purchase line is a quantity-bearing ingredient reference, including drafts
-- and cancelled orders. Never reinterpret an existing line by changing its unit.
-- This adds no supplier data, accounting entry or stock receipt.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('public.mealdeck_ops_purchase_lines') is null
    or to_regprocedure('mealdeck_private.ingredient_reference_guard()') is null
    or to_regprocedure('mealdeck_private.ingredient_canonical_guard()') is null
  then raise exception 'mealdeck_purchase_unit_wrong_installation'; end if;
  if not exists(select 1 from mealdeck_private.installation where singleton
    and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_purchase_unit_wrong_installation'; end if;
end $guard$;

create index if not exists mealdeck_ingredient_purchase_reference
  on public.mealdeck_ops_purchase_lines(tenant_id,ingredient_id);

-- The UPDATE row lock precedes this volatile trigger. Its reference read sees
-- a purchase writer that committed while the unit edit was waiting.
create or replace function mealdeck_private.ingredient_purchase_unit_guard()
returns trigger language plpgsql volatile security definer set search_path='' as $$
begin
  if new.base_unit is distinct from old.base_unit and exists(
    select 1 from public.mealdeck_ops_purchase_lines
    where tenant_id=old.tenant_id and ingredient_id=old.id)
  then raise exception 'mealdeck_ingredient_unit_in_use' using errcode='22023'; end if;
  return new;
end $$;
revoke all on function mealdeck_private.ingredient_purchase_unit_guard()
  from public,anon,authenticated,service_role;

drop trigger if exists mealdeck_ingredient_purchase_unit_guard on public.mealdeck_ops_ingredients;
create trigger mealdeck_ingredient_purchase_unit_guard
  before update of base_unit on public.mealdeck_ops_ingredients
  for each row execute function mealdeck_private.ingredient_purchase_unit_guard();

-- Existing reference logic holds SHARE on the exact scoped ingredient until
-- commit. It serializes insertion/rebinding against a competing unit editor.
drop trigger if exists mealdeck_ingredient_reference_guard on public.mealdeck_ops_purchase_lines;
create trigger mealdeck_ingredient_reference_guard
  before insert or update on public.mealdeck_ops_purchase_lines
  for each row execute function mealdeck_private.ingredient_reference_guard();

notify pgrst,'reload schema';
commit;
