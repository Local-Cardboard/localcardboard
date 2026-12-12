SET TIME ZONE 'UTC';

SELECT hash || '  drizzle/' || name || '/migration.sql'
FROM drizzle.__drizzle_migrations ORDER BY id
\g :migrations

SELECT 'shop', count(*),
  sha256(string_agg(sha256(convert_to(s::text, 'UTF8')), ''::bytea ORDER BY id))
FROM shop s;

-- The other printing columns are generated from these inputs.
SELECT 'card_printing', count(*),
  sha256(string_agg(sha256(convert_to((data, missing_since, created_at, updated_at)::text, 'UTF8')),
    ''::bytea ORDER BY scryfall_id))
FROM card_printing;

SELECT 'stock_line', count(*),
  sha256(string_agg(sha256(convert_to(l::text, 'UTF8')),
    ''::bytea ORDER BY shop_id, scryfall_id, finish, condition, lang))
FROM stock_line l;

SELECT 'stock_arrival', count(*),
  sha256(string_agg(sha256(convert_to(a::text, 'UTF8')), ''::bytea ORDER BY shop_id, source))
FROM stock_arrival a;

SELECT 'shop_click', count(*),
  sha256(string_agg(sha256(convert_to(c::text, 'UTF8')),
    ''::bytea ORDER BY clicked_at, shop_id, page, scryfall_id))
FROM shop_click c;
