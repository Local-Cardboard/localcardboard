use crate::Result;
use crate::format::{self, Directory, Snapshot, Writer};
use crate::postings::Postings;

/// True for a section holding one row per printing.
pub fn is_printing_column(name: &str) -> bool {
    (name.starts_with("p.") && !name.starts_with("p.illus_")) || name.starts_with("rank.")
}

fn permute<T: Copy>(rows: &mut Vec<T>, order: &[u32]) {
    *rows = order.iter().map(|&i| rows[i as usize]).collect();
}

macro_rules! load_section {
    ($snapshot:expr, $name:literal, since_v8) => {
        $snapshot.section_since_v8($name)?
    };
    ($snapshot:expr, $name:literal,) => {
        $snapshot.section($name)?
    };
}

#[cfg(test)]
macro_rules! write_legacy_section {
    ($writer:expr, $name:literal, $items:expr, since_v8) => {};
    ($writer:expr, $name:literal, $items:expr,) => {
        $writer.put($name, $items)?;
    };
}

macro_rules! sections {
    (
        $(#[$doc:meta])* $owned:ident / $view:ident {
            $($(#[$field_doc:meta])* $field:ident: $ty:ty = $name:literal $([$compat:ident])?,)*
        }
    ) => {
        $(#[$doc])*
        #[derive(Default)]
        pub struct $owned {
            $($(#[$field_doc])* pub $field: Vec<$ty>,)*
        }

        $(#[$doc])*
        #[derive(Clone, Copy)]
        pub struct $view<'a> {
            $($(#[$field_doc])* pub $field: &'a [$ty],)*
        }

        impl $owned {
            pub fn write(&self, writer: &mut Writer) -> Result<()> {
                $(writer.put($name, &self.$field)?;)*
                Ok(())
            }

            #[cfg(test)]
            pub fn write_legacy(&self, writer: &mut Writer) -> Result<()> {
                writer.set_legacy_version();
                $(write_legacy_section!(writer, $name, &self.$field, $($compat)?);)*
                Ok(())
            }

            pub fn view(&self) -> $view<'_> {
                $view { $($field: &self.$field,)* }
            }

            /// Gives every empty section `chosen` names `rows` rows of nothing.
            #[cfg(test)]
            pub fn fill_empty(&mut self, chosen: impl Fn(&str) -> bool, rows: usize) {
                $(if chosen($name) && self.$field.is_empty() {
                    self.$field = vec![crate::testing::Nothing::NOTHING; rows];
                })*
            }

            /// Makes room for `rows` rows in every section `chosen` names.
            pub fn reserve_rows(&mut self, chosen: impl Fn(&str) -> bool, rows: usize) {
                $(if chosen($name) {
                    self.$field.reserve(rows);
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
            pub const NAMES: &'static [&'static str] = &[$($name,)*];

            pub fn load(snapshot: &'a Snapshot) -> Result<Self> {
                Ok(Self { $($field: load_section!(snapshot, $name, $($compat)?),)* })
            }

            pub fn load_from_tail(
                directory: &Directory,
                base: u64,
                tail: &'a [u8],
            ) -> Result<Self> {
                Ok(Self {
                    $($field: format::tail_section(directory, base, tail, $name)?,)*
                })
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
        /// Compact per-printing image code (top 2 bits select none, single-face template ts,
        /// standard DFC shared template ts, or an index into `image.off` / `image.json`).
        /// Absent in legacy `LCBNAT07` snapshots, which store one pre-escaped JSON string per
        /// printing in `image.off` / `image.json`.
        image_code: u64 = "image.code" [since_v8],
        /// Offsets and compact JSON arrays for printings whose `image.code` has `IMAGE_TAG_EXTRA`
        /// (or legacy per-printing image strings in `LCBNAT07` snapshots).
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

        /// Which printings hold each of the terms searches look up (see CardIndex).
        terms_first: u32 = "terms.first",
        terms_place: u32 = "terms.place",
        terms_bits: u64 = "terms.bits",
        terms_off: u32 = "terms.off",
        terms_items: u32 = "terms.items",
        /// The words of CardIndex::Types, in order.
        types_off: u32 = "types.off",
        types_bytes: u8 = "types.bytes",
        /// The values of CardIndex::Stats, in order: mana values, then powers,
        /// toughnesses and loyalties.
        stats_off: u32 = "stats.off",
        stats_values: f64 = "stats.values",
        /// The names of CardIndex::Names, each with a NUL after it.
        names_off: u32 = "names.off",
        names_bytes: u8 = "names.bytes",
        /// The flavor names of CardIndex::Flavors, each with a NUL after it.
        flavors_off: u32 = "flavors.off",
        flavors_bytes: u8 = "flavors.bytes",
        /// The words of CardIndex::Oracle in order, each with a NUL after it, and the words
        /// that hold each three characters.
        oracle_off: u32 = "oracle.off",
        oracle_bytes: u8 = "oracle.bytes",
        oracle_trigram_keys: u32 = "oracle.trigram.keys",
        oracle_trigram_items: u32 = "oracle.trigram.items",
        /// Last because it's never empty. A stock refresh would leave out an empty section
        /// at the card part's end.
        oracle_trigram_off: u32 = "oracle.trigram.off",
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
        /// Each listing's place from the lowest price up, then in listing order. Listings
        /// with no price come last.
        stock_price_rank: u32 = "stock.price_rank",
        /// The shop and price of the listing at each of those places, as a row holds them
        /// (see query::rows).
        stock_text: [u8; 16] = "stock.text",
        stock_langs_off: u32 = "stock.langs.off",
        stock_langs_bytes: u8 = "stock.langs.bytes",
        stock_line_start: u32 = "stock.line_start",
        stock_with_lines: u64 = "bits.with_lines",
        stock_shop_bits: u64 = "stock.shop_bits",
        /// The printings each shop stocks.
        stock_shop_printings: u64 = "stock.shop_printings",

        /// The listings with a price, from the lowest up, then in listing order.
        priced_lines: u32 = "priced.lines",
        /// `PRICE_STEPS` bitsets, each of the first listings of `priced_lines`: its first
        /// 1/`PRICE_STEPS`, then 2, up to all of them.
        priced_bits: u64 = "priced.bits",
        /// Which listings hold each of the terms searches look up (see LineIndex).
        line_terms_first: u32 = "line_terms.first",
        line_terms_place: u32 = "line_terms.place",
        line_terms_bits: u64 = "line_terms.bits",
        line_terms_off: u32 = "line_terms.off",
        line_terms_items: u32 = "line_terms.items",
    }
}

/// The indexes of printings.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum CardIndex {
    /// The printings whose types aren't known, then those with each type word.
    Types,
    /// For each kind of colour: the printings without a value, those with each value, then
    /// (except for mana) those with a value in each of `COLOUR_MASKS`.
    FaceColours,
    Identity,
    Mana,
    /// Three terms for each value: the printings with a face at least it, at most it, and
    /// exactly it.
    Stats,
    /// Printings with a face of even mana value, odd, not even and not odd.
    Parity,
    /// The printings whose name holds each digit, then each letter.
    NameCharacters,
    /// The printings that fail a search for a name no card has, by whether the search
    /// uses trigrams.
    OtherNames,
    /// The printings with each of `idx_folded_name_ids`.
    Names,
    /// Two terms for each flavor name: the printings that show it, and those that may.
    Flavors,
    /// The printings whose oracle text holds each word.
    Oracle,
}

/// The indexes of listings.
#[derive(Clone, Copy)]
pub enum LineIndex {
    /// The listings with each finish bit up to `FINISH_ETCHED`.
    Finishes,
    /// The listings in each of `stock_langs`.
    Langs,
}

impl<'a> CardView<'a> {
    pub fn has_section(version: u32, name: &str) -> bool {
        !(version == format::LEGACY_VERSION && name == "image.code")
    }

    pub fn postings(&self) -> Postings<'a> {
        Postings {
            words: self.bits_shown.len(),
            first: self.terms_first,
            place: self.terms_place,
            bits: self.terms_bits,
            off: self.terms_off,
            items: self.terms_items,
        }
    }
}

impl<'a> StockView<'a> {
    pub fn postings(&self) -> Postings<'a> {
        Postings {
            words: self.stock_printing.len().div_ceil(64),
            first: self.line_terms_first,
            place: self.line_terms_place,
            bits: self.line_terms_bits,
            off: self.line_terms_off,
            items: self.line_terms_items,
        }
    }
}

pub const PRICE_STEPS: usize = 64;

/// The groups of colour values common searches ask for, a bit for each value: with a colour
/// (`c:r`), with no other colour (`id:r`), with at most one, exactly one and several.
/// Changing them changes the format.
pub const COLOUR_MASKS: [u32; 13] = {
    let mut masks = [0; 13];
    let mut value = 0u32;
    while value < 32 {
        let bit = 1 << value;
        let mut colour = 0;
        while colour < 5 {
            if value & 1 << colour != 0 {
                masks[colour] |= bit;
            }
            if value & !(1 << colour) == 0 {
                masks[5 + colour] |= bit;
            }
            colour += 1;
        }
        match value.count_ones() {
            0 => masks[10] |= bit,
            1 => {
                masks[10] |= bit;
                masks[11] |= bit;
            }
            _ => masks[12] |= bit,
        }
        value += 1;
    }
    masks
};

pub const META_JSON: &str = "meta_json";

pub const STR_NOT_ASCII: u8 = 1;
/// Holds the Kelvin sign or `İ`, the two whose lowercase alone is an ASCII letter.
pub const STR_LOWERS_TO_ASCII: u8 = 2;
pub const STR_HOLDS_MINUS: u8 = 4;

pub const FINISH_NONFOIL: u8 = 1;
pub const FINISH_FOIL: u8 = 2;
pub const FINISH_ETCHED: u8 = 4;

pub const TRI_FALSE: u8 = 0;
pub const TRI_TRUE: u8 = 1;
pub const TRI_NULL: u8 = 2;

/// Bit shift for the 2-bit tag in `image.code`.
pub const IMAGE_TAG_SHIFT: u32 = 62;
/// Mask for the 62-bit payload in `image.code`.
pub const IMAGE_PAYLOAD_MASK: u64 = (1u64 << IMAGE_TAG_SHIFT) - 1;
/// No images (`null` on wire -> `[]`). Payload must be 0.
pub const IMAGE_TAG_NONE: u64 = 0;
/// Single front Scryfall template face with `face = 0`, `name == printing.name`, and
/// timestamp `payload` (`0..=IMAGE_MAX_TEMPLATE_TS`). Emitted on wire as JSON integer `ts`.
pub const IMAGE_TAG_SINGLE: u64 = 1;
/// Standard 2-face DFC (`face 0 = front`, `face 1 = back`) with shared timestamp `payload`
/// (`0..=IMAGE_MAX_TEMPLATE_TS`) and face names equal to `printing.name.split_once(" // ")`.
/// Emitted on wire as JSON negative integer `-(ts + 1)`.
pub const IMAGE_TAG_DFC: u64 = 2;
/// Index into `image.off` / `image.json`, holding a compact JSON array of template tuples
/// and/or verbatim fallback image objects.
pub const IMAGE_TAG_EXTRA: u64 = 3;
/// Maximum timestamp `ts` such that both `ts` and `-(ts + 1)` are exact JS safe integers
/// (`Number.MIN_SAFE_INTEGER..=Number.MAX_SAFE_INTEGER`).
pub const IMAGE_MAX_TEMPLATE_TS: u64 = (1u64 << 53) - 2;
