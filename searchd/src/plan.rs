//! The SQL a build runs, made by `src/db/search/closed-sql.ts` from the code SQL search
//! runs (`npm run searchd:closed-sql`), so the snapshot can't drift from it.

use std::io::Read;
use std::path::Path;

use serde::Deserialize;

use crate::{Result, bail};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub version: u32,
    pub time_zone: String,
    pub hidden_tags: Vec<String>,
    pub queries: Queries,
    pub terms: Vec<Term>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Queries {
    pub printing_ids: String,
    pub printings: String,
    pub printing_ranks: String,
    pub sets: String,
    pub print_counts: String,
    pub illustration_counts: String,
    pub card_types: String,
    pub keywords: String,
    pub tags: String,
    pub taggings: String,
    pub card_names: String,
}

/// A closed-vocabulary term: its key (`word|comparison|value`) and its condition on a
/// card_printing row.
#[derive(Deserialize)]
pub struct Term {
    pub key: String,
    pub sql: String,
}

impl Plan {
    /// Reads the plan from a file, or from standard input for `-`.
    pub fn read(path: &Path) -> Result<Plan> {
        let mut text = String::new();
        if path == Path::new("-") {
            std::io::stdin().read_to_string(&mut text)?;
        } else {
            text = std::fs::read_to_string(path)?;
        }
        let plan: Plan = serde_json::from_str(&text)?;
        if plan.version != 1 {
            bail!("plan version {} isn't 1", plan.version);
        }
        Ok(plan)
    }
}
