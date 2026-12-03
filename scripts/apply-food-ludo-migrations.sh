#!/usr/bin/env bash
set -euo pipefail
tags=$(jq -er '[.entries[] | select(.tag | contains("food_ludo"))] | sort_by(.idx) | if length == 0 then error("No registered Food Ludo migrations") else .[].tag end' drizzle/migrations/meta/_journal.json)
for tag in $tags; do
  migration=drizzle/migrations/$tag.sql
  migration_time=$(jq -er --arg tag "$tag" '.entries[] | select(.tag == $tag) | .when' drizzle/migrations/meta/_journal.json)
  migration_hash=$(sha256sum "$migration" | cut -d' ' -f1)
  psql --dbname="$PGDATABASE" -X --no-password --set=ON_ERROR_STOP=1 --set=migration="$migration" --set=stamp="$migration_time" --set=digest="$migration_hash" <<'SQL'
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE drizzle.__drizzle_migrations IN SHARE ROW EXCLUSIVE MODE;
SELECT EXISTS(SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at = :stamp AND hash = :'digest') AS installed,
       EXISTS(SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at = :stamp AND hash <> :'digest') AS hash_conflict
\gset
\if :hash_conflict
  DO $$ BEGIN RAISE EXCEPTION 'Conflicting migration already recorded'; END $$;
\endif
\if :installed
  \echo Food Ludo migration already applied.
\else
  \i :migration
  INSERT INTO drizzle.__drizzle_migrations(hash,created_at) VALUES (:'digest', :stamp);
\endif
COMMIT;
SQL
done
