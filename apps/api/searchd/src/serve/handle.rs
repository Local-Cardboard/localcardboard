use std::io::Write;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::State;
use crate::geo;
use crate::json_out;
use crate::layout::CardView;
use crate::loaded::{self, LoadedSnapshot};
use crate::query::{Clock, Q, Res, Stop, fail, hidden_tags, need_arr, need_num, search};
use crate::regex_engine;
use crate::suggest;

/// The version of the messages, sent in every reply. The website reads only the version it was
/// built with, so an older daemon can't answer it wrongly while a release replaces both. Raise it
/// here and in daemon-connection.ts when a request, a reply or a row in one changes.
pub const MESSAGES: u32 = 1;

const TIME_LIMIT: Duration = Duration::from_secs(5);
const MAX_TIME_LIMIT_MS: f64 = 60_000.0;

pub fn begin(id: Option<&Value>) -> Vec<u8> {
    let mut out = Vec::with_capacity(4096);
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(b"{\"id\":");
    match id {
        Some(id @ (Value::Number(_) | Value::String(_))) => {
            serde_json::to_writer(&mut out, id).unwrap()
        }
        _ => out.extend_from_slice(b"null"),
    }
    out.push(b',');
    out
}

pub fn finish(out: Vec<u8>, began: Instant) -> Vec<u8> {
    let (mut out, tail) = finish_around(out, b"", began);
    out.extend_from_slice(&tail);
    out
}

pub fn finish_around(mut head: Vec<u8>, piece: &[u8], began: Instant) -> (Vec<u8>, Vec<u8>) {
    let us = began.elapsed().as_micros();
    let tail = format!(",\"messages\":{MESSAGES},\"us\":{us}}}").into_bytes();
    let len = (head.len() - 4 + piece.len() + tail.len()) as u32;
    head[..4].copy_from_slice(&len.to_le_bytes());
    (head, tail)
}

pub fn error(out: &mut Vec<u8>, timed_out: bool, message: &str) {
    write!(out, "\"ok\":false,\"timedOut\":{timed_out},\"error\":").unwrap();
    json_out::str(out, message.as_bytes());
}

pub fn error_reply(id: Option<&Value>, message: &str, extra: &str) -> Vec<u8> {
    let began = Instant::now();
    let mut out = begin(id);
    write!(out, "\"ok\":false,\"error\":").unwrap();
    json_out::str(&mut out, message.as_bytes());
    out.extend_from_slice(extra.as_bytes());
    finish(out, began)
}

fn check_generation(loaded: &LoadedSnapshot, req: &Value) -> Res<()> {
    match req.get("gen") {
        None => Ok(()),
        Some(g) if g.as_str() == Some(loaded.generation().as_str()) => Ok(()),
        Some(_) => fail("stale generation"),
    }
}

fn time_left(req: &Value, queued: Instant) -> Res<Duration> {
    let limit = match req.get("timeLimitMs") {
        None => TIME_LIMIT,
        Some(ms) => {
            let Some(ms) = ms.as_f64().filter(|ms| ms.is_finite() && *ms >= 0.0) else {
                return fail("timeLimitMs must be a non-negative finite number");
            };
            Duration::try_from_secs_f64(ms.min(MAX_TIME_LIMIT_MS) / 1000.0)
                .map_err(|e| Stop::Fail(format!("timeLimitMs: {e}")))?
        }
    };
    let left = limit.saturating_sub(queued.elapsed());
    if left.is_zero() {
        return Err(Stop::TimedOut);
    }
    Ok(left)
}

/// Whether a request is a search with a pattern that may need the backtracking engine, or a
/// check of one, which compiles it.
pub fn is_slow(req: &Value) -> bool {
    fn holds_slow_pattern(value: &Value) -> bool {
        match value {
            Value::Object(fields) if fields.get("k").is_some_and(|k| k == "re") => {
                (fields.get("src").and_then(Value::as_str)).is_some_and(may_backtrack)
            }
            Value::Object(fields) => fields.values().any(holds_slow_pattern),
            Value::Array(items) => items.iter().any(holds_slow_pattern),
            _ => false,
        }
    }
    match req.get("op").and_then(Value::as_str) {
        Some("search") => req.get("leaves").is_some_and(holds_slow_pattern),
        Some("regex_check") => (req.get("patterns").and_then(Value::as_array))
            .is_some_and(|all| all.iter().filter_map(Value::as_str).any(may_backtrack)),
        _ => false,
    }
}

