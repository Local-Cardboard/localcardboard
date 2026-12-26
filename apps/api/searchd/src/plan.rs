use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::{Result, bail};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub version: u32,
    pub fallback_time_zone: String,
    pub hidden_tags: Vec<String>,
    pub queries: Queries,
    pub terms: Vec<Term>,
    #[serde(default)]
    pub land_lists: HashMap<String, Vec<String>>,
    #[serde(default)]
    pub printings_range: Option<String>,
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
    #[serde(default)]
    pub digital_printings: Option<String>,
    pub card_types: String,
    pub keywords: String,
    pub tags: String,
    pub taggings: String,
    pub card_names: String,
    pub name_words: String,
    pub name_word_keys: String,
    pub name_keys: String,
    #[serde(flatten)]
    pub stock: StockQueries,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StockQueries {
    pub shops: String,
    pub lines: String,
}

#[derive(Deserialize)]
pub struct StockPlan {
    pub version: u32,
    #[serde(flatten)]
    pub queries: StockQueries,
}

#[derive(Deserialize)]
pub struct Term {
    pub key: String,
    pub sql: String,
    #[serde(default)]
    pub native: bool,
}

fn read_text(path: &Path) -> Result<String> {
    if path == Path::new("-") {
        let mut text = String::new();
        std::io::stdin().read_to_string(&mut text)?;
        Ok(text)
    } else {
        Ok(std::fs::read_to_string(path)?)
    }
}

impl Plan {
    pub fn read(path: &Path) -> Result<Plan> {
        let plan: Plan = serde_json::from_str(&read_text(path)?)?;
        if plan.version != 1 {
            bail!("plan version {} isn't 1", plan.version);
        }
        Ok(plan)
    }
}

impl StockPlan {
    pub fn read(path: &Path) -> Result<StockPlan> {
        let plan: StockPlan = serde_json::from_str(&read_text(path)?)?;
        if plan.version != 1 {
            bail!("stock plan version {} isn't 1", plan.version);
        }
        Ok(plan)
    }
}
