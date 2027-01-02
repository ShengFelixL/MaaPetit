//! A workbench report is cumulative. Only confirmed rounds whose materials
//! agree with the catalog can spend a balance. The queue itself stays on the device.
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;

use serde::de::IgnoredAny;
use serde::Deserialize;

use super::{inventory_in, save, FILES, FORM};
use maapetit_inventory::{Change, Changes, SettlementError};
use crate::reading::{Found, Kept, NotKept, Unsaved, BAD_REPORT};

const SOURCE: &str = "craft";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Report {
    queue: Vec<Line>,
    batches: Vec<Batch>,
    #[serde(rename = "crafted")]
    _crafted: IgnoredAny,
    #[serde(rename = "carried")]
    _carried: IgnoredAny,
}

#[derive(Deserialize)]
struct Line {
    id: String,
    name: String,
    made: u64,
    count: u64,
    state: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    id: String,
    start_us: u64,
    end_us: u64,
    made: u64,
    materials: Vec<(String, u64)>,
}

#[derive(Deserialize)]
struct Piece {
    id: u64,
    name: String,
    #[serde(default)]
    craft: BTreeMap<String, u64>,
}

static PIECES: LazyLock<BTreeMap<String, Piece>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Catalog { items: Vec<Piece> }
    let catalog: Catalog = serde_json::from_str(include_str!("../../../../../src/data/handbook/furniture.json")).expect("furniture catalog");
    catalog.items.into_iter().filter(|item| !item.craft.is_empty()).map(|item| (item.id.to_string(), item)).collect()
});

// Names alone are ambiguous (e.g. 竹子). Identity always comes from the recipe.
static NAMES: LazyLock<BTreeMap<String, String>> = LazyLock::new(|| {
    let items: Vec<(u64, String, IgnoredAny, IgnoredAny)> =
        serde_json::from_str(include_str!("../../../../../../resource/data/bag_items.json")).expect("bag items");
    items.into_iter().map(|(id, name, _, _)| (id.to_string(), name)).collect()
});

impl Batch {
    fn recipe(&self, piece: &'static Piece) -> Option<&'static BTreeMap<String, u64>> {
        let matches = piece.craft.iter().all(|(id, need)| {
            self.materials.iter().any(|(label, n)| NAMES.get(id) == Some(label) && n == need)
        });
        (matches && self.materials.len() == piece.craft.len()).then_some(&piece.craft)
    }
}

pub(crate) fn keep_crafts(root: &Path, mut scan: Found) -> Result<Kept, NotKept> {
    let Report { queue, batches, .. } = scan.read()?;
    if batches.is_empty() {
        return Err(NotKept::Nothing);
    }
    let lines: BTreeMap<_, _> = queue.iter().map(|line| (line.id.as_str(), line)).collect();
    if queue.len() > 100 || lines.len() != queue.len() || scan.session.is_empty() {
        return Err(BAD_REPORT.into());
    }
    let mut totals = BTreeMap::new();
    for batch in &batches {
        if !(1..=99).contains(&batch.made) || !lines.contains_key(batch.id.as_str()) {
            return Err(BAD_REPORT.into());
        }
        *totals.entry(batch.id.as_str()).or_insert(0_u64) += batch.made;
    }
    if queue.iter().any(|line| !(1..=999).contains(&line.count) || line.made > line.count
        || totals.get(line.id.as_str()).copied().unwrap_or(0) != line.made) {
        return Err(BAD_REPORT.into());
    }

    let review = queue.iter().any(|line| matches!(line.state.as_str(), "unknown" | "working"));
    let changes = batches.iter().map(|batch| {
        let piece = PIECES.get(&batch.id).filter(|piece| piece.name == lines[batch.id.as_str()].name);
        Change {
            start: batch.start_us,
            end: batch.end_us,
            produced: piece.map(|_| (batch.id.as_str(), batch.made)),
            used: piece.and_then(|piece| batch.recipe(piece)).map(|recipe| {
                recipe.iter().map(|(id, need)| (id.as_str(), need * batch.made)).collect()
            }),
        }
    }).collect();
    let mut record = scan.open_changes(root, &FILES, &FORM)?;
    let mut inventory = inventory_in(root, &record.account, &record.entries);
    let result = Changes { source: SOURCE, changes, review }.apply(&mut inventory, &scan.session, &record.at);
    let review = result.map_err(|error| match error {
        SettlementError::Invalid => NotKept::from(BAD_REPORT),
        SettlementError::Outdated => NotKept::Outdated,
        SettlementError::Unreadable(reason) => NotKept::from(reason),
    })?;
    if !inventory.changed().is_empty() {
        record.put(|locked, key, entries, at| save(locked, key, entries, &inventory, at))?;
    }
    if review {
        record.unsaved.push(Unsaved::Materials);
    }
    record.kept()
}
