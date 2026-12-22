use std::borrow::Cow;
use std::num::NonZeroU32;

use memchr::memmem;

use super::texts::{Texts, Trigrams};
use super::{F, NUL, Q, Res, T, and3, bits, get, or3, set, tri};
use crate::layout::{CardIndex, CardView};
use crate::loaded;

/// The place of a digit or lowercase letter in CardIndex::NameCharacters.
pub fn character(b: u8) -> Option<usize> {
    match b {
        b'0'..=b'9' => Some(usize::from(b - b'0')),
        b'a'..=b'z' => Some(10 + usize::from(b - b'a')),
        _ => None,
    }
}

/// Answers a name of digits and letters from the snapshot's postings, or None for one
/// they don't cover.
fn from_postings<'a>(
    q: &Q<'a>,
    folded: &[u8],
    trigram: bool,
    dom: &[u64],
    want: bool,
) -> Option<Cow<'a, [u64]>> {
    if !folded.iter().all(|&b| character(b).is_some()) {
        return None;
    }
    let c = q.c;
    let postings = c.postings();
    let first = |index: CardIndex| postings.terms(index as usize).start;
    let mut terms = Vec::new();
    if let [one] = folded
        && !trigram
    {
        terms.push(first(CardIndex::NameCharacters) + character(*one)?);
    } else if folded.len() >= 3 {
        let finder = memmem::Finder::new(folded);
        let names = Trigrams {
            keys: c.idx_folded_names_keys,
            off: c.idx_folded_names_off,
            items: c.idx_folded_names_items,
        };
        let holds = |row: &u32| {
            let id = c.idx_folded_name_ids[*row as usize] as usize;
            folded.len() == 3 || finder.find(loaded::text(c, id)).is_some()
        };
        let names = names.holding(folded).into_iter().filter(holds);
        terms.extend(names.map(|row| first(CardIndex::Names) + row as usize));
        let flavors = Texts {
            off: c.flavors_off,
            bytes: c.flavors_bytes,
        };
        for flavor in flavors.holding(&finder) {
            let shown = first(CardIndex::Flavors) + 2 * flavor;
            terms.push(shown);
            // A search that uses trigrams can't tell about a flavor name that may show.
            if !want && trigram {
                terms.push(shown + 1);
            }
        }
    } else {
        return None;
    }
    Some(if want {
        postings.any(terms)
    } else {
        let others = first(CardIndex::OtherNames) + usize::from(trigram);
        postings
            .none(terms, &bits::both(dom, &postings.any([others])))
            .into()
    })
}

/// Domains with fewer printings than this scan directly instead of scanning every name.
pub(super) const FEWEST_FOR_INDEX: usize = 1024;

pub struct NameIndex {
    hay: Vec<u8>,
    starts: Vec<u32>,
    name_k: Vec<Option<NonZeroU32>>,
    flavor_k: Vec<Option<NonZeroU32>>,
    post_off: Vec<u32>,
    post: Vec<u32>,
    base_f: [Vec<u64>; 2],
}

/// Three-valued answer of `Op::NamePlain` for one printing.
/// Both the scan path in `eval.rs` and the name index call this so one rule decides both.
#[inline]
pub fn plain_tri(
    flavor_present: u8,
    trigram: bool,
    in_name: u8,
    in_flavor: u8,
    name_more: u8,
    flavor_more: u8,
) -> u8 {
    let name_matches = and3(in_name, name_more);
    let mut flavor = and3(and3(flavor_present, in_flavor), flavor_more);
    if !trigram && flavor == NUL {
        flavor = F;
    }
    or3(name_matches, flavor)
}

