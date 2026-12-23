use std::time::{Duration, Instant};

use proptest::prelude::*;
use proptest::test_runner::Config;

use super::Clock;

/// Up to six seconds, often next to none or next to the second a lookup gets.
fn spans() -> impl Strategy<Value = Duration> {
    prop_oneof![0..3_000u64, 999_000..1_001_000u64, 0..6_000_000u64].prop_map(Duration::from_micros)
}

proptest! {
    #![proptest_config(Config { cases: 500, failure_persistence: None, ..Config::default() })]

    // #489: the lookup for a "did you mean" had a second of its own after a search that
    // might have used all five, so an answer could take six.
    #[test]
    fn a_capped_clock_stops_at_its_own_limit_or_the_first_clocks_whichever_is_sooner(
        left in spans(),
        limits in prop::collection::vec(spans(), 1..4),
    ) {
        let mut clock = Clock::new(left);
        for limit in limits {
            let earliest = Instant::now() + limit;
            let capped = clock.capped(limit);
            let latest = Instant::now() + limit;
            prop_assert!(capped.deadline() <= clock.deadline());
            prop_assert!(capped.deadline() <= latest);
            prop_assert!(capped.deadline() >= clock.deadline().min(earliest));
            clock = capped;
        }
    }
}
