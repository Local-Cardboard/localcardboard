use crate::format::{Place, Snapshot, Writer};
use crate::{Error, Result};

/// True for a section holding one row per printing.
pub fn is_printing_column(name: &str) -> bool {
    (name.starts_with("p.") && !name.starts_with("p.illus_")) || name.starts_with("rank.")
}

fn permute<T: Copy>(rows: &mut Vec<T>, order: &[u32]) {
    *rows = order.iter().map(|&i| rows[i as usize]).collect();
}

macro_rules! sections {
    (
        $(#[$doc:meta])* $owned:ident / $view:ident {
            $($(#[$field_doc:meta])* $field:ident: $ty:ty = $name:literal,)*
        }
    ) => {
        $(#[$doc])*
        #[derive(Default)]
        pub struct $owned {
            $($(#[$field_doc])* pub $field: Vec<$ty>,)*
        }

        $(#[$doc])*
        pub struct $view<'a> {
            $($(#[$field_doc])* pub $field: &'a [$ty],)*
        }

        impl $owned {
            pub fn write(&self, writer: &mut Writer) -> Result<()> {
                $(writer.put($name, &self.$field)?;)*
                Ok(())
            }

            pub fn view(&self) -> $view<'_> {
                $view { $($field: &self.$field,)* }
            }

            /// Gives every empty section `chosen` names `rows` rows of zeros.
            #[cfg(test)]
            pub fn fill_empty(&mut self, chosen: impl Fn(&str) -> bool, rows: usize) {
                $(if chosen($name) && self.$field.is_empty() {
                    self.$field = vec![bytemuck::Zeroable::zeroed(); rows];
                })*
            }

            /// Moves row `order[at]` to `at` in every section `chosen` names.
            pub fn permute_rows(&mut self, chosen: impl Fn(&str) -> bool, order: &[u32]) {
                $(if chosen($name) {
                    permute(&mut self.$field, order);
                })*
            }
        }

        impl<'a> $view<'a> {
            pub fn load(snapshot: &'a Snapshot) -> Result<Self> {
                Self::at(snapshot, &Self::places(snapshot)?)
            }

            /// Each section's place, in field order, for `at`.
            pub fn places(snapshot: &Snapshot) -> Result<Vec<Place>> {
                Ok(vec![$(snapshot.place::<$ty>($name)?,)*])
            }

            /// The view at the places `places` found in this snapshot.
            pub fn at(snapshot: &'a Snapshot, places: &[Place]) -> Result<Self> {
                let mut places = places.iter().copied();
                let mut next = || places.next().ok_or_else(|| Error("too few section places".to_owned()));
                Ok(Self { $($field: snapshot.at(next()?)?,)* })
            }

            pub fn lengths(&self) -> Vec<(&'static str, usize)> {
                vec![$(($name, self.$field.len()),)*]
            }
        }
    };
}

sections! {
    /// Printings are in name order, a card's together (see builder::order).
    CardSections / CardView {
        str_off: u32 = "str.off",
        str_bytes: u8 = "str.bytes",
        str_flags: u8 = "str.flags",
        tup_off: u32 = "tup.off",
        tup_items: i32 = "tup.items",
        ntup_off: u32 = "ntup.off",
        ntup_items: f64 = "ntup.items",

        p_sid: [u8; 16] = "p.sid",
        p_card: u32 = "p.card",
        p_oracle_null: u8 = "p.oracle_null",
        p_name: i32 = "p.name",
        /// Each printing's row as a reply holds it, up to whether it's in stock.
        row_off: u32 = "row.off",
        row_json: u8 = "row.json",
        /// Each printing's images as a reply holds them: a quoted, escaped string, or null.
        image_off: u32 = "image.off",
        image_json: u8 = "image.json",
        p_name_rank: u32 = "p.name_rank",
        p_set_code: i32 = "p.set_code",
        p_own_set: i32 = "p.own_set",
        p_collector_number: i32 = "p.collector_number",
        p_collector_value: f64 = "p.collector_value",
        p_setnum_rank: u32 = "p.setnum_rank",
        p_released: i32 = "p.released",
        p_spoiled: i32 = "p.spoiled",
        p_year: i32 = "p.year",
        p_lang: i32 = "p.lang",
        p_promo: u8 = "p.promo",
        p_rarity: i32 = "p.rarity",
        p_edhrec: i32 = "p.edhrec",
        p_penny: i32 = "p.penny",
        p_rarity_place: i32 = "p.rarity_place",
        p_artist_rank: i32 = "p.artist_rank",
        p_is_default: u8 = "p.is_default",
        p_ub: u8 = "p.ub",
        p_price: i64 = "p.price",
        p_price_nonfoil: i64 = "p.price_nonfoil",
        p_price_foil: i64 = "p.price_foil",
        p_price_etched: i64 = "p.price_etched",
        p_mv1: f64 = "p.mv1",
        p_power: f64 = "p.power",
        p_toughness: f64 = "p.toughness",
        p_colour_place: i32 = "p.colour_place",
        p_art_key: i32 = "p.art_key",
        p_type_line: i32 = "p.type_line",
        p_f_oracle: i32 = "p.f_oracle",
        p_f_full: i32 = "p.f_full",
        p_f_tilde: i32 = "p.f_tilde",
        p_f_tilde_full: i32 = "p.f_tilde_full",
        p_f_flavor: i32 = "p.f_flavor",
        p_front_flavor: i32 = "p.front_flavor",
        p_layout: i32 = "p.layout",
        p_folded_keywords: i32 = "p.folded_keywords",
        p_folded_artist: i32 = "p.folded_artist",
        p_artist_count: i32 = "p.artist_count",
        p_watermarks: i32 = "p.watermarks",
        p_border: i32 = "p.border",
        p_face_colors: i32 = "p.face_colors",
        p_color_identity: i32 = "p.color_identity",
        p_produced_mana: i32 = "p.produced_mana",
        p_f_mv: i32 = "p.f_mv",
        p_f_pow: i32 = "p.f_pow",
        p_f_tou: i32 = "p.f_tou",
        p_f_loy: i32 = "p.f_loy",
        p_f_cost: i32 = "p.f_cost",
        p_f_perm_cost: i32 = "p.f_perm_cost",
        p_games: i32 = "p.games",
        p_exact_names: i32 = "p.exact_names",
        p_flavor_present: u8 = "p.flavor_present",
        p_flavor_folded: i32 = "p.flavor_folded",
        p_name_matched: i32 = "p.name_matched",
        p_flavor_whole_matched: i32 = "p.flavor_whole_matched",
        p_name_phrase: i32 = "p.name_phrase",
        p_flavor_front_phrase: i32 = "p.flavor_front_phrase",
        p_folded_name: i32 = "p.folded_name",
        p_illus_off: u32 = "p.illus_off",
        p_illus_items: u32 = "p.illus_items",

        bits_shown: u64 = "bits.shown",
        bits_extra: u64 = "bits.extra",
        bits_also_a: u64 = "bits.also_a",

        rank_tail: u32 = "rank.tail",
        rank_oldest: u32 = "rank.oldest",
        rank_newest: u32 = "rank.newest",
        rank_promo: u32 = "rank.promo",
        rank_atypical: u32 = "rank.atypical",

        illus_print_off: u32 = "illus.print_off",
        illus_print_items: u32 = "illus.print_items",

        cn_ids: u32 = "cn.ids",
        cn_off: u32 = "cn.off",
        cn_bytes: u8 = "cn.bytes",

        card_key: [u8; 16] = "card.key",
        card_rank: u32 = "card.rank",
        card_prints: i32 = "card.prints",
        card_paper_prints: i32 = "card.paper_prints",
        card_sets: i32 = "card.sets",
        card_paper_sets: i32 = "card.paper_sets",
        card_illustrations: i32 = "card.illustrations",

        tag_id: [u8; 16] = "tag.id",
        tag_name_keys: u32 = "tag.name_keys",
        tag_name_off: u32 = "tag.name_off",
        tag_name_items: u32 = "tag.name_items",
        tag_child_off: u32 = "tag.child_off",
        tag_child_items: u32 = "tag.child_items",
        tag_card_off: u32 = "tag.card_off",
        tag_card_items: u32 = "tag.card_items",
        tag_illus_off: u32 = "tag.illus_off",
        tag_illus_items: u32 = "tag.illus_items",

        closed_true: u64 = "closed.true",
        closed_null_index: i32 = "closed.null_index",
        closed_null: u64 = "closed.null",

        name_card: u32 = "name.card",
        name_name: i32 = "name.name",
        name_face: i32 = "name.face",
        name_folded: i32 = "name.folded",
        name_spaced: i32 = "name.spaced",
        name_name_matched: i32 = "name.name_matched",
        name_prior: i32 = "name.prior",
        name_face_place: i32 = "name.face_place",
        name_face_length: i32 = "name.face_length",
        name_front: u8 = "name.front",
        name_kind: u8 = "name.kind",
        name_sets: u16 = "name.sets",
        name_game_changer: u8 = "name.game_changer",
        name_word_count: u8 = "name.word_count",
        /// Each name's place in popularity order, and the name at each place.
        name_rank: u16 = "name.rank",
        name_by_rank: u16 = "name.by_rank",
        /// Places of the names, ordered by folded name, then place.
        name_by_folded: u16 = "name.by_folded",

        /// Names without a leading "the", ordered by that text, then place.
        sug_stripped_text: i32 = "sug.stripped.text",
        sug_stripped_rank: u16 = "sug.stripped.rank",
        /// Each name's acronyms, ordered by acronym, then place. Spoken is 1 for an
        /// acronym other than the name's first.
        sug_acronym_text: i32 = "sug.acronym.text",
        sug_acronym_rank: u16 = "sug.acronym.rank",
        sug_acronym_spoken: u8 = "sug.acronym.spoken",
        /// The name words in word order, each with its rarity and the places of the
        /// names holding it, in popularity order.
        sug_word: i32 = "sug.word",
        sug_word_rarity: u32 = "sug.word.rarity",
        sug_word_first_count: u16 = "sug.word.first_count",
        sug_word_first_min_prior: u16 = "sug.word.first_min_prior",
        sug_word_off: u32 = "sug.word.off",
        sug_word_ranks: u16 = "sug.word.ranks",
        /// Hashed word keys by bucket (see suggest::index), each item a key fragment
        /// over a word id.
        sug_word_key_off: u32 = "sug.word_key.off",
        sug_word_key_items: u32 = "sug.word_key.items",
        /// Hashed name keys by bucket, each item a key fragment over a place.
        sug_name_key_off: u32 = "sug.name_key.off",
        sug_name_key_items: u32 = "sug.name_key.items",
        /// Three-letter runs of folded names, hashed, with the places holding each.
        sug_run_keys: u64 = "sug.run.keys",
        sug_run_off: u32 = "sug.run.off",
        sug_run_ranks: u16 = "sug.run.ranks",

        idx_folded_name_ids: u32 = "idx.folded_name_ids",
        idx_folded_names_keys: u32 = "idx.folded_names.keys",
        idx_folded_names_off: u32 = "idx.folded_names.off",
        idx_folded_names_items: u32 = "idx.folded_names.items",

        /// Single-word known types (type line plus `~ is also a`), sorted in byte order.
        idx_type_word_off: u32 = "idx.type.word_off",
        idx_type_word_bytes: u8 = "idx.type.word_bytes",
        /// Per type word: `>= 0` indexes a `words`-wide row in `idx.type.bits`; `< 0`
        /// indexes `(!slot)` in `idx.type.post_off`.
        idx_type_dense: i32 = "idx.type.dense",
        idx_type_bits: u64 = "idx.type.bits",
        idx_type_post_off: u32 = "idx.type.post_off",
        idx_type_post_items: u32 = "idx.type.post_items",
        /// Printings whose `p.type_line` or `p.f_tilde` is null (empty when none are).
        idx_type_null: u64 = "idx.type.null",

        /// Face-colour index (`c:`): 32 rows (one per 5-bit colour byte 0..31) plus
        /// sorted precomputed 32-bit truth-table masks (`c:r`, `c:rg`, `c<=ub`, `c:m`, ...).
        idx_fc_val_bits: u64 = "idx.fc.val_bits",
        idx_fc_mask_keys: u32 = "idx.fc.mask_keys",
        idx_fc_mask_bits: u64 = "idx.fc.mask_bits",

        /// Colour-identity index (`id:`): 32 value rows, precomputed masks, and null mask.
        idx_ci_val_bits: u64 = "idx.ci.val_bits",
        idx_ci_mask_keys: u32 = "idx.ci.mask_keys",
        idx_ci_mask_bits: u64 = "idx.ci.mask_bits",
        idx_ci_null: u64 = "idx.ci.null",

        /// Produced-mana index (`produces:`): 64 value rows (0..63) and null mask.
        idx_pm_val_bits: u64 = "idx.pm.val_bits",
        idx_pm_null: u64 = "idx.pm.null",

        /// Face-stat indexes for `[mv, pow, tou, loy]`: 5 offsets into sorted distinct
        /// values and matching `>=`, `<=`, `==` printing bitsets, plus 4 `mvParity` rows.
        idx_stat_off: u32 = "idx.stat.off",
        idx_stat_vals: f64 = "idx.stat.vals",
        idx_stat_ge: u64 = "idx.stat.ge",
        idx_stat_le: u64 = "idx.stat.le",
        idx_stat_eq: u64 = "idx.stat.eq",
        idx_mv_parity: u64 = "idx.mv.parity",

        /// Plain-name index: 36 single-char bitsets (`0-9`, `a-z`), 2 `base_f` bitsets
        /// (`trigram = false/true`), printing postings for `idx.folded_name_ids`, and a
        /// compact flavor-name haystack with its printing postings.
        idx_name_char_bits: u64 = "idx.name.char_bits",
        idx_name_base_f: u64 = "idx.name.base_f",
        idx_name_post_off: u32 = "idx.name.post_off",
        idx_name_post_items: u32 = "idx.name.post_items",
        idx_name_flavor_hay: u8 = "idx.name.flavor_hay",
        idx_name_flavor_starts: u32 = "idx.name.flavor_starts",
        idx_name_flavor_post_off: u32 = "idx.name.flavor_post_off",
        idx_name_flavor_post_items: u32 = "idx.name.flavor_post_items",

        /// Oracle-text ASCII `[a-z0-9]+` word index (`fOracle` `ilike`): NUL-delimited
        /// sorted words, 3-byte trigram index over the words, and hybrid printing postings.
        idx_oracle_word_off: u32 = "idx.oracle.word_off",
        idx_oracle_word_bytes: u8 = "idx.oracle.word_bytes",
        idx_oracle_tri_keys: u32 = "idx.oracle.tri_keys",
        idx_oracle_tri_off: u32 = "idx.oracle.tri_off",
        idx_oracle_tri_items: u32 = "idx.oracle.tri_items",
        idx_oracle_dense: i32 = "idx.oracle.dense",
        idx_oracle_bits: u64 = "idx.oracle.bits",
        idx_oracle_post_off: u32 = "idx.oracle.post_off",
        idx_oracle_post_items: u32 = "idx.oracle.post_items",
    }
}

sections! {
    StockSections / StockView {
        shop_id: i32 = "shop.id",
        shop_listed: u8 = "shop.listed",
        shop_lat: f64 = "shop.lat",
        shop_lng: f64 = "shop.lng",
        shop_slug_rank: u32 = "shop.slug_rank",
        shop_slug_off: u32 = "shop.slug.off",
        shop_slug_bytes: u8 = "shop.slug.bytes",
        shop_name_off: u32 = "shop.name.off",
        shop_name_bytes: u8 = "shop.name.bytes",
        stock_printing: u32 = "stock.printing",
        stock_shop: u32 = "stock.shop",
        stock_finish: u8 = "stock.finish",
        stock_lang: u32 = "stock.lang",
        stock_price_cents: i64 = "stock.price_cents",
        /// Each line's shop and price as a row holds them (see query::rows).
        stock_text: [u8; 16] = "stock.text",
        stock_langs_off: u32 = "stock.langs.off",
        stock_langs_bytes: u8 = "stock.langs.bytes",
        stock_line_start: u32 = "stock.line_start",
        stock_with_lines: u64 = "bits.with_lines",
        stock_shop_bits: u64 = "stock.shop_bits",
        /// The printings each shop stocks.
        stock_shop_printings: u64 = "stock.shop_printings",

        /// Priced stock lines (`stock.price_cents >= 0`) sorted by `(cents, line)`,
        /// cumulative prefix line bitsets at `idx.line.price_cp` (last checkpoint = all
        /// priced lines), plus finish and language line indexes.
        idx_line_price_cents: i64 = "idx.line.price_cents",
        idx_line_price_lines: u32 = "idx.line.price_lines",
        idx_line_price_cp: u32 = "idx.line.price_cp",
        idx_line_price_prefix: u64 = "idx.line.price_prefix",
        idx_line_finish: u64 = "idx.line.finish",
        idx_line_lang_dense: i32 = "idx.line.lang_dense",
        idx_line_lang_bits: u64 = "idx.line.lang_bits",
        idx_line_lang_post_off: u32 = "idx.line.lang_post_off",
        idx_line_lang_post_items: u32 = "idx.line.lang_post_items",
    }
}

pub const META_JSON: &str = "meta_json";

pub const STR_NOT_ASCII: u8 = 1;
pub const STR_HOLDS_KS: u8 = 2;
pub const STR_HOLDS_MINUS: u8 = 4;

pub const FINISH_NONFOIL: u8 = 1;
pub const FINISH_FOIL: u8 = 2;
pub const FINISH_ETCHED: u8 = 4;

pub const TRI_FALSE: u8 = 0;
pub const TRI_TRUE: u8 = 1;
pub const TRI_NULL: u8 = 2;
