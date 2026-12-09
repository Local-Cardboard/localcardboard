//! Name suggestions: the names a typed text may mean, read from the snapshot's suggest
//! index and ranked as src/lib/search/suggest-rank.ts ranks what Postgres reads.

pub mod distance;
pub mod index;
pub mod keys;
pub mod lists;
pub mod plan;
pub mod prefixes;
pub mod rank;

use serde_json::Value;

use self::lists::Names;
use self::plan::{Query, plan_of};
use self::prefixes::Prefixes;
use self::rank::{RankPlan, Ranked, rank};
use crate::json_out;
use crate::layout::CardView;
use crate::query::{Clock, Res, flag, need_arr, need_str};

const FEWEST_LETTERS: usize = 2;

fn words<'q>(req: &'q Value, key: &str) -> Res<Vec<&'q [u8]>> {
    Ok(need_arr(req, key)?
        .iter()
        .filter_map(Value::as_str)
        .map(str::as_bytes)
        .collect())
}

pub fn suggest(
    c: &CardView,
    prefixes: &Prefixes,
    clock: &mut Clock,
    req: &Value,
    out: &mut Vec<u8>,
) -> Res<()> {
    let query = Query {
        typed_folded: need_str(req, "typedFolded")?.as_bytes(),
        typed_spaced: need_str(req, "typedSpaced")?.as_bytes(),
        read_words: words(req, "readWords")?,
        marked_words: words(req, "markedWords")?,
        joined_by_or: flag(req, "joinedByOr"),
    };
    let every = flag(req, "every");
    if query.typed_folded.len() < FEWEST_LETTERS {
        let nothing = Ranked {
            syntax: false,
            names: Vec::new(),
            confident: false,
            read_keys: Vec::new(),
        };
        write(c, &nothing, out);
        return Ok(());
    }
    let plan = plan_of(&query);
    let names = Names::new(c, prefixes);
    let candidates = lists::candidates(&names, &plan, every, clock)?;
    let ranked = rank(
        &RankPlan {
            typed_folded: plan.typed_folded,
            typed_spaced: plan.typed_spaced,
            word_count: plan.words.len(),
            raw_word_count: plan.raw_word_count,
            joined_by_or: plan.joined_by_or,
            marked: !plan.marked_words.is_empty(),
            fuzzy_words: plan.has_fuzzy().then(|| plan.fuzzy_words()),
        },
        &candidates,
        every,
    );
    write(c, &ranked, out);
    Ok(())
}

fn write(c: &CardView, ranked: &Ranked, out: &mut Vec<u8>) {
    let flag = |b: bool| if b { "true" } else { "false" };
    out.extend_from_slice(b"\"ok\":true,\"syntax\":");
    out.extend_from_slice(flag(ranked.syntax).as_bytes());
    out.extend_from_slice(b",\"names\":[");
    for (k, suggestion) in ranked.names.iter().enumerate() {
        if k > 0 {
            out.push(b',');
        }
        let row = &suggestion.row;
        out.extend_from_slice(b"{\"name\":");
        json_out::str(out, row.name);
        out.extend_from_slice(b",\"face\":");
        json_out::str(out, row.face);
        out.extend_from_slice(b",\"cardKey\":");
        json_out::uuid(out, &c.card_key[row.card as usize]);
        out.extend_from_slice(b",\"tier\":");
        json_out::str(out, suggestion.tier.as_bytes());
        out.push(b'}');
    }
    out.extend_from_slice(b"],\"confident\":");
    out.extend_from_slice(flag(ranked.confident).as_bytes());
    out.extend_from_slice(b",\"readKeys\":[");
    for (k, &card) in ranked.read_keys.iter().enumerate() {
        if k > 0 {
            out.push(b',');
        }
        json_out::uuid(out, &c.card_key[card as usize]);
    }
    out.push(b']');
}
