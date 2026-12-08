//! One request in, one reply out. Replies are built as bytes behind a 4-byte length:
//! `{"id": <the request's id>, …, "us": <microseconds the daemon spent>}`.

use std::io::Write;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::State;
use crate::geo;
use crate::json_out;
use crate::layout::CardView;
use crate::loaded::{self, LoadedSnapshot};
use crate::query::{Clock, Q, Res, Stop, fail, need_arr, need_num, search};
use crate::regex_engine;
use crate::suggest;

/// The time limit a request gets when it names none.
const TIME_LIMIT: Duration = Duration::from_secs(5);
/// The longest time limit a request may name.
const MAX_TIME_LIMIT_MS: f64 = 60_000.0;

/// A reply's start: the length to fill in, then `{"id":…,`.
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

/// Ends a reply with the time spent and fills in its length.
pub fn finish(out: Vec<u8>, began: Instant) -> Vec<u8> {
    let (mut out, tail) = finish_around(out, b"", began);
    out.extend_from_slice(&tail);
    out
}

/// Ends a reply whose last value, `piece`, is sent from where it lies, between `head` and
/// the tail this returns. The length filled in counts all three.
pub fn finish_around(mut head: Vec<u8>, piece: &[u8], began: Instant) -> (Vec<u8>, Vec<u8>) {
    let tail = format!(",\"us\":{}}}", began.elapsed().as_micros()).into_bytes();
    let len = (head.len() - 4 + piece.len() + tail.len()) as u32;
    head[..4].copy_from_slice(&len.to_le_bytes());
    (head, tail)
}

pub fn error(out: &mut Vec<u8>, timed_out: bool, message: &str) {
    write!(out, "\"ok\":false,\"timedOut\":{timed_out},\"error\":").unwrap();
    json_out::str(out, message.as_bytes());
}

/// A whole error reply.
pub fn error_reply(id: Option<&Value>, message: &str, extra: &str) -> Vec<u8> {
    let began = Instant::now();
    let mut out = begin(id);
    write!(out, "\"ok\":false,\"error\":").unwrap();
    json_out::str(&mut out, message.as_bytes());
    out.extend_from_slice(extra.as_bytes());
    finish(out, began)
}

fn stop_of(error: crate::Error) -> Stop {
    Stop::Fail(error.0)
}

/// A client compiles its ops against one snapshot's tables (closed-term numbers, shop
/// numbers); after a reload it must read the new tables first.
fn check_generation(loaded: &LoadedSnapshot, req: &Value) -> Res<()> {
    let stale = match req.get("gen") {
        Some(Value::String(g)) => *g != loaded.generation,
        Some(Value::Number(g)) => g.to_string() != loaded.generation,
        _ => false,
    };
    if stale {
        return fail("stale generation");
    }
    Ok(())
}

/// A request's time limit, `timeLimitMs` (at most MAX_TIME_LIMIT_MS) else TIME_LIMIT,
/// less what has passed since it was queued.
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

/// The ops the worker pool runs: search, suggest, tags, regex_check and distances, for a
/// request queued at `queued`.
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
            let card = loaded.cards().map_err(stop_of)?;
            let stock = loaded.stock().map_err(stop_of)?;
            let mut q = Q::new(loaded, &card, &stock, req, Clock::new(limit))?;
            search::search(&mut q, req, out)
        }
        "suggest" => {
            let card = loaded.cards().map_err(stop_of)?;
            suggest::suggest(&card, &mut Clock::new(limit), req, out)
        }
        "tags" => tags(loaded, &loaded.cards().map_err(stop_of)?, req, out),
        "regex_check" => {
            out.extend_from_slice(b"\"ok\":true,\"problems\":[");
            for (k, pattern) in need_arr(req, "patterns")?.iter().enumerate() {
                if k > 0 {
                    out.push(b',');
                }
                let Some(pattern) = pattern.as_str() else {
                    return fail("pattern isn't a string");
                };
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
            let stock = loaded.stock().map_err(stop_of)?;
            out.extend_from_slice(b"\"ok\":true,\"metres\":[");
            for k in 0..stock.shop_id.len() {
                if k > 0 {
                    out.push(b',');
                }
                let shop = geo::Place {
                    lat: stock.shop_lat[k],
                    lng: stock.shop_lng[k],
                };
                json_out::float8(out, geo::metres(place, shop));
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

/// How many tags each "kind|squashed name" key names, and how many of them aren't hidden:
/// `[all, visible]`.
fn tags(loaded: &LoadedSnapshot, c: &CardView, req: &Value, out: &mut Vec<u8>) -> Res<()> {
    let mut hidden = vec![false; c.tag_id.len()];
    match req.get("hidden").and_then(Value::as_array) {
        Some(named) => {
            for id in named.iter().filter_map(Value::as_str) {
                if let Some(at) =
                    loaded::parse_uuid(id).and_then(|u| c.tag_id.binary_search(&u).ok())
                {
                    hidden[at] = true;
                }
            }
        }
        None => {
            for &at in &loaded.hidden {
                hidden[at as usize] = true;
            }
        }
    }
    out.extend_from_slice(b"\"ok\":true,\"counts\":[");
    for (x, key) in need_arr(req, "keys")?.iter().enumerate() {
        let Some(key) = key.as_str() else {
            return fail("tag key isn't a string");
        };
        let id = loaded::str_id(c, key.as_bytes());
        let named = if id < 0 {
            &[][..]
        } else {
            match c.tag_name_keys.binary_search(&(id as u32)) {
                Ok(at) => {
                    &c.tag_name_items[c.tag_name_off[at] as usize..c.tag_name_off[at + 1] as usize]
                }
                Err(_) => &[][..],
            }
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
    use serde_json::json;

    use super::*;

    fn left(ms: Value) -> Res<Duration> {
        time_left(&json!({ "timeLimitMs": ms }), Instant::now())
    }

    #[test]
    fn reads_a_time_limit_without_panicking() {
        // JSON has no NaN or infinity: serde_json makes them null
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
}