/// Whether a pattern holds what may be a back reference or a lookaround. Without either it runs
/// on the linear engine, or has a linear twin. The thread that serves every client asks this, so
/// it only looks for their first characters and doesn't translate the pattern. A few others pass
/// too, such as an escaped backslash with a digit after it.
fn may_backtrack(pattern: &str) -> bool {
    let bytes = pattern.as_bytes();
    let back_reference = |at: &[u8]| matches!(at, [b'\\', b'1'..=b'9']);
    let lookaround = |at: &[u8]| matches!(at, [b'(', b'?', b'=' | b'!' | b'<']);
    bytes.windows(2).any(back_reference) || bytes.windows(3).any(lookaround)
}

pub fn work(state: &State, req: &Value, queued: Instant) -> Vec<u8> {
    let began = Instant::now();
    let mut out = begin(req.get("id"));
    let mark = out.len();
    let loaded = state.current.load_full();
    if let Err(stop) = run(&loaded, req, queued, &mut out) {
        out.truncate(mark);
        match stop {
            Stop::TimedOut => error(&mut out, true, "timed out"),
            Stop::Fail(message) => error(&mut out, false, &message),
        }
    }
    finish(out, began)
}

fn run(loaded: &LoadedSnapshot, req: &Value, queued: Instant, out: &mut Vec<u8>) -> Res<()> {
    let Some(op) = req.get("op").and_then(Value::as_str) else {
        return fail("op missing");
    };
    check_generation(loaded, req)?;
    let limit = time_left(req, queued)?;
    match op {
        "search" => {
            let card = loaded.card_view();
            let stock = loaded.stock();
            let mut q = Q::new(loaded, &card, &stock, req, Clock::new(limit))?;
            search::search(&mut q, req, out)
        }
        "suggest" => {
            let card = loaded.card_view();
            let prefixes = &loaded.suggest_prefixes;
            suggest::suggest(&card, prefixes, &mut Clock::new(limit), req, out)
        }
        "tags" => tags(loaded, &loaded.card_view(), req, out),
        "regex_check" => {
            let clock = Clock::new(limit);
            out.extend_from_slice(b"\"ok\":true,\"problems\":[");
            for (k, pattern) in need_arr(req, "patterns")?.iter().enumerate() {
                if k > 0 {
                    out.push(b',');
                }
                let Some(pattern) = pattern.as_str() else {
                    return fail("pattern isn't a string");
                };
                clock.check()?;
                match regex_engine::problem(pattern) {
                    Some(problem) => json_out::str(out, problem.as_bytes()),
                    None => out.extend_from_slice(b"null"),
                }
            }
            out.push(b']');
            Ok(())
        }
        "distances" => {
            let place = geo::Place {
                lat: need_num(req, "lat")?,
                lng: need_num(req, "lng")?,
            };
            let stock = loaded.stock();
            out.extend_from_slice(b"\"ok\":true,\"metres\":[");
            for k in 0..stock.shop_id.len() {
                if k > 0 {
                    out.push(b',');
                }
                let shop = geo::Place {
                    lat: stock.shop_lat[k],
                    lng: stock.shop_lng[k],
                };
                json_out::float(out, geo::metres(place, shop));
            }
            out.push(b']');
            Ok(())
        }
        #[cfg(test)]
        "sleep" => {
            std::thread::sleep(Duration::from_millis(need_num(req, "ms")? as u64));
            out.extend_from_slice(b"\"ok\":true");
            Ok(())
        }
        #[cfg(test)]
        "panic" => panic!("a request that panics"),
        _ => fail("unknown op"),
    }
}

fn tags(loaded: &LoadedSnapshot, c: &CardView, req: &Value, out: &mut Vec<u8>) -> Res<()> {
    let hidden = hidden_tags(loaded, c, req);
    out.extend_from_slice(b"\"ok\":true,\"counts\":[");
    for (x, key) in need_arr(req, "keys")?.iter().enumerate() {
        let Some(key) = key.as_str() else {
            return fail("tag key isn't a string");
        };
        let named = match loaded::str_id(c, key.as_bytes())
            .and_then(|id| c.tag_name_keys.binary_search(&(id as u32)).ok())
        {
            Some(at) => {
                &c.tag_name_items[c.tag_name_off[at] as usize..c.tag_name_off[at + 1] as usize]
            }
            None => &[][..],
        };
        let visible = named.iter().filter(|&&t| !hidden[t as usize]).count();
        write!(
            out,
            "{}[{},{visible}]",
            if x > 0 { "," } else { "" },
            named.len()
        )
        .unwrap();
    }
    out.push(b']');
    Ok(())
}

