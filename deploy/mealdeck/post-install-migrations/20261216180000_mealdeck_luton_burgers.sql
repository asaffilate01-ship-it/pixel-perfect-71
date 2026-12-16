-- Extend the existing reviewed menu and ticket manifests without replacing
-- stock, tenant, station or pricing logic. The three Luton product rows,
-- location rules, modifier links and kitchen routes were provisioned separately.
DO $burgers$
DECLARE
  target regprocedure;
  original text;
  definition text;
  anchor text;
  addition text;
  mapping record;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'mealdeck_private.public_menu_before_included_stock()'::regprocedure,
    'mealdeck_private.meal_components(uuid,jsonb)'::regprocedure
  ] LOOP
    original := pg_get_functiondef(target);
    definition := original;
    FOR mapping IN SELECT * FROM (VALUES
      ('skorch-burgers-beef-smash-deck-double-deal', 'skorch-burgers-beef-smash-deck-flamey-ace'),
      ('skorch-burgers-beef-smash-deck-double-deal', 'skorch-burgers-beef-smash-deck-crunchy-ace'),
      ('tavo-chicken-burgers-twin-crunch', 'tavo-chicken-burgers-flamey-crunch')
    ) AS mapping_rows(template_sku, new_sku) LOOP
      anchor := substring(definition from ('[{]"sku":"' || mapping.template_sku || '"[^{}]*[}]'));
      IF anchor IS NULL OR array_length(string_to_array(definition, anchor), 1) <> 2 THEN
        RAISE EXCEPTION 'Missing or ambiguous burger template in %', target;
      END IF;
      addition := replace(anchor, mapping.template_sku, mapping.new_sku);
      IF position('"' || mapping.new_sku || '"' in definition) = 0 THEN
        definition := replace(definition, anchor, anchor || ',' || addition);
      ELSIF position(addition in definition) = 0 THEN
        RAISE EXCEPTION 'Unexpected burger definition in %', target;
      END IF;
    END LOOP;
    IF definition <> original THEN
      EXECUTE definition;
    END IF;
  END LOOP;
END
$burgers$;
