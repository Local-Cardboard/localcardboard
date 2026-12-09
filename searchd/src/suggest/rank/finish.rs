//! Picks the final names, their wire tiers, whether the first is confident, and readKeys.

use super::*;

const WIRE_TIERS: [&str; 5] = ["exact", "prefix", "word", "infix", "fuzzy"];

/// The wire tier's place in WIRE_TIERS. A printed name always says fuzzy.
fn wire_tier(tier: u8, kind: u8) -> usize {
    if kind == ROW_KIND_PRINTED_NAME {
        return 4;
    }
    match tier {
        EXACT => 0,
        THE_EXACT | ALIAS_THE_EXACT | PREFIX => 1,
        OUT_OF_ORDER_ALL | WORD | OUT_OF_ORDER | WORD_PART => 2,
        INFIX => 3,
        _ => 4,
    }
}

struct Counts {
    lit_faces: usize,
    promoted: bool,
    strong_in_order: usize,
    in_order_or_folded: usize,
}

impl<'c, 'a> Ranking<'_, 'c, 'a> {
    pub(super) fn finish(&self, deduped: Deduped<'c, 'a>, fuzzy: &[Placed<'c, 'a>]) -> Ranked<'a> {
        let (plan, every) = (self.plan, self.every);
        let Deduped {
            mut placed,
            lit_faces,
            ..
        } = deduped;
        let tf = plan.typed_folded;
        if placed.is_empty() {
            let read_keys = if every {
                self.pool_keys(&[], &[])
            } else {
                Vec::new()
            };
            return Ranked::nothing(false, read_keys);
        }
        let has_strong = placed
            .iter()
            .any(|p| p.tier <= ALIAS_THE_EXACT || p.tier == ACRONYM);
        let has_whole_word = placed.iter().any(|p| {
            (p.tier == WORD && p.whole) || p.tier == OUT_OF_ORDER_ALL || p.tier == OUT_OF_ORDER
        });
        let has_word = placed.iter().any(|p| p.tier == WORD || p.tier == WORD_PART);
        let q_word_count = plan.raw_word_count;
        placed.sort_by(list_order);
        let mut promoted = false;
        if !has_strong
            && !has_whole_word
            && let Some(at) = placed.iter().position(|p| p.tier == FUZZY)
            && let Some(meta) = placed[at].meta
        {
            let meta = &self.metas[meta];
            let single_close = q_word_count == 1
                && ((meta.folded_cost <= 100 && meta.folded_likeness >= 0.8)
                    || (meta.sounds_like_first_word && tf.len() >= 4));
            let over_infix = !has_word && single_close;
            let over_part =
                has_word && (single_close || (q_word_count >= 2 && meta.all_words_exact));
            if over_infix || over_part {
                placed[..=at].rotate_right(1);
                promoted = true;
            }
        }
        let strong_in_order = placed.iter().filter(|p| p.tier <= INFIX).count();
        let in_order_or_folded = placed
            .iter()
            .filter(|p| p.tier <= INFIX || p.tier == WORD_PART)
            .count();
        let kept = &placed[..placed.len().min(MOST_NAMES)];
        let confident = self.is_confident(
            kept,
            &Counts {
                lit_faces,
                promoted,
                strong_in_order,
                in_order_or_folded,
            },
        );
        let mut names = Vec::with_capacity(kept.len());
        let mut previous = 0;
        for p in kept {
            let wire = wire_tier(p.tier, p.row.row_kind).max(previous);
            previous = wire;
            names.push(Suggestion {
                row: *p.row,
                tier: WIRE_TIERS[wire],
            });
        }
        // TS adds kept, then placed, then fuzzy. Kept leads placed, so it adds nothing.
        let read_keys = if every {
            self.pool_keys(&placed, fuzzy)
        } else {
            Vec::new()
        };
        Ranked {
            syntax: false,
            names,
            confident,
            read_keys,
        }
    }

    fn pool_keys(&self, placed: &[Placed], fuzzy: &[Placed]) -> Vec<u32> {
        let pool = &self.c.pool;
        let most = placed.len() + fuzzy.len() + pool.len();
        let mut seen = KeySet::with_room(most);
        let mut keys = Vec::with_capacity(most);
        let cards = placed
            .iter()
            .chain(fuzzy)
            .map(|p| p.row.card)
            .chain(pool.iter().map(|hit| hit.row.card));
        for card in cards {
            if seen.insert(card) {
                keys.push(card);
            }
        }
        keys
    }

    fn is_confident(&self, kept: &[Placed], counts: &Counts) -> bool {
        let plan = self.plan;
        let tf = plan.typed_folded;
        let ts = plan.typed_spaced;
        let Some(first) = kept.first() else {
            return false;
        };
        if first.shared || tf.len() < CONFIDENT_LETTERS {
            return false;
        }
        if plan.joined_by_or
            && first.tier != EXACT
            && first.tier != THE_EXACT
            && first.tier != PREFIX
        {
            return false;
        }
        let next = kept.get(1);
        let q_word_count = plan.raw_word_count;
        match first.tier {
            EXACT => next.is_none_or(|next| exact_leads(first, next, kept, tf)),
            THE_EXACT | ALIAS_THE_EXACT => {
                let Some(next) = next else {
                    return true;
                };
                if matches!(next.tier, THE_EXACT | ALIAS_THE_EXACT | ACRONYM_TOP) {
                    return false;
                }
                if next.tier == PREFIX {
                    !is_alias(first.row) && is_alias(next.row)
                } else {
                    true
                }
            }
            ACRONYM_TOP | ACRONYM => acronym_leads(first, next, tf),
            PREFIX => {
                !counts.promoted
                    && (counts.in_order_or_folded == 1
                        || (q_word_count >= 2
                            && counts.strong_in_order == 1
                            && first.row.spaced.starts_with(ts)))
            }
            WORD => !counts.promoted && counts.in_order_or_folded == 1,
            INFIX => {
                !counts.promoted
                    && counts.in_order_or_folded == 1
                    && infix_leads(first, kept, tf, ts)
            }
            OUT_OF_ORDER_ALL | OUT_OF_ORDER | WORD_PART => {
                !counts.promoted && counts.lit_faces == 1
            }
            FUZZY => {
                if counts.lit_faces != 0 && !counts.promoted {
                    return false;
                }
                let runner_up = kept[1..].iter().find(|p| p.tier == FUZZY);
                self.fuzzy_leads(first, runner_up, tf, ts, q_word_count)
            }
            _ => false,
        }
    }

    fn fuzzy_leads(
        &self,
        first: &Placed,
        second: Option<&Placed>,
        tf: &[u8],
        ts: &[u8],
        q_word_count: usize,
    ) -> bool {
        let Some(meta) = first.meta else {
            return false;
        };
        if tf.len() < 6 {
            return false;
        }
        let meta = &self.metas[meta];
        let mut single_word_cost = meta.folded_cost;
        let mut first_word: Option<FirstWord> = None;
        let mut first_word_length = 0;
        if q_word_count == 1 && meta.matched_first_word {
            if meta.matched_first_word_start {
                return false;
            }
            let name_word = first_word_of(first.row.spaced).unwrap_or(b"");
            first_word = meta.first_word;
            first_word_length = name_word.len();
            let typed_word = first_word_of(ts).unwrap_or(tf);
            let got = distances(typed_word, name_word);
            single_word_cost = got.full;
            if typed_word.len() < name_word.len()
                && got.prefix_end < name_word.len()
                && got.prefix + 40 <= got.full
            {
                return false;
            }
        }
        let no_meta = FuzzyMeta::default();
        let other = second
            .and_then(|second| second.meta)
            .map_or(&no_meta, |meta| &self.metas[meta]);
        let qual_margin = if second.is_some() {
            meta.qual - other.qual
        } else {
            1.0
        };
        let rank_margin = if second.is_some() {
            meta.rank_key - other.rank_key
        } else {
            1.0
        };
        let garble_clear = q_word_count >= 2
            && tf.len() >= 12
            && meta.folded_likeness >= 0.82
            && meta.word_match >= 0.82
            && meta.most_short_word_cost <= 140
            && qual_margin >= 0.22;
        if !meta.whole_folded_match && !meta.all_words_covered && !garble_clear {
            return false;
        }
        if q_word_count >= 2
            && meta.has_extra_words
            && meta.most_short_word_cost >= 95
            && !meta.whole_folded_match
            && !garble_clear
        {
            return false;
        }
        let qual_floor = if tf.len() >= 12 && q_word_count >= 2 {
            0.66
        } else {
            0.76
        };
        if meta.qual < qual_floor {
            return false;
        }
        if q_word_count == 1 && !meta.whole_folded_match && meta.word_match < 0.74 {
            return false;
        }
        if q_word_count == 1 && !meta.whole_folded_match {
            let Some(first_word) = first_word else {
                return false;
            };
            if meta.name_word_count >= 2 {
                if first_word.first_count > 1 || first_word_length < 7 {
                    return false;
                }
                if !meta.sounds_like_first_word && single_word_cost > 160 {
                    return false;
                }
            }
        }
        if q_word_count == 1
            && meta.name_word_count == 1
            && let Some(first_word) = first_word
        {
            let own_prior = first.row.prior.map_or(MOST_COUNTED, |prior| {
                i64::from(prior).clamp(0, MOST_COUNTED)
            });
            if first_word.first_count >= 3 && i64::from(first_word.first_min_prior) < own_prior {
                return false;
            }
        }
        let Some(second) = second else {
            return true;
        };
        let whole_card = first.row.row_kind == ROW_KIND_CARD;
        let whole_over_part = whole_card
            && meta.whole_folded_match
            && meta.folded_likeness >= 0.84
            && other.folded_likeness < meta.folded_likeness - 0.14;
        if q_word_count >= 2
            && !whole_over_part
            && qual_margin < 0.07
            && other.word_match >= meta.word_match - 0.015
        {
            return false;
        }
        if q_word_count == 1
            && meta.name_word_count == 1
            && meta.best_single_cost >= 98
            && other.qual >= 0.8
            && qual_margin < 0.16
        {
            return false;
        }
        let tight_whole_lead = whole_card
            && meta.whole_folded_match
            && meta.folded_cost <= 100
            && other.folded_cost >= meta.folded_cost + 140
            && qual_margin >= 0.025;
        let has_margin = qual_margin >= 0.065
            || (whole_over_part && qual_margin > 0.0)
            || tight_whole_lead
            || (qual_margin >= 0.025 && rank_margin >= 0.045);
        if !has_margin {
            return false;
        }
        if q_word_count == 1 && meta.best_single_cost >= 90 {
            let typed = Trigrams::of(ts);
            let own = typed.likeness(first.row.spaced);
            let theirs = typed.likeness(second.row.spaced);
            if theirs >= own - 0.08 && theirs >= 0.45 {
                return false;
            }
        }
        true
    }
}