#[cfg(test)]
mod tests {
    use proptest::collection::vec;
    use proptest::prelude::*;
    use proptest::sample::select;
    use serde_json::json;

    use super::*;
    use crate::property_helpers::runs;

    fn left(ms: Value) -> Res<Duration> {
        time_left(&json!({ "timeLimitMs": ms }), Instant::now())
    }

    #[test]
    fn reads_a_time_limit_without_panicking() {
        for bad in [
            json!(-1),
            json!(-0.5),
            json!("5"),
            json!(f64::NAN),
            json!(f64::INFINITY),
        ] {
            let refused = Stop::Fail("timeLimitMs must be a non-negative finite number".into());
            assert_eq!(left(bad.clone()), Err(refused), "{bad}");
        }
        assert_eq!(left(json!(0)), Err(Stop::TimedOut));
        let capped = left(json!(1e308)).unwrap();
        assert!(capped <= Duration::from_secs(60) && capped > Duration::from_secs(59));
        let asked = left(json!(250.5)).unwrap();
        assert!(asked <= Duration::from_micros(250_500) && asked > Duration::from_millis(200));
        let unnamed = time_left(&json!({}), Instant::now()).unwrap();
        assert!(unnamed <= TIME_LIMIT && unnamed > TIME_LIMIT - Duration::from_secs(1));
    }

    #[test]
    fn counts_the_wait_in_the_queue() {
        let queued = Instant::now() - Duration::from_millis(400);
        let left = time_left(&json!({ "timeLimitMs": 1000 }), queued).unwrap();
        assert!(left <= Duration::from_millis(600), "{left:?}");
        let over = time_left(&json!({ "timeLimitMs": 300 }), queued);
        assert_eq!(over, Err(Stop::TimedOut));
    }

    #[test]
    fn finds_a_slow_pattern_anywhere_in_a_search() {
        let with = |p: Value| json!({ "op": "search", "leaves": [{ "p": { "op": "const" } }, { "p": p }] });
        let re = |src: &str| json!({ "op": "strcol", "m": { "k": "re", "src": src } });
        let slow = r"(?in)(a)\1";
        assert!(is_slow(&with(re(slow))));
        assert!(is_slow(&with(
            json!({ "op": "cardsWhose", "sub": re(slow) })
        )));
        let check = |patterns: Value| json!({ "op": "regex_check", "patterns": patterns });
        assert!(is_slow(&check(json!(["(?in)draw", slow]))));
        assert!(!is_slow(&check(json!(["(?in)draw", 5]))));
        assert!(!is_slow(&with(
            json!({ "op": "strcol", "m": { "k": "ilike", "s": slow } })
        )));
        assert!(!is_slow(&json!({ "op": "search" })));
        for quick in [
            "(?in)draw .* cards?",
            r"(?in)\ydraw\y",
            r"(?in)(?:a|\(b\)) \d\+",
        ] {
            assert!(!is_slow(&with(re(quick))), "{quick}");
        }
    }

    proptest! {
        #![proptest_config(runs(20_000))]

        #[test]
        fn calls_no_pattern_quick_that_needs_the_backtracking_engine(
            options in select(vec!["", "(?in)", "(?i)", "(?c)", "(?q)", "(?x)", "(?in)(?#a)"]),
            parts in vec(select(PARTS.split_whitespace().collect::<Vec<_>>()), 1..9),
            icase: bool,
        ) {
            let pattern = format!("{options}{}", parts.concat());
            let needs = regex_engine::translate(&pattern, icase)
                .is_ok_and(|t| t.backtracking && t.linear_words.is_none());
            prop_assert!(!needs || may_backtrack(&pattern), "{}", pattern);
        }
    }

    const PARTS: &str = r"a é 1 = ! < | ( ) (?: (a) ((a)b) (?:(a)|b) (?= (?! (?<= (?<! (?=a) (?!a) (?<=a)
        (?<!a) (?# (?#\) \1 \2 \9 \12 \01 \\ \ \( \c \x5c \y \m \w [ ] [(?=] [\] [[:<:]] * {1,2}
        (a)(b)(c)(d)(e)(f)(g)(h)(i)\9";
}