impl NameIndex {
    pub fn of(c: &CardView, n: usize, w: usize) -> NameIndex {
        let mut ids: Vec<u32> = Vec::with_capacity(n);
        for i in 0..n {
            for id in [c.p_folded_name[i], c.p_flavor_folded[i]] {
                if id >= 0 {
                    ids.push(id as u32);
                }
            }
        }
        ids.sort_unstable();
        ids.dedup();
        let hay_len: usize = ids
            .iter()
            .map(|&id| loaded::text(c, id as usize).len() + 1)
            .sum();
        let mut hay = Vec::with_capacity(hay_len);
        let mut starts = Vec::with_capacity(ids.len() + 1);
        for &id in &ids {
            starts.push(u32::try_from(hay.len()).expect("folded names exceed 4 GiB"));
            hay.extend_from_slice(loaded::text(c, id as usize));
            hay.push(0);
        }
        starts.push(u32::try_from(hay.len()).expect("folded names exceed 4 GiB"));

        let k_of = |id: i32| -> Option<NonZeroU32> {
            if id < 0 {
                None
            } else {
                let idx = ids.binary_search(&(id as u32)).unwrap() as u32;
                NonZeroU32::new(idx + 1)
            }
        };
        let name_k: Vec<Option<NonZeroU32>> = (0..n).map(|i| k_of(c.p_folded_name[i])).collect();
        let flavor_k: Vec<Option<NonZeroU32>> =
            (0..n).map(|i| k_of(c.p_flavor_folded[i])).collect();

        let each_k = |i: usize| {
            let (a, b) = (name_k[i], flavor_k[i]);
            [a, b.filter(|&b| Some(b) != a)]
        };
        let mut post_off = vec![0u32; ids.len() + 1];
        for i in 0..n {
            for k in each_k(i).into_iter().flatten() {
                let idx = k.get() as usize - 1;
                post_off[idx + 1] += 1;
            }
        }
        for k in 0..ids.len() {
            post_off[k + 1] += post_off[k];
        }
        let mut next = post_off.clone();
        let mut post = vec![0u32; post_off[ids.len()] as usize];
        for i in 0..n {
            for k in each_k(i).into_iter().flatten() {
                let idx = k.get() as usize - 1;
                post[next[idx] as usize] = i as u32;
                next[idx] += 1;
            }
        }

        let absent = |slot: Option<NonZeroU32>| if slot.is_some() { F } else { NUL };
        let base = |trigram: bool| {
            let mut f = vec![0u64; w];
            for i in 0..n {
                match plain_tri(
                    c.p_flavor_present[i],
                    trigram,
                    absent(name_k[i]),
                    absent(flavor_k[i]),
                    T,
                    T,
                ) {
                    F => set(&mut f, i),
                    T => unreachable!("a word in no name can't match a printing"),
                    _ => {}
                }
            }
            f
        };

        let base_f = [base(false), base(true)];
        NameIndex {
            hay,
            starts,
            name_k,
            flavor_k,
            post_off,
            post,
            base_f,
        }
    }
}

/// True when the index answers this `Op::NamePlain` over `dom`.
pub fn fits(q: &Q, folded: &[u8], more: bool, dom: &[u64]) -> bool {
    if more || folded.is_empty() || folded.contains(&0) || q.n == 0 {
        return false;
    }
    let mut seen = 0usize;
    for &word in dom {
        seen += word.count_ones() as usize;
        if seen >= FEWEST_FOR_INDEX {
            return true;
        }
    }
    false
}

