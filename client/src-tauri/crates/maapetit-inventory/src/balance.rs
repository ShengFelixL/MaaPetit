//! Replacements establish a balance. Deltas (consuming, giving, undoing) never move it.
//! All callers compare the original action interval with the same per-level markers.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::number::Touched;
use crate::materials::{valid_material_id, MAX_MATERIALS};

pub(super) const MAX_STARS: usize = 3;
pub(super) type Calibrations = BTreeMap<String, [u64; MAX_STARS]>;

/// Tab items have one level. Ingredient markers stay in the ingredient section for the agent.
#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Balances {
    #[serde(default)]
    pub calibrated_us: Calibrations,
    /// A late count must not undo a newer delta. Another independent debit still applies.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub adjusted_us: Calibrations,
    /// Runs of one source are serial. Keep one cursor per source, independent of later scans.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub applied: BTreeMap<String, Cursor>,
}

impl Balances {
    pub fn parse(value: &serde_json::Value) -> Option<Self> {
        let saved: Self = serde_json::from_value(value.clone()).ok()?;
        for table in [&saved.calibrated_us, &saved.adjusted_us] {
            if table.len() > MAX_MATERIALS || !table.keys().all(|id| valid_material_id(id)) {
                return None;
            }
        }
        Some(saved)
    }
}

#[derive(Deserialize, Serialize)]
pub(super) struct Cursor {
    pub session: String,
    pub batches: usize,
    pub end_us: u64,
    pub review: bool,
}

pub(super) fn calibrate(table: &mut Calibrations, replaced: Touched, at_us: u64) {
    for (id, levels) in replaced {
        for level in levels.into_iter().filter(|level| *level < MAX_STARS) {
            let marks = table.entry(id.clone()).or_default();
            marks[level] = marks[level].max(at_us);
        }
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Order {
    Apply,
    Covered,
    Review,
}

/// Only an operation strictly on one side of every possible level is unambiguous.
pub(super) fn decide(
    balances: &Calibrations,
    adjustments: Option<&Calibrations>,
    id: &str,
    levels: std::ops::Range<usize>,
    start: u64,
    end: u64,
    cached: bool,
) -> Order {
    if start == 0 || start > end || levels.is_empty() || levels.end > MAX_STARS {
        return Order::Review;
    }
    let replaced = balances.get(id).copied().unwrap_or_default();
    let adjusted = adjustments.and_then(|rows| rows.get(id)).copied().unwrap_or_default();
    let mut marks = levels.map(|i| replaced[i].max(adjusted[i]));
    if marks.clone().all(|mark| mark < start || (cached && mark == end)) {
        Order::Apply
    } else if marks.all(|mark| mark > end) {
        Order::Covered
    } else {
        Order::Review
    }
}
