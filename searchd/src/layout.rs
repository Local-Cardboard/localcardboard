//! Every section of a snapshot, by name and element type, in the order the file holds
//! them. Builders fill the owned structs; the daemon loads the borrowed views, which check
//! that each section is there with its type. One table, so the two can't disagree.
//!
//! Conventions: per-printing sections hold one item a printing, in scryfall_id order.
//! A string column holds an id into the string table (`str.off`/`str.bytes`, ids in byte
//! order, so a string's id is found by binary search) and -1 for null. A tuple column holds
//! an id into `tup` (string ids, -1 for a null item) or `ntup` (numbers, NaN for a null
//! item), -1 for null. A `*_off` section has one item more than the rows it indexes, and
//! row `r` owns `items[off[r]..off[r + 1]]`. Tri-state columns hold 0 false, 1 true,
//! 2 null. Prices are cents, -1 for none. Days count from 1970-01-01. Bitsets hold
//! `counts.words` u64 words a printing set, bit `i % 64` of word `i / 64` for printing `i`.

use crate::Result;
use crate::format::{Snapshot, Writer};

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
            pub const NAMES: &'static [&'static str] = &[$($name),*];

            pub fn write(&self, writer: &mut Writer) -> Result<()> {
                $(writer.put($name, &self.$field)?;)*
                Ok(())
            }
        }

        impl<'a> $view<'a> {
            pub fn load(snapshot: &'a Snapshot) -> Result<Self> {
                Ok(Self { $($field: snapshot.section($name)?,)* })
            }

            /// Each section's name and item count.
            pub fn lengths(&self) -> Vec<(&'static str, usize)> {
                vec![$(($name, self.$field.len()),)*]
            }
        }
    };
}

sections! {
    /// The card part: everything a search reads but shops and stock.
    CardSections / CardView {
        str_off: u32 = "str.off",
        str_bytes: u8 = "str.bytes",
        /// 1: not ASCII. 2: holds K (U+212A) or ſ (U+017F), which fold to k and s.
        /// 4: holds the minus sign − (U+2212).
        str_flags: u8 = "str.flags",
        tup_off: u32 = "tup.off",
        tup_items: i32 = "tup.items",
        ntup_off: u32 = "ntup.off",
        ntup_items: f64 = "ntup.items",

        p_sid: [u8; 16] = "p.sid",
        p_card: u32 = "p.card",
        p_oracle_null: u8 = "p.oracle_null",
        p_name: i32 = "p.name",
        p_name_rank: u32 = "p.name_rank",
        p_set_code: i32 = "p.set_code",
        /// The printing's own set, an index into meta_json's sets; -1 for none.
        p_own_set: i32 = "p.own_set",
        p_collector_number: i32 = "p.collector_number",
        /// The collector number's digits as one number, 0 without digits.
        p_collector_value: f64 = "p.collector_value",
        p_setnum_rank: u32 = "p.setnum_rank",
        p_released: i32 = "p.released",
        /// Previewed, else released.
        p_spoiled: i32 = "p.spoiled",
        p_year: i32 = "p.year",
        p_lang: i32 = "p.lang",
        p_promo: u8 = "p.promo",
        p_rarity: i32 = "p.rarity",
        p_edhrec: i32 = "p.edhrec",
        p_penny: i32 = "p.penny",
        p_rarity_place: i32 = "p.rarity_place",
        /// -1 without an artist.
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
        /// unique:art's key, as a dense number.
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
        p_games: i32 = "p.games",
        p_exact_names: i32 = "p.exact_names",
        p_flavor_present: u8 = "p.flavor_present",
        p_flavor_folded: i32 = "p.flavor_folded",
        p_name_matched: i32 = "p.name_matched",
        p_flavor_whole_matched: i32 = "p.flavor_whole_matched",
        p_name_phrase: i32 = "p.name_phrase",
        p_flavor_front_phrase: i32 = "p.flavor_front_phrase",
        p_folded_name: i32 = "p.folded_name",
        /// The printing's illustrations, as illustration numbers.
        p_illus_off: u32 = "p.illus_off",
        p_illus_items: u32 = "p.illus_items",

        bits_shown: u64 = "bits.shown",
        bits_extra: u64 = "bits.extra",
        /// A rules face says "~ is also a".
        bits_also_a: u64 = "bits.also_a",

        /// Printing orders the representative pick reads, ties broken by scryfall order.
        /// tail: English first, then the default printing, then newest, then set and number.
        rank_tail: u32 = "rank.tail",
        rank_oldest: u32 = "rank.oldest",
        rank_newest: u32 = "rank.newest",
        rank_promo: u32 = "rank.promo",
        rank_atypical: u32 = "rank.atypical",

        /// The printings of each illustration number.
        illus_print_off: u32 = "illus.print_off",
        illus_print_items: u32 = "illus.print_items",

        /// Every collector number's string id, ascending, and its lower-cased text.
        cn_ids: u32 = "cn.ids",
        cn_off: u32 = "cn.off",
        cn_bytes: u8 = "cn.bytes",

        /// The card key: the oracle ID, else the scryfall ID.
        card_key: [u8; 16] = "card.key",
        /// The card's place in card-key order.
        card_rank: u32 = "card.rank",
        card_prints: i32 = "card.prints",
        card_paper_prints: i32 = "card.paper_prints",
        card_sets: i32 = "card.sets",
        card_paper_sets: i32 = "card.paper_sets",
        card_illustrations: i32 = "card.illustrations",

        /// Every tag, in ID order, so hidden tags are found by binary search.
        tag_id: [u8; 16] = "tag.id",
        /// String ids of "kind|squashed name", ascending, and the tags each names.
        tag_name_keys: u32 = "tag.name_keys",
        tag_name_off: u32 = "tag.name_off",
        tag_name_items: u32 = "tag.name_items",
        tag_child_off: u32 = "tag.child_off",
        tag_child_items: u32 = "tag.child_items",
        /// The cards a function tag tags, by card index, ascending.
        tag_card_off: u32 = "tag.card_off",
        tag_card_items: u32 = "tag.card_items",
        /// The illustrations an art tag tags, by illustration number, ascending.
        tag_illus_off: u32 = "tag.illus_off",
        tag_illus_items: u32 = "tag.illus_items",

        /// Closed term `k` (meta_json's closedKeys) is true for the printings in its
        /// bitset at word `k * words`; null where its null bitset, if any, says.
        closed_true: u64 = "closed.true",
        /// The term's null bitset in `closed.null`, -1 when it is never null.
        closed_null_index: i32 = "closed.null_index",
        closed_null: u64 = "closed.null",

        /// card_name, the suggest view, in card-key then face order.
        name_card: u32 = "name.card",
        name_name: i32 = "name.name",
        name_face: i32 = "name.face",
        name_folded: i32 = "name.folded",
        name_spaced: i32 = "name.spaced",
        name_name_matched: i32 = "name.name_matched",
        name_prior: i32 = "name.prior",
        name_face_place: i32 = "name.face_place",
        name_name_rank: u32 = "name.name_rank",
        name_name_length: i32 = "name.name_length",
        name_face_length: i32 = "name.face_length",
        /// The name starts with the face, then " // ".
        name_front: u8 = "name.front",
        /// The folded names, each followed by a line feed.
        name_blob_off: u32 = "name.blob_off",
        name_blob: u8 = "name.blob",
        /// Rows in folded-name order.
        name_by_folded: u32 = "name.by_folded",

        /// The distinct folded names of printings (string ids, ascending) and a trigram
        /// index over them; and one over card_name's spaced names.
        idx_folded_name_ids: u32 = "idx.folded_name_ids",
        idx_folded_names_keys: u32 = "idx.folded_names.keys",
        idx_folded_names_off: u32 = "idx.folded_names.off",
        idx_folded_names_items: u32 = "idx.folded_names.items",
        idx_spaced_names_keys: u32 = "idx.spaced_names.keys",
        idx_spaced_names_off: u32 = "idx.spaced_names.off",
        idx_spaced_names_items: u32 = "idx.spaced_names.items",
    }
}