pub fn plain<'a>(
    q: &mut Q<'a>,
    folded: &[u8],
    trigram: bool,
    dom: &[u64],
    want: bool,
) -> Res<Cow<'a, [u64]>> {
    if let Some(answer) = from_postings(q, folded, trigram, dom, want) {
        q.clock.check()?;
        return Ok(answer);
    }
    let index = q
        .loaded
        .name_index
        .get_or_init(|| NameIndex::of(q.c, q.n, q.w));
    let c = q.c;
    let finder = memmem::Finder::new(folded);
    let texts = Texts {
        off: &index.starts,
        bytes: &index.hay,
    };
    let mut hit = vec![0u64; index.starts.len().div_ceil(64)];
    let mut hits: Vec<u32> = Vec::new();
    let mut touched = 0usize;
    for k in texts.holding(&finder) {
        q.clock.tick()?;
        set(&mut hit, k);
        hits.push(k as u32);
        touched += (index.post_off[k + 1] - index.post_off[k]) as usize;
    }
    q.clock.check()?;
    let tri_of = |slot: Option<NonZeroU32>| match slot {
        None => NUL,
        Some(k) => tri(get(&hit, k.get() as usize - 1)),
    };
    let value = |i: usize| {
        plain_tri(
            c.p_flavor_present[i],
            trigram,
            tri_of(index.name_k[i]),
            tri_of(index.flavor_k[i]),
            T,
            T,
        )
    };
    if touched * 8 >= q.n {
        return super::eval::each(q.w, q.clock.deadline(), dom, want, |i| Ok(value(i)))
            .map(Cow::Owned);
    }
    let target = if want { T } else { F };
    let mut out = if want {
        vec![0u64; q.w]
    } else {
        dom.iter()
            .zip(&index.base_f[usize::from(trigram)])
            .map(|(d, b)| d & b)
            .collect()
    };
    for &k in &hits {
        q.clock.tick()?;
        let (from, to) = (index.post_off[k as usize], index.post_off[k as usize + 1]);
        for &i in &index.post[from as usize..to as usize] {
            let i = i as usize;
            if !get(dom, i) {
                continue;
            }
            let (word, bit) = (i >> 6, 1u64 << (i & 63));
            if value(i) == target {
                out[word] |= bit;
            } else {
                out[word] &= !bit;
            }
        }
    }
    Ok(out.into())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::time::Duration;

    use serde_json::json;

    use super::*;
    use crate::intern::{Strings, remap};
    use crate::loaded::LoadedSnapshot;
    use crate::query::eval::{eval_op, name_plain_scan};
    use crate::query::ops::Op;
    use crate::query::tree::{Leaf, Node, matches};
    use crate::query::{Bits, Clock, Stop, ones};
    use crate::testing::{TempDir, blank_sections, open, put_strings};

    struct Row {
        folded: Option<&'static str>,
        matched: Option<&'static str>,
        flavor_present: u8,
        flavor_folded: Option<&'static str>,
        flavor_matched: Option<&'static str>,
    }

    impl Row {
        fn plain(folded: &'static str) -> Row {
            Row {
                folded: Some(folded),
                matched: Some(folded),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            }
        }
    }

    fn test_rows() -> Vec<Row> {
        let mut rows = vec![
            Row {
                folded: Some("urzas saga"),
                matched: Some("urza's saga"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("urzas saga"),
                matched: Some("urzas saga"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("fable of the mirrorbreaker"),
                matched: Some("fable of the mirror-breaker"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("sheoldred the apocalypse"),
                matched: Some("sheoldred, the apocalypse"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("jace the mind sculptor"),
                matched: Some("jace, the mind sculptor"),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("zilortha strength incarnate"),
                matched: Some("zilortha, strength incarnate"),
                flavor_present: T,
                flavor_folded: Some("godzilla king of the monsters"),
                flavor_matched: Some("godzilla, king of the monsters"),
            },
            Row {
                folded: Some("dirge bat"),
                matched: Some("dirge bat"),
                flavor_present: T,
                flavor_folded: Some("battra dark destroyer"),
                flavor_matched: Some("battra, dark destroyer"),
            },
            Row {
                folded: Some("same folded"),
                matched: Some("same folded"),
                flavor_present: T,
                flavor_folded: Some("same folded"),
                flavor_matched: Some("same-folded"),
            },
            Row {
                folded: Some("null present no flavor"),
                matched: Some("null present no flavor"),
                flavor_present: NUL,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("null present with flavor"),
                matched: Some("null present with flavor"),
                flavor_present: NUL,
                flavor_folded: Some("biollante plant beast form"),
                flavor_matched: Some("biollante, plant beast form"),
            },
            Row {
                folded: Some("present null flavor"),
                matched: Some("present null flavor"),
                flavor_present: T,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("false present with flavor"),
                matched: Some("false present with flavor"),
                flavor_present: F,
                flavor_folded: Some("hidden flavor word"),
                flavor_matched: Some("hidden flavor word"),
            },
            Row {
                folded: None,
                matched: None,
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: None,
                matched: None,
                flavor_present: T,
                flavor_folded: Some("only flavor name"),
                flavor_matched: Some("only flavor name"),
            },
            Row {
                folded: None,
                matched: None,
                flavor_present: T,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: None,
                matched: None,
                flavor_present: NUL,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some(""),
                matched: Some(""),
                flavor_present: F,
                flavor_folded: None,
                flavor_matched: None,
            },
            Row {
                folded: Some("empty flavor"),
                matched: Some("empty flavor"),
                flavor_present: T,
                flavor_folded: Some(""),
                flavor_matched: Some(""),
            },
        ];

        let named = [
            "lightning bolt",
            "lightning greaves",
            "chain lightning",
            "sol ring",
            "the one ring",
            "counterspell",
            "dark ritual",
            "black lotus",
            "swords to plowshares",
            "path to exile",
            "birds of paradise",
            "llanowar elves",
            "llanowar wastes",
            "blood artist",
            "demonic tutor",
            "force of will",
            "rhystic study",
            "cyclonic rift",
            "smothering tithe",
            "arcane signet",
            "command tower",
            "delver of secrets insectile aberration",
            "attrition",
            "abracadabra",
            "aether vial",
            "tarmogoyf",
            "ragavan nimble pilferer",
            "orcish bowmasters",
            "fatal push",
            "thoughtseize",
            "brainstorm",
            "ponder",
            "preordain",
            "mystic remora",
            "esper sentinel",
            "wrath of god",
            "damnation",
            "mox sapphire",
            "1996 world champion",
            "3d printer",
            "2001 monolith",
            "c20 commander",
            "a1b2c3",
            "seance",
            "séance",
            "lim-dûl's vault",
            "limduls vault",
            "jötun grunt",
            "ætherize",
            "dandân",
            "déjà vu",
            "éclair",
            "café",
            "稲妻",
            "神河",
            "太陽の指輪",
            "молния",
            "кольцо",
            "ελληνικά",
            "서울",
            "مصر",
        ];
        for name in named {
            // Folded names are letters, digits and spaces. A flavor name can be anything.
            let folded = |b: u8| b == b' ' || character(b).is_some();
            rows.push(if name.bytes().all(folded) {
                Row::plain(name)
            } else {
                Row {
                    flavor_present: T,
                    flavor_folded: Some(name),
                    flavor_matched: Some(name),
                    ..Row::plain("grizzly bears")
                }
            });
        }

        let reprints = [
            "sol ring",
            "lightning bolt",
            "command tower",
            "arcane signet",
            "llanowar elves",
            "counterspell",
            "dark ritual",
            "swords to plowshares",
            "birds of paradise",
            "rhystic study",
            "path to exile",
            "brainstorm",
            "ponder",
            "the one ring",
            "fable of the mirrorbreaker",
            "demonic tutor",
        ];
        let mut idx = 0;
        while rows.len() < 1280 {
            rows.push(Row::plain(reprints[idx % reprints.len()]));
            idx += 1;
        }
        rows
    }

    fn build_snapshot(rows: &[Row]) -> (TempDir, LoadedSnapshot) {
        let (mut card, stock) = blank_sections(rows.len());
        let mut strings = Strings::default();
        for (i, row) in rows.iter().enumerate() {
            card.p_folded_name[i] = strings.opt(row.folded);
            card.p_name_matched[i] = strings.opt(row.matched);
            card.p_flavor_present[i] = row.flavor_present;
            card.p_flavor_folded[i] = strings.opt(row.flavor_folded);
            card.p_flavor_whole_matched[i] = strings.opt(row.flavor_matched);
        }
        let new_id = put_strings(&mut card, strings);
        for column in [
            &mut card.p_folded_name,
            &mut card.p_name_matched,
            &mut card.p_flavor_folded,
            &mut card.p_flavor_whole_matched,
        ] {
            remap(column, &new_id);
        }
        open(card, stock)
    }

    fn domain_of(w: usize, indices: impl IntoIterator<Item = usize>) -> Bits {
        let mut dom = vec![0u64; w];
        for i in indices {
            set(&mut dom, i);
        }
        dom
    }

    fn generated_words(rows: &[Row]) -> Vec<String> {
        let mut words = BTreeSet::new();
        for row in rows {
            for text in [row.folded, row.flavor_folded].into_iter().flatten() {
                for word in text.split_whitespace() {
                    if !word.is_empty() {
                        words.insert(word.to_owned());
                    }
                    let chars: Vec<char> = word.chars().collect();
                    for len in 1..=3 {
                        for win in chars.windows(len) {
                            words.insert(win.iter().collect());
                        }
                    }
                }
            }
        }
        for c in ('a'..='z').chain('0'..='9') {
            words.insert(c.to_string());
        }
        for extra in [
            "0",
            "1",
            "9",
            "96",
            "1996",
            "3d",
            "2001",
            "é",
            "séance",
            "ö",
            "jötun",
            "û",
            "æ",
            "â",
            "éclair",
            "café",
            "稲",
            "稲妻",
            "神河",
            "太陽",
            "мол",
            "молния",
            "ελλ",
            "서",
            "مصر",
            "zzzz",
            "qqq",
            "notacard",
            "99999",
            "日本語なし",
            "éééé",
        ] {
            words.insert(extra.to_owned());
        }
        words.into_iter().collect()
    }

    #[test]
    fn plain_tri_answers_fixed_cases() {
        // (flavor_present, trigram, in_name, in_flavor, name_more, flavor_more), answer
        let cases = [
            ((F, false, T, NUL, T, T), T),
            ((T, false, F, T, T, T), T),
            ((NUL, true, T, T, T, T), T),
            // A flavour name counts only on a printing marked as having one.
            ((F, false, F, T, T, T), F),
            // An unknown flavour name is no match, except for a trigram word.
            ((T, false, F, NUL, T, T), F),
            ((T, true, F, NUL, T, T), NUL),
            ((NUL, false, F, T, T, T), F),
            ((NUL, true, F, T, T, T), NUL),
            // A printing with no name stays unknown.
            ((F, false, NUL, NUL, T, T), NUL),
            // Typed punctuation must match the same name that holds the word.
            ((F, false, T, NUL, F, T), F),
            ((T, false, F, T, T, F), F),
            ((T, false, T, T, F, T), T),
        ];
        for (case, want) in cases {
            let (present, trigram, in_name, in_flavor, name_more, flavor_more) = case;
            let got = plain_tri(present, trigram, in_name, in_flavor, name_more, flavor_more);
            assert_eq!(got, want, "{case:?}");
        }
    }

    #[test]
    fn name_index_matches_scan_on_generated_words() {
        let rows = test_rows();
        let (_dir, loaded) = build_snapshot(&rows);
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();

        let wide_all = q.all();
        let wide_partial = domain_of(q.w, (0..q.n).filter(|i| i % 8 != 0));
        let narrow_edge = domain_of(q.w, 0..(FEWEST_FOR_INDEX - 1));
        let narrow_small = domain_of(q.w, 0..79);
        assert!(
            wide_partial
                .iter()
                .map(|x| x.count_ones() as usize)
                .sum::<usize>()
                >= FEWEST_FOR_INDEX
        );

        let domains = [wide_all, wide_partial, narrow_edge, narrow_small];
        let words = generated_words(&rows);
        let mut saw_zero = false;
        let mut saw_sparse = false;
        let mut saw_dense = false;

        for word in &words {
            let bytes = word.as_bytes();
            for trigram in [false, true] {
                for dom in &domains {
                    let scan_t =
                        name_plain_scan(&mut q, bytes, bytes, trigram, false, dom, true).unwrap();
                    let scan_f =
                        name_plain_scan(&mut q, bytes, bytes, trigram, false, dom, false).unwrap();
                    let idx_t = plain(&mut q, bytes, trigram, dom, true).unwrap();
                    let idx_f = plain(&mut q, bytes, trigram, dom, false).unwrap();
                    let (idx_t, idx_f) = (bits::both(&idx_t, dom), bits::both(&idx_f, dom));
                    assert_eq!(
                        idx_t, scan_t,
                        "t mismatch for word={word:?} trigram={trigram}"
                    );
                    assert_eq!(
                        idx_f, scan_f,
                        "f mismatch for word={word:?} trigram={trigram}"
                    );

                    let leaves = [Leaf {
                        p: Op::NamePlain {
                            folded: bytes.to_vec(),
                            matched: bytes.to_vec(),
                            trigram,
                            more: false,
                        },
                        q: None,
                    }];
                    q.memo = vec![None];
                    let plain_t = matches(
                        &mut q,
                        &Node::Leaf {
                            index: 0,
                            neg: false,
                        },
                        &leaves,
                        dom,
                        true,
                    )
                    .unwrap();
                    assert_eq!(bits::both(&plain_t, dom), scan_t);

                    q.memo = vec![None];
                    let neg_t = matches(
                        &mut q,
                        &Node::Leaf {
                            index: 0,
                            neg: true,
                        },
                        &leaves,
                        dom,
                        true,
                    )
                    .unwrap();
                    assert_eq!(bits::both(&neg_t, dom), scan_f);

                    let hits = ones(&idx_t).count();
                    if hits == 0 {
                        saw_zero = true;
                    } else if hits * 8 < q.n {
                        saw_sparse = true;
                    } else {
                        saw_dense = true;
                    }
                }
            }
        }
        assert!(saw_zero && saw_sparse && saw_dense);
    }

    #[test]
    fn unhandled_words_and_narrow_domains_use_scan_path() {
        let rows = test_rows();
        let (_dir, loaded) = build_snapshot(&rows);
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let mut q = Q::new(
            &loaded,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(30)),
        )
        .unwrap();
        let wide = q.all();

        assert!(!fits(&q, b"urzas", true, &wide));
        let punct = Op::NamePlain {
            folded: b"urzas".to_vec(),
            matched: b"urza's".to_vec(),
            trigram: true,
            more: true,
        };
        let r = eval_op(&mut q, &punct, &wide, true).unwrap();
        assert!(get(&r, 0), "urza's saga must match");
        assert!(!get(&r, 1), "urzas saga without apostrophe must not match");
        assert!(loaded.name_index.get().is_none());

        assert!(!fits(&q, b"", false, &wide));
        let empty = Op::NamePlain {
            folded: Vec::new(),
            matched: Vec::new(),
            trigram: false,
            more: false,
        };
        let rt = eval_op(&mut q, &empty, &wide, true).unwrap();
        let rf = eval_op(&mut q, &empty, &wide, false).unwrap();
        let et = name_plain_scan(&mut q, b"", b"", false, false, &wide, true).unwrap();
        let ef = name_plain_scan(&mut q, b"", b"", false, false, &wide, false).unwrap();
        assert_eq!((&*rt, &*rf), (et.as_slice(), ef.as_slice()));
        assert!(loaded.name_index.get().is_none());

        assert!(!fits(&q, b"a\0b", false, &wide));
        let nul = Op::NamePlain {
            folded: b"a\0b".to_vec(),
            matched: b"a\0b".to_vec(),
            trigram: false,
            more: false,
        };
        let r = eval_op(&mut q, &nul, &wide, true).unwrap();
        assert_eq!(ones(&r).count(), 0);
        assert!(loaded.name_index.get().is_none());

        for dom in [
            q.zeros(),
            domain_of(q.w, 0..10),
            domain_of(q.w, 0..(FEWEST_FOR_INDEX - 1)),
        ] {
            assert!(!fits(&q, b"bolt", false, &dom));
            let op = Op::NamePlain {
                folded: b"bolt".to_vec(),
                matched: b"bolt".to_vec(),
                trigram: true,
                more: false,
            };
            let rt = eval_op(&mut q, &op, &dom, true).unwrap();
            let rf = eval_op(&mut q, &op, &dom, false).unwrap();
            let et = name_plain_scan(&mut q, b"bolt", b"bolt", true, false, &dom, true).unwrap();
            let ef = name_plain_scan(&mut q, b"bolt", b"bolt", true, false, &dom, false).unwrap();
            assert_eq!((&*rt, &*rf), (et.as_slice(), ef.as_slice()));
            assert!(loaded.name_index.get().is_none());
        }

        let at_bar = domain_of(q.w, 0..FEWEST_FOR_INDEX);
        assert!(fits(&q, b"bolt", false, &at_bar));
        let op = Op::NamePlain {
            folded: b"bolt".to_vec(),
            matched: b"bolt".to_vec(),
            trigram: true,
            more: false,
        };
        let rt = eval_op(&mut q, &op, &at_bar, true).unwrap();
        let rf = eval_op(&mut q, &op, &at_bar, false).unwrap();
        let et = name_plain_scan(&mut q, b"bolt", b"bolt", true, false, &at_bar, true).unwrap();
        let ef = name_plain_scan(&mut q, b"bolt", b"bolt", true, false, &at_bar, false).unwrap();
        let (rt, rf) = (bits::both(&rt, &at_bar), bits::both(&rf, &at_bar));
        assert_eq!((rt, rf), (et, ef));
        let spaced = plain(&mut q, b"sol ring", true, &at_bar, true).unwrap();
        assert_ne!(ones(&spaced).count(), 0);
        assert!(loaded.name_index.get().is_some());
    }

    #[test]
    fn empty_and_all_null_snapshots_do_not_panic() {
        let (_dir, empty) = build_snapshot(&[]);
        let card = empty.card_view().unwrap();
        let stock = empty.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let q = Q::new(
            &empty,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(5)),
        )
        .unwrap();
        assert!(!fits(&q, b"bolt", false, &q.all()));

        let all_null: Vec<Row> = (0..FEWEST_FOR_INDEX)
            .map(|_| Row {
                folded: None,
                matched: None,
                flavor_present: NUL,
                flavor_folded: None,
                flavor_matched: None,
            })
            .collect();
        let (_dir2, nulls) = build_snapshot(&all_null);
        let card = nulls.card_view().unwrap();
        let stock = nulls.stock().unwrap();
        let mut q = Q::new(
            &nulls,
            &card,
            &stock,
            &req,
            Clock::new(Duration::from_secs(5)),
        )
        .unwrap();
        let dom = q.all();
        assert!(fits(&q, b"bolt", false, &dom));
        for trigram in [false, true] {
            let st = name_plain_scan(&mut q, b"bolt", b"bolt", trigram, false, &dom, true).unwrap();
            let sf =
                name_plain_scan(&mut q, b"bolt", b"bolt", trigram, false, &dom, false).unwrap();
            let it = plain(&mut q, b"bolt", trigram, &dom, true).unwrap();
            let if_ = plain(&mut q, b"bolt", trigram, &dom, false).unwrap();
            assert_eq!((it.into_owned(), if_.into_owned()), (st, sf));
        }
    }

    #[test]
    fn stops_when_clock_has_expired() {
        let rows = test_rows();
        let (_dir, loaded) = build_snapshot(&rows);
        let card = loaded.card_view().unwrap();
        let stock = loaded.stock().unwrap();
        let req = json!({ "today": 20_000 });
        let clock = Clock::new(Duration::ZERO);
        std::thread::sleep(Duration::from_millis(2));
        let mut q = Q::new(&loaded, &card, &stock, &req, clock).unwrap();
        let dom = q.all();
        assert_eq!(
            plain(&mut q, b"bolt", true, &dom, true).err(),
            Some(Stop::TimedOut)
        );
    }
}
