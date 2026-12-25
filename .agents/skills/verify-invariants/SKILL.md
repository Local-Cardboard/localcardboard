---
name: verify-invariants
description: "Run the proofs of the API's and website's invariants: Z3, TLA+, Kani, exhaustive and property tests. Use when changing code that a proof names, such as search reading, SQL or ranking, the search daemon and its snapshots, suggestions, deck checks, imports, stock and prices, stock alerts, the dev updater or the website, or when one of those tests or checks fails."
---

# Verify the invariants

Each proof file starts with its claim, its bounds and the code it stands for. Search these folders for the file or symbol you changed, then run what matches. Run commands from the repository root.

- `.agents/skills/verify-invariants/{smt,tla}`
- `apps/{api,web}/test/{proofs,counterexamples,properties}`
- In `apps/api/searchd/src`, the `cfg(kani)` modules and the `proofs`, `exhaustive`, `laws`, `properties` and `against_postgres` tests

[verify-search-fallback](../verify-search-fallback/SKILL.md) separately checks search publication and snapshots.

## What a pass shows

| Check | A pass shows | It leaves open |
| --- | --- | --- |
| Exhaustive tests (`proofs/`, `exhaustive`, `laws`, `against_postgres`) | The real code or SQL kept the law on every case the test enumerates. | Cases past its bounds. A normal run often takes a sample, and some parts are random. |
| Property tests, `counterexamples/` aside | The law held on the random inputs tried. | Every input not tried. This is testing, not proof. |
| Kani | The real Rust function holds for every input within the harness's `unwind` and `assume` bounds. | Larger inputs, and whatever a `kani::stub` replaces. |
| Z3 (`smt/`) | The claim holds on a hand translation, often for any size. Each broken version has a counterexample. | Whether the translation matches the code. Some scripts compare the two on random inputs. Others rely on the tests they name. |
| TLA+ (`tla/`) | Every state of the model within its config's bounds keeps the invariants. Each mutant breaks the one it names. | Whether the code follows the model. No script checks for drift. |

A `kani::should_panic` harness passes only when an assertion fails. It shows where a neighbouring proof's bound ends.

When a check fails, find out whether the code or the proof is wrong. For a model, ask whether the code can take each step of the trace. Never narrow a claim or a bound just to pass.

## Run a normal check

Tests need a database: follow [Running tests](../../../docs/agents/testing.md#running-tests). Build the daemon first, again after any Rust change, so its tests run the current code.

```sh
npm run searchd:build
LCB_SEARCH_DAEMON_TESTS=required npm test -- test/proofs test/counterexamples test/properties
npm run web:test -- test/proofs test/counterexamples test/properties
npm run searchd:test
bash .agents/skills/verify-invariants/check.sh --dry-run
bash .agents/skills/verify-invariants/check.sh <filter>
```

[check.sh](check.sh) runs the Z3 scripts, TLA+ configs, mutants and Kani harnesses. With no filter it runs them all, which takes long: run it in the background. A filter is a substring of a name in the dry run, such as `z3/`, `SearchLine` or `kani/suggest`. It exits 1 if a check fails or a mutant survives, and 2 if nothing ran. `--shard=1/2` takes half of the matching checks. A TLA+ check that passed before is run again only once its model, config, TLC, command line or Java changes, or with `LCB_TLC_FRESH=1`. Its header lists the environment variables.

It needs these tools for the checks you select:

- **Z3:** `node`, `bun`, installed dependencies and a Python with `z3-solver` 5.5.0.0 in `Z3PY`. A virtual environment works: `python3 -m venv <dir> && <dir>/bin/pip install z3-solver==5.5.0.0`.
- **TLA+:** `python3`, plus Java and TLC 1.7.4. `verify-search-fallback/check.sh --install` downloads both.
- **Kani:** `cargo install --locked kani-verifier --version 0.69.0 && cargo kani setup`.

## Run a full one

[Proofs](../../../.github/workflows/proofs.yml) runs this section and all of `check.sh` once a day on `main`, so a break it finds has already merged.

`LCB_PROOFS=full` widens the exhaustive tests to the bounds they claim. It takes far longer. Rust's comparisons with Postgres then need `DATABASE_URL`: a throwaway database that can use `pg_trgm` and PostGIS.

```sh
LCB_PROOFS=full LCB_SEARCH_DAEMON_TESTS=required npm test -- test/proofs
LCB_PROOFS=full npm run web:test -- test/proofs
(cd apps/api/searchd && LCB_PROOFS=full cargo test --release --locked)
```

Add `-t "<test name>"` or a file path to run one TypeScript proof.

## Run a longer random one

`LCB_PROPERTY_SCALE` multiplies the number of random inputs in tests that count them with `runs`, in TypeScript and Rust. Other property tests keep their fixed counts. Use it after changing code a property covers.

```sh
LCB_PROPERTY_SCALE=50 LCB_SEARCH_DAEMON_TESTS=required npm test -- test/properties/<file>
(cd apps/api/searchd && LCB_PROPERTY_SCALE=50 cargo test --release --locked)
```

## `it.fails`

An `it.fails` test states the right behaviour for a known bug. It passes while the body throws and fails once the body passes. When your fix turns one red, make it a plain `it`. Any error keeps it green, including broken setup, so after changing one, run it as `it` once and check it fails on the intended assertion.
