-- SET EXPRESSION recomputes the existing artist credits and rebuilds the trigram index.
ALTER TABLE "card_printing" ALTER COLUMN "folded_artist" SET EXPRESSION AS (regexp_replace(lower(regexp_replace(normalize(regexp_replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(translate(COALESCE(data->>'artist', ''), 'ðđøħıĸŀłŉŧÐĐØĦĿŁŦ', 'ddohikllntddohllt'), 'þ', 'th'), 'ß', 'ss'), 'ĳ', 'ij'), 'ŋ', 'ng'), 'œ', 'oe'), 'Þ', 'th'), 'ẞ', 'ss'), 'Ĳ', 'ij'), 'Ŋ', 'ng'), 'Œ', 'oe'), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]', '', 'g'));