fn exact_leads(first: &Placed, next: &Placed, kept: &[Placed], tf: &[u8]) -> bool {
    if next.tier == EXACT {
        return false;
    }
    if next.tier != PREFIX {
        return true;
    }
    if !is_alias(first.row) && is_alias(next.row) {
        return true;
    }
    let ep = prior_or_none(first.row);
    let np = prior_or_none(next.row);
    if np >= ep {
        return true;
    }
    let clean_whole =
        first.row.row_kind == ROW_KIND_CARD && tf.len() >= 6 && starts_alphanumeric(first.row.name);
    if !clean_whole {
        return false;
    }
    let staple_prefix = np <= 1500 && np * 4 < ep;
    let more_popular = kept[1..]
        .iter()
        .filter(|p| p.tier == PREFIX && !is_alias(p.row) && prior_or_none(p.row) < ep)
        .count();
    !staple_prefix && more_popular < 2
}

// TS /^[\p{Alphabetic}\p{N}]/u.
fn starts_alphanumeric(name: &[u8]) -> bool {
    name.utf8_chunks()
        .next()
        .and_then(|chunk| chunk.valid().chars().next())
        .is_some_and(|c| c.is_alphabetic() || c.is_numeric())
}

fn acronym_leads(first: &Placed, next: Option<&Placed>, tf: &[u8]) -> bool {
    if tf.len() < 4 {
        return false;
    }
    let first_prior = prior_or_none(first.row);
    if first_prior > ACRONYM_CONFIDENT_MOST_PRIOR {
        return false;
    }
    let Some(next) = next else {
        return true;
    };
    if next.tier != ACRONYM && next.tier != ACRONYM_TOP {
        return true;
    }
    prior_or_none(next.row) >= first_prior * ACRONYM_CONFIDENT_LEAD
}

fn infix_leads(first: &Placed, kept: &[Placed], tf: &[u8], ts: &[u8]) -> bool {
    let typed = Trigrams::of(ts);
    let own = typed.likeness(first.row.spaced);
    let mut best_whole = own;
    for p in kept {
        let other = typed.likeness(p.row.spaced);
        if other > best_whole {
            best_whole = other;
        }
    }
    if own >= WHOLE_FLOOR && own >= best_whole {
        return true;
    }
    let cf = first.row.folded;
    let fd = distances(tf, cf).full;
    let sim = 1.0 - f64::from(fd) / 100.0 / tf.len().max(cf.len()).max(1) as f64;
    tf.len() >= 6 && fd <= 100 && sim >= 0.85
}

fn first_word_of(text: &[u8]) -> Option<&[u8]> {
    text.split(|&b| b == b' ').find(|word| !word.is_empty())
}