sections! {
    /// The shop and stock part, which a stock update rewrites.
    StockSections / StockView {
        /// Shops in ID order.
        shop_id: i32 = "shop.id",
        shop_listed: u8 = "shop.listed",
        shop_lat: f64 = "shop.lat",
        shop_lng: f64 = "shop.lng",
        /// The shop's place in slug order.
        shop_slug_rank: u32 = "shop.slug_rank",
        shop_slug_off: u32 = "shop.slug.off",
        shop_slug_bytes: u8 = "shop.slug.bytes",
        shop_name_off: u32 = "shop.name.off",
        shop_name_bytes: u8 = "shop.name.bytes",
        /// In-stock lines, by printing then shop, finish, language and price.
        stock_printing: u32 = "stock.printing",
        /// An index into the shops above.
        stock_shop: u32 = "stock.shop",
        /// 1 nonfoil, 2 foil, 4 etched, 0 anything else.
        stock_finish: u8 = "stock.finish",
        /// An id into `stock.langs`.
        stock_lang: u32 = "stock.lang",
        stock_price_cents: i64 = "stock.price_cents",
        /// The stock's own language strings, in byte order.
        stock_langs_off: u32 = "stock.langs.off",
        stock_langs_bytes: u8 = "stock.langs.bytes",
        /// Each printing's lines, `N + 1` offsets into the lines.
        stock_line_start: u32 = "stock.line_start",
        stock_with_lines: u64 = "bits.with_lines",
        /// A bitset over lines for each shop, `(lines + 63) / 64` words a shop.
        stock_shop_bits: u64 = "stock.shop_bits",
    }
}

/// The JSON the client reads (sets, keywords, card types, shops, closed-term keys),
/// last in the file.
pub const META_JSON: &str = "meta_json";
