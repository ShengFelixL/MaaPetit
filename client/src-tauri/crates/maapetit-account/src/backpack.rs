//! One account's backpack: how many there are of each thing it has, the ingredients of the kitchen included. Whoever wants to
//! know or to change that asks here, and nobody else writes a number: what the scans of the backpack and of the stove read and
//! what the player typed in go in, and what was given away comes off. What follows from it is worked out in `inventory`, and
//! nobody else gets at that: the modules in here are its own.
//!
//! Stored in `config/backpack` (`account_files`), with a section for each tab of the backpack and one for the ingredients.
//! The agent (`backpack_record.py`) reads and writes the same file, but only the ingredients: cooking takes them off as it goes.
use std::collections::BTreeMap;
use std::path::Path;

use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::{json, Map, Value};

pub(super) use super::account_files::BACKPACK as FILES;
use super::account_files::{now, LockedFiles};
use super::account_rules::DEFAULT_KEY;
use super::entries::{Entries, Form, Part, Told};
use super::marks;
use super::materials::{lists_all_of, tabs, valid_material_id, Material, MATERIALS};
use super::reading::{Found, Kept, NotKept, Unsaved};

mod earlier;
mod ingredients;
mod inventory;
mod number;
mod tab;
pub(crate) use earlier::PLACE as EARLIER_PLACE;
use ingredients::{Ingredients, Reading};
use inventory::{Inventory, Seen, INGREDIENTS};
use number::MAX_COUNT;

pub(super) const FORM: Form = Form { version: 1, parts: &[SECTIONS], whole: false, from_earlier: |file| file, told };
/// `{"<tab>" | "ingredients": section}`. What a section says is for `inventory` to tell: one that makes no sense stays as it is.
const SECTIONS: Part = Part { name: "sections", depth: 1, read: |_, section| Some(section.clone()) };
const MAX_CELLS: usize = 4096;
const BAD_SCAN: &str = "背包扫描结果格式无效。";

/// What stands in the entries of one account.
fn inventory_in(root: &Path, key: &str, entries: &Entries) -> Inventory {
    let nothing = Map::new();
    let sections = entries.get(&[SECTIONS.name]).and_then(Value::as_object).unwrap_or(&nothing);
    let ingredients = match sections.get(INGREDIENTS) {
        Some(Value::Null) => Ok(None),
        Some(section) => Ingredients::parse(section).map(Some).ok_or_else(|| FILES.invalid.into()),
        None => earlier::ingredients(root, key),
    };
    Inventory::read(sections, ingredients)
}

/// Only the parts that changed are written, and all of them at once.
fn save(locked: &LockedFiles, key: &str, entries: &mut Entries, inventory: &Inventory, at: &str) -> Result<(), String> {
    let changed = inventory.changed();
    for (name, section) in &changed {
        entries.set(&[SECTIONS.name, name], Some(section.clone()));
    }
    FILES.save(locked, key, &entries.file(&FORM, at))?;
    if changed.contains_key(INGREDIENTS) {
        earlier::clear(locked, key);
    }
    Ok(())
}

/// What a client is told: the inventory (`Inventory::view`), and whether something was recorded before this account was known. That is
/// kept apart and is not in here.
fn told(_: &Form, entries: &Entries, root: &Path, key: &str) -> Result<Told, String> {
    let before = FILES.read(root, DEFAULT_KEY, &FORM).unwrap_or_default();
    let before = before.get(&[SECTIONS.name]).and_then(Value::as_object);
    let anything = before.is_some_and(|sections| sections.values().any(Value::is_object));
    let mut told = Map::new();
    told.insert("inventory".into(), inventory_in(root, key, entries).view());
    told.insert("before_account".into(), json!(key != DEFAULT_KEY && anything));
    if entries.left_out() > 0 {
        told.insert("left_out".into(), json!(entries.left_out()));
    }
    Ok(told)
}

/// Put in what the player typed (`Inventory::type_in`).
pub(super) fn update(locked: &LockedFiles, key: &str, entries: &mut Entries, changes: &Map<String, Value>) -> Result<(), String> {
    let mut inventory = inventory_in(locked.root, key, entries);
    let at = now();
    inventory.type_in(changes, &at)?;
    save(locked, key, entries, &inventory, &at)
}

/// To be called before the cooking record is written: ingredients that an earlier version left in its file come here first.
pub(crate) fn bring_in_ingredients(locked: &LockedFiles, key: &str) -> Result<(), String> {
    if earlier::ingredients(locked.root, key)?.is_none() {
        return Ok(());
    }
    let mut entries = FILES.read(locked.root, key, &FORM)?;
    let mut inventory = inventory_in(locked.root, key, &entries);
    inventory.ingredients_mut()?;
    save(locked, key, &mut entries, &inventory, &now())
}

/// What 「扫描背包」 found, tab by tab.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scanned {
    results: BTreeMap<String, ScannedTab>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScannedTab {
    /// How many there are. Null when the list was not seen from its top to its end: then nobody knows.
    cells: Option<usize>,
    /// Those that were seen and not recognized. All others that were seen are in `items`.
    unknown: usize,
    items: Vec<Cell>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cell {
    /// The game's; missing when no list of ours has what the card said.
    id: Option<u64>,
    /// For whoever reads the report.
    #[serde(rename = "name")]
    _name: IgnoredAny,
    /// Null when the number could not be read.
    count: Option<u64>,
    /// 0 when the thing has none or they could not be read.
    #[serde(default)]
    stars: usize,
}

impl ScannedTab {
    /// A cell that is neither read nor counted as unknown would make everything else look gone.
    fn valid(&self) -> bool {
        let valid = |cell: &Cell| {
            cell.id.is_none_or(|id| valid_material_id(&id.to_string()))
                && cell.count.is_none_or(|n| (1..=MAX_COUNT).contains(&n))
                && cell.stars <= 3
        };
        let seen = self.items.len() + self.unknown;
        seen <= MAX_CELLS && self.cells.is_none_or(|cells| cells == seen) && self.items.iter().all(valid)
    }

    /// How many cells may be something that was counted before. A thing no list has may be one that is new or
    /// written in another way where the lists have everything the tab shows.
    fn doubt(&self, tab: &str) -> u64 {
        let unlisted = self.items.iter().filter(|cell| lists_all_of(tab) && cell.id.is_none()).count();
        (self.unknown + unlisted) as u64
    }

    /// What was recognized. A thing that takes several cells is added up, and is not known when one of them could not be read.
    fn things(&self) -> BTreeMap<String, Reading> {
        let mut things = BTreeMap::<String, Reading>::new();
        for Cell { id, count, stars, .. } in &self.items {
            let Some(id) = id.map(|id| id.to_string()) else { continue };
            let (levels, rank) = MATERIALS.get(&id).map_or((1, 0), |material: &Material| (material.levels(), material.rank));
            let stars = if levels > 1 { *stars } else { 0 };
            let reading = things.entry(id.clone()).or_default();
            match count.filter(|_| levels == 1 || stars > 0) {
                Some(count) => {
                    reading.counts.resize(levels, 0);
                    reading.counts[stars.max(1) - 1] += count;
                }
                None => reading.stacks.push(json!({ "rank": rank, "stars": stars, "count": count, "material": id })),
            }
        }
        things
    }
}

/// Take in what a scan found. The tabs it did not look at stay as they are. The ingredients come from two tabs into one
/// list with what is known of them already: when that does not read, the tabs are saved without them. What it saw is collected, and
/// marked as that (`marks`).
pub(super) fn keep_scan(root: &Path, mut scan: Found) -> Result<Kept, NotKept> {
    let Scanned { results } = scan.read()?;
    if results.is_empty() {
        return Err(NotKept::Nothing);
    }
    let mut seen = BTreeMap::new();
    for (name, tab) in results {
        let name = tabs().find(|known| *known == name).filter(|_| tab.valid()).ok_or(BAD_SCAN)?;
        seen.insert(name, Seen { things: tab.things(), doubt: tab.doubt(name), to_its_end: tab.cells.is_some() });
    }
    let mut record = scan.open(root, &FILES, &FORM)?;
    let things = seen.values().flat_map(|tab| tab.things.keys().cloned()).collect();
    let mut inventory = inventory_in(root, &record.account, &record.entries);
    record.unsaved = inventory.scan(seen, &scan.since, &record.at);
    record.put(|locked, key, entries, at| save(locked, key, entries, &inventory, at))?;
    match marks::see(root, &scan, things) {
        Ok(new) => record.marked = new,
        Err(NotKept::Failed { reason }) => {
            log::warn!("背包扫描看到的没有标为已收集：{reason}");
            record.unsaved.push(Unsaved::Marks);
        }
        Err(_) => {} // it was left over, and the player has changed the marks since
    }
    record.kept()
}

/// What 「扫描料理库存」 found on the list of all ingredients at the stove, in the words of the record (`Ingredients::scan_stove`).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IngredientList {
    /// It was seen from its top to its end: what is not on it is not there.
    whole: bool,
    items: Map<String, Value>,
    unresolved: Vec<Value>,
}

/// Take in what a scan at the stove found. The tabs stay as they are. Unread stacks are no reason not to save the others: they are
/// recorded as such, never as none.
pub(super) fn keep_ingredients(root: &Path, mut scan: Found) -> Result<Kept, NotKept> {
    let IngredientList { whole, items, unresolved } = scan.read()?;
    if !whole && items.is_empty() && unresolved.is_empty() {
        return Err(NotKept::Nothing); // it saw no stack, and does not know whether there is one
    }
    let mut record = scan.open(root, &FILES, &FORM)?;
    record.put(|locked, key, entries, at| {
        let mut inventory = inventory_in(root, key, entries);
        inventory.scan_stove(whole, items, unresolved, &scan.since, at)?;
        save(locked, key, entries, &inventory, at)
    })?;
    record.kept()
}

/// What was taken out of a backpack. Whoever had it taken keeps this with his own record, as it is, and hands it back when it is
/// undone, however much later. What it says only the backpack knows (`Inventory::take`).
pub(crate) struct Receipt(Map<String, Value>);

impl Receipt {
    /// The one that was kept, `None` when this is none.
    pub(crate) fn kept(value: &Value) -> Option<Self> {
        let count = |n: &Value| n.as_u64().is_some_and(|n| n <= MAX_COUNT);
        let valid = |(name, items): (&String, &Value)| {
            let taken = |n: &Value| match n.as_array() {
                Some(levels) => name == INGREDIENTS && levels.iter().all(count),
                None => tabs().any(|tab| tab == name) && count(n),
            };
            items.as_object().is_some_and(|items| items.len() <= MAX_CELLS && items.iter().all(|(id, n)| valid_material_id(id) && taken(n)))
        };
        value.as_object().filter(|parts| parts.iter().all(valid)).cloned().map(Self)
    }

    pub(crate) fn into_kept(self) -> Value {
        Value::Object(self.0)
    }
}

/// Things are taken out of one account's backpack or put back, and another record notes it. Nothing is written before `finish`, and
/// then both are or neither. As long as nothing is taken or put back the backpack is left alone, whatever is wrong with it.
pub(crate) struct Exchange<'a> {
    root: &'a Path,
    key: &'a str,
    open: Option<(LockedFiles<'a>, Entries, Inventory)>,
}

impl<'a> Exchange<'a> {
    pub(crate) fn with(root: &'a Path, key: &'a str) -> Self {
        Self { root, key, open: None }
    }

    fn inventory(&mut self) -> Result<&mut Inventory, String> {
        if self.open.is_none() {
            let locked = FILES.lock(self.root)?;
            let entries = FILES.read(self.root, self.key, &FORM)?;
            let inventory = inventory_in(self.root, self.key, &entries);
            self.open = Some((locked, entries, inventory));
        }
        Ok(&mut self.open.as_mut().unwrap().2)
    }

    /// Take these out, `{"<id>": n}`, as far as they are surely there. `None` when nothing was.
    pub(crate) fn take(&mut self, wanted: &Map<String, Value>) -> Result<Option<Receipt>, String> {
        let taken = self.inventory()?.take(wanted, &now());
        Ok(Some(taken).filter(|taken| !taken.is_empty()).map(Receipt))
    }

    /// Put back what was taken, but nothing of what was counted again since: that was counted without it.
    pub(crate) fn put_back(&mut self, Receipt(taken): &Receipt) -> Result<(), String> {
        self.inventory()?.put_back(taken, &now())
    }

    /// `note` writes the record that keeps the receipts. When it cannot, the backpack is as it was.
    pub(crate) fn finish(self, note: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
        let Some((locked, mut entries, inventory)) = self.open.filter(|(.., inventory)| !inventory.changed().is_empty()) else {
            return note();
        };
        let mut before = inventory_in(self.root, self.key, &entries);
        let saved_at = entries.updated_at.clone();
        save(&locked, self.key, &mut entries, &inventory, &now())?;
        note().inspect_err(|_| {
            before.as_before(inventory.changed().into_keys());
            if let Err(error) = save(&locked, self.key, &mut entries, &before, &saved_at.unwrap_or_else(now)) {
                log::warn!("{error}");
            }
        })
    }
}

#[cfg(test)]
pub(crate) fn put_section(root: &Path, key: &str, name: &str, section: &Value, stamp: &str) {
    let mut entries = FILES.read(root, key, &FORM).unwrap();
    entries.set(&[SECTIONS.name, name], Some(section.clone()));
    FILES.save(&FILES.lock(root).unwrap(), key, &entries.file(&FORM, stamp)).unwrap();
}

/// What the file of an account has under the name of a part.
#[cfg(test)]
pub(crate) fn section(root: &Path, key: &str, name: &str) -> Value {
    let entries = FILES.read(root, key, &FORM).unwrap();
    entries.get(&[SECTIONS.name, name]).cloned().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account_records::AccountRecord;
    use crate::make_temp_root;

    const ACCOUNT: &str = "CN:500000001";

    fn told_of(root: &Path, key: &str) -> Result<Value, String> {
        AccountRecord::backpack.read(root, Some(key))
    }

    fn edit_of(root: &Path, key: &str, changes: Value) -> Result<Value, String> {
        AccountRecord::backpack.update(root, key, changes.as_object().unwrap())
    }

    fn cook(root: &Path, changes: Value) -> Result<Value, String> {
        AccountRecord::cooking.update(root, ACCOUNT, changes.as_object().unwrap())
    }

    /// A scan that reported `{"<tab>": {"unknown": n, "items": [cell]}}`: what the client sees after it.
    fn read(root: &Path, key: &str, mut tabs: Value) -> Result<Value, String> {
        for tab in tabs.as_object_mut().unwrap().values_mut() {
            let read = tab["items"].as_array().map_or(0, Vec::len) as i64;
            tab["cells"] = json!((read + tab["unknown"].as_i64().unwrap_or(0)).max(0));
        }
        let fields = Map::from_iter([("results".to_string(), tabs)]);
        keep_scan(root, Found::now(key, true, fields)).map_err(|why| format!("{why:?}"))?;
        told_of(root, key)
    }

    /// `{"<tab>": {"items": {"<id>": n | null}, "unknown": n}}`, one cell for each thing.
    fn scan(root: &Path, key: &str, mut tabs: Value) -> Result<Value, String> {
        for tab in tabs.as_object_mut().unwrap().values_mut() {
            if let Some(items) = tab["items"].as_object() {
                tab["items"] = items.iter().map(|(id, count)| cell(id, count.as_u64(), 0)).collect();
            }
        }
        read(root, key, tabs)
    }

    fn save(root: &Path, scanned: Value) -> Result<Value, String> {
        scan(root, ACCOUNT, scanned)
    }

    fn cell(id: &str, count: Option<u64>, stars: u64) -> Value {
        json!({ "id": id.parse::<u64>().map_or(json!(id), |id| json!(id)), "name": "", "count": count, "stars": stars })
    }

    /// Something on whose card no name was that our lists have.
    fn unlisted() -> Value {
        json!({ "name": "吳郭魚", "count": 1 })
    }

    /// What the file has of one section after a scan that read these cells.
    fn save_cells(root: &Path, tabs: Value) -> Value {
        read(root, ACCOUNT, tabs).unwrap();
        stored(root, INGREDIENTS)
    }

    fn stored(root: &Path, name: &str) -> Value {
        section(root, ACCOUNT, name)
    }

    fn backpack_path(root: &Path, key: &str) -> std::path::PathBuf {
        FILES.path(root, key)
    }

    /// How many of something a reply says there are.
    fn held(view: &Value, id: &str) -> Value {
        let levels = view["inventory"]["items"][id]["levels"].as_array().into_iter().flatten();
        levels.map(|level| level["count"].clone()).collect()
    }

    /// Set a stored section's time, so that a test can tell two scans apart.
    fn date(root: &Path, name: &str, stamp: &str) {
        let mut section = stored(root, name);
        section["updated_at"] = json!(stamp);
        put_section(root, ACCOUNT, name, &section, stamp);
    }

    /// The client reads the same examples (`client/tests/inventory.test.ts`).
    #[test]
    fn a_client_is_told_what_follows_from_the_record() {
        let examples = include_str!("../../../../../tests/fixtures/cooking/inventory_answers.json");
        for example in serde_json::from_str::<Vec<Value>>(examples).unwrap() {
            let root = make_temp_root("backpack-answers");
            for (name, section) in example["backpack"].as_object().unwrap() {
                put_section(&root, ACCOUNT, name, section, "2026-12-24T00:00:00Z");
            }
            let inventory = &told_of(&root, ACCOUNT).unwrap()["inventory"];
            for (id, answer) in example["answers"].as_object().unwrap() {
                let told = inventory["items"].get(id).or(inventory["unknown"].get(id));
                assert_eq!(told.unwrap_or(&Value::Null), &answer["told"], "{}: {id}", example["says"]);
            }
            for (tab, look) in example["looks"].as_object().into_iter().flatten() {
                assert_eq!(&inventory["looks"][tab], look, "{}: {tab}", example["says"]);
            }
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn a_scan_replaces_its_sections_and_keeps_the_rest_of_the_backpack() {
        let root = make_temp_root("backpack-scan");
        let ingredients = json!({ "items": { "1001": [1, 2, 3] }, "source": "scan" });
        put_section(&root, ACCOUNT, INGREDIENTS, &ingredients, "2026-01-01T00:00:00Z");
        save(&root, json!({ "clothing": { "items": { "7": 1 }, "unknown": 0 } })).unwrap();
        let view = save(&root, json!({ "furniture": { "items": { "1": 26, "2": null }, "unknown": 0 } })).unwrap();
        assert_eq!(view["account_key"], ACCOUNT);
        assert_eq!(stored(&root, "furniture")["items"], json!({ "1": 26, "2": null }));
        assert_eq!(stored(&root, "clothing")["items"], json!({ "7": 1 }));
        assert_eq!(stored(&root, INGREDIENTS), ingredients);
        assert_eq!([held(&view, "1"), held(&view, "7"), held(&view, "1001")], [json!([26]), json!([1]), json!([1, 2, 3])]);
        assert_eq!(view["inventory"]["items"]["2"], json!({ "levels": [
            { "count": 0, "sure": false, "unread": true, "at": stored(&root, "furniture")["updated_at"] },
        ] }));
        assert_eq!(told_of(&root, ACCOUNT).unwrap(), view);
        // Another account has its own backpack.
        let other = told_of(&root, "CN:500000002").unwrap();
        assert_eq!((&other["inventory"]["items"], &other["inventory"]["looks"]), (&json!({}), &json!({})));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_scan_goes_to_the_account_it_read_and_to_no_other() {
        let root = make_temp_root("backpack-account");
        let sign_in = |key: &str| {
            let index = root.join("config/accounts/index.json");
            std::fs::create_dir_all(index.parent().unwrap()).unwrap();
            std::fs::write(index, json!({ "active_game_account": key }).to_string()).unwrap();
        };
        let furniture = |count: u64| json!({ "furniture": { "items": { "1101": count }, "unknown": 0 } });
        let bytes = |key: &str| std::fs::read(backpack_path(&root, key)).unwrap();
        save(&root, furniture(8)).unwrap();
        scan(&root, "CN:500000002", furniture(2)).unwrap();
        let second = bytes("CN:500000002");
        // The client went on to the second account while the first one was scanned.
        sign_in("CN:500000002");
        let view = save(&root, furniture(3)).unwrap();
        assert_eq!((&view["account_key"], &view["accounts"][0]["key"]), (&json!(ACCOUNT), &json!("CN:500000002")));
        assert_eq!(held(&view, "1101"), json!([3]));
        assert_eq!(bytes("CN:500000002"), second);
        let first = bytes(ACCOUNT);
        // Without an account there is nothing to fall back to, signed in or not.
        for active in ["CN:500000002", ""] {
            sign_in(active);
            for key in ["", " ", " CN:500000001", "CN:x", "../x"] {
                assert!(scan(&root, key, furniture(2)).is_err(), "{key:?}");
                assert!(edit_of(&root, key, json!({ "1101": [1] })).is_err(), "{key:?}");
            }
        }
        assert_eq!((bytes(ACCOUNT), bytes("CN:500000002")), (first, second));
        assert!(!backpack_path(&root, "default").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_was_not_seen_is_kept_only_while_cells_were_not_recognized() {
        let root = make_temp_root("backpack-carried");
        let scan = |items: Value, unknown: u64| {
            save(&root, json!({ "furniture": { "items": items, "unknown": unknown } })).unwrap();
            stored(&root, "furniture")
        };
        assert!(scan(json!({ "1": 5, "2": 3, "3": null }), 1).get("carried").is_none());
        date(&root, "furniture", "2026-01-01T00:00:00Z");
        let second = scan(json!({ "1": 4 }), 2);
        assert_eq!(second["items"], json!({ "1": 4 }));
        assert_eq!(second["carried"], json!({ "2": 3, "3": null }));
        assert_eq!(second["carried_at"], "2026-01-01T00:00:00Z");
        // Seen again it is no longer carried. What is missing keeps the time it was read, and the section the oldest.
        date(&root, "furniture", "2026-02-02T00:00:00Z");
        let third = scan(json!({ "2": 1 }), 1);
        assert_eq!(third["carried"], json!({ "1": 4, "3": null }));
        assert_eq!(third["carried_at"], "2026-01-01T00:00:00Z");
        assert_eq!(third["read_at"], json!({ "1": "2026-02-02T00:00:00Z" }));
        let view = told_of(&root, ACCOUNT).unwrap();
        assert_eq!(view["inventory"]["items"]["1"]["levels"], json!([
            { "count": 0, "sure": false, "old": 4, "at": "2026-02-02T00:00:00Z" },
        ]));
        // Every cell was recognized: what is not there is gone.
        let last = scan(json!({ "2": 1 }), 0);
        assert!(["carried", "carried_at", "read_at"].iter().all(|field| last.get(*field).is_none()));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ingredients_a_scan_is_certain_about_change_and_the_others_stay() {
        let root = make_temp_root("backpack-ingredients");
        let before = json!({
            "items": { "41001": [5, 1, 0], "41002": [9, 0, 0], "41003": [2, 0, 0], "50130": [18] },
            "source": "manual", "updated_at": "2026-01-01T00:00:00Z", "coverage": "partial",
            "unresolved": [
                { "rank": 1, "stars": 1, "count": null, "material": "41001" },
                { "rank": 0, "stars": 0, "count": 7 },
            ],
        });
        put_section(&root, ACCOUNT, INGREDIENTS, &before, "2026-01-01T00:00:00Z");
        let unread = json!({ "rank": 2, "stars": 1, "count": null, "material": "41003" });
        let after = save_cells(&root, json!({ "creatures": { "unknown": 0, "items": [
            cell("41001", Some(6), 1), cell("41001", Some(2), 2), cell("41001", Some(1), 3),
            cell("41006", Some(1), 1), cell("41003", None, 1),
        ] } }));
        // 41002 is gone, 41003 there but not read, and the mushrooms were not looked at.
        assert_eq!(after["items"], json!({ "41001": [6, 2, 1], "41006": [1, 0, 0], "50130": [18] }));
        assert_eq!(after["unresolved"], json!([{ "rank": 0, "stars": 0, "count": 7 }, unread]));
        assert_eq!((&after["source"], &after["coverage"]), (&json!("scan"), &json!("partial")));
        assert_ne!(after["updated_at"], before["updated_at"]);
        // It knows nothing of wood, and does not say that there is none.
        assert_eq!(told_of(&root, ACCOUNT).unwrap()["inventory"]["unknown"]["30104"], json!([0]));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_a_doubtful_tab_did_not_show_is_an_old_count_and_no_longer_a_known_one() {
        let root = make_temp_root("backpack-doubtful");
        let (first, second) = ("2026-01-01T00:00:00Z", "2026-02-02T00:00:00Z");
        let before = json!({
            "items": { "41001": [5, 1, 0], "41002": [9, 0, 0], "50130": [18] }, "source": "scan", "updated_at": second,
        });
        put_section(&root, ACCOUNT, INGREDIENTS, &before, second);
        // A creature tab with one cell not recognized: 41001 was seen with one star, 41002 not at all.
        let creatures = |unknown: u64, item: Value| json!({ "creatures": { "unknown": unknown, "items": [item] } });
        let after = save_cells(&root, creatures(1, cell("41001", Some(7), 1)));
        assert_eq!(after["items"], json!({ "41001": [7, 0, 0], "50130": [18] }));
        assert_eq!(after["carried"], json!({ "41001": [0, 1, 0], "41002": [9, 0, 0] }));
        assert_eq!((&after["coverage"], &after["carried_at"]), (&json!("partial"), &json!(second)));
        // The older of two times stays, a level that is seen again is known again.
        let mut older = after.clone();
        older["carried_at"] = json!(first);
        put_section(&root, ACCOUNT, INGREDIENTS, &older, second);
        let after = save_cells(&root, creatures(1, cell("41002", Some(4), 1)));
        assert_eq!(after["items"], json!({ "41002": [4, 0, 0], "50130": [18] }));
        assert_eq!(after["carried"], json!({ "41001": [7, 1, 0] }));
        assert_eq!(after["carried_at"], first);
        // Only a tab read without a doubt says that something is used up.
        let after = save_cells(&root, creatures(0, cell("41002", Some(4), 1)));
        assert_eq!(after["items"], json!({ "41002": [4, 0, 0], "50130": [18] }));
        assert!(after.get("carried").is_none() && after.get("carried_at").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_scan_of_every_ingredient_is_the_whole_inventory() {
        let root = make_temp_root("backpack-all-ingredients");
        let mushrooms = json!({ "unknown": 0, "items": [cell("50130", Some(4), 0)] });
        // The first one ever, of one tab only, does not say that there is nothing else.
        assert_eq!(save_cells(&root, json!({ "planting": mushrooms }))["coverage"], "partial");
        let before = json!({ "items": { "41002": [9, 0, 0] }, "coverage": "partial", "carried": { "41001": [1, 0, 0] } });
        put_section(&root, ACCOUNT, INGREDIENTS, &before, "2026-01-01T00:00:00Z");
        let after = save_cells(&root, json!({ "planting": mushrooms, "creatures": { "unknown": 0, "items": [] } }));
        assert_eq!(after["items"], json!({ "50130": [4] }));
        assert!(["coverage", "carried", "unresolved"].iter().all(|field| after.get(*field).is_none()));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn two_scans_of_one_tab_each_say_as_much_as_one_of_both() {
        let root = make_temp_root("backpack-two-days");
        let planting = json!({ "unknown": 0, "items": [cell("50130", Some(4), 0)] });
        let creatures = json!({ "unknown": 0, "items": [cell("41002", Some(9), 1)] });
        save_cells(&root, json!({ "planting": planting }));
        let view = |tabs: Value| read(&root, ACCOUNT, tabs).unwrap()["inventory"].clone();
        let one = view(json!({ "planting": planting }));
        assert_eq!((&one["complete"], &one["unknown"]["41002"]), (&json!(false), &json!([1, 2, 3])));
        // Wood is on the tab that was scanned, a firefly on the other one.
        assert_eq!([&one["unknown"]["30104"], &one["unknown"]["44062"]], [&Value::Null, &json!([0])]);
        let both = view(json!({ "creatures": creatures }));
        assert_eq!((&both["complete"], &both["unknown"]), (&json!(true), &json!({})));
        assert_eq!(both["looks"], json!({
            "creatures": { "at": both["updated_at"], "unknown": 0, "found": 0, "unread": 0, "old": 0 },
            "planting": { "at": stored(&root, "planting")["updated_at"], "unknown": 0, "found": 0, "unread": 0, "old": 0 },
            "ingredients": { "at": both["updated_at"], "unknown": 0, "found": 2, "unread": 0, "old": 0 },
        }));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_two_tabs_show_is_one_stock() {
        let root = make_temp_root("backpack-two-tabs");
        // Not read on one tab, but on the other.
        let after = save_cells(&root, json!({
            "consumables": { "unknown": 0, "items": [cell("30161", Some(32), 0), cell("50130", Some(3), 0)] },
            "planting": { "unknown": 0, "items": [cell("30161", None, 0), cell("50130", Some(3), 0)] },
        }));
        assert_eq!((&after["items"], after.get("unresolved")), (&json!({ "30161": [32], "50130": [3] }), None));
        // The tab that shows only a part of them says nothing about what it does not show.
        let after = save_cells(&root, json!({ "consumables": { "unknown": 0, "items": [cell("30161", Some(30), 0)] } }));
        assert_eq!(after["items"], json!({ "30161": [30], "50130": [3] }));
        let after = save_cells(&root, json!({ "consumables": { "unknown": 0, "items": [cell("30161", None, 0)] } }));
        assert_eq!((&after["items"], after.get("unresolved")), (&json!({ "30161": [30], "50130": [3] }), None));
        let unread = json!({ "consumables": { "unknown": 0, "items": [cell("120110", None, 0)] } });
        let view = read(&root, ACCOUNT, unread).unwrap()["inventory"].clone();
        assert_eq!(view["items"]["120110"], json!({ "levels": [{ "count": 0, "sure": false, "unread": true, "at": view["updated_at"] }] }));
        // What was found is said all the same after a first scan of such a tab.
        let first = scan(&root, "CN:500000002", json!({ "consumables": { "items": { "30161": 30 }, "unknown": 0 } })).unwrap()["inventory"].clone();
        assert_eq!(first["looks"]["ingredients"], json!({ "at": first["updated_at"], "unknown": 0, "found": 1, "unread": 0, "old": 0 }));
        assert_eq!((&first["complete"], &first["unknown"]["120110"]), (&json!(false), &json!([0])));
        // Of everything else the number that was read last counts, and a typed one is the only one there is.
        save(&root, json!({ "consumables": { "items": { "30104": 7 }, "unknown": 0 }, "planting": { "items": { "30104": 7 }, "unknown": 0 } })).unwrap();
        date(&root, "planting", "2026-01-01T00:00:00Z");
        let view = save(&root, json!({ "consumables": { "items": { "30104": 5 }, "unknown": 0 } })).unwrap();
        assert_eq!(held(&view, "30104"), json!([5]));
        assert_eq!(held(&edit(&root, json!({ "30104": [3] })).unwrap(), "30104"), json!([3]));
        let gone = edit(&root, json!({ "30104": [0] })).unwrap();
        assert_eq!(gone["inventory"]["items"]["30104"]["levels"][0]["sure"], true);
        assert_eq!(held(&gone, "30104"), json!([0]));
        // A gift takes units off the number that counts, and gives them back to it.
        save(&root, json!({ "planting": { "items": { "30104": 3 }, "unknown": 0 } })).unwrap();
        date(&root, "planting", "2026-01-01T00:00:00Z");
        save(&root, json!({ "consumables": { "items": { "30104": 5 }, "unknown": 0 } })).unwrap();
        let receipt = take(&root, json!({ "30104": 4 })).unwrap().into_kept();
        assert_eq!(held(&told_of(&root, ACCOUNT).unwrap(), "30104"), json!([1]));
        put_back(&root, &receipt);
        assert_eq!(held(&told_of(&root, ACCOUNT).unwrap(), "30104"), json!([5]));
        std::fs::remove_dir_all(root).unwrap();
    }

    fn take(root: &Path, things: Value) -> Option<Receipt> {
        let mut exchange = Exchange::with(root, ACCOUNT);
        let receipt = exchange.take(things.as_object().unwrap()).unwrap();
        exchange.finish(|| Ok(())).unwrap();
        receipt
    }

    fn put_back(root: &Path, kept: &Value) {
        let mut exchange = Exchange::with(root, ACCOUNT);
        exchange.put_back(&Receipt::kept(kept).unwrap()).unwrap();
        exchange.finish(|| Ok(())).unwrap();
    }

    #[test]
    fn what_was_taken_is_back_when_it_was_not_noted() {
        let root = make_temp_root("backpack-not-noted");
        earlier_record(&root); // its ingredients have never been in the backpack
        edit(&root, json!({ "30104": [7] })).unwrap();
        let there = || {
            let view = told_of(&root, ACCOUNT).unwrap();
            [held(&view, "30104"), held(&view, "41001"), view["inventory"]["looks"].clone()]
        };
        let in_file = || [stored(&root, "planting")["items"].clone(), stored(&root, INGREDIENTS)["items"].clone()];
        let before = there();
        let mut exchange = Exchange::with(&root, ACCOUNT);
        let things = json!({ "30104": 2, "41001": 3 });
        let receipt = exchange.take(things.as_object().unwrap()).unwrap().unwrap().into_kept();
        assert_eq!(receipt, json!({ "planting": { "30104": 2 }, "ingredients": { "41001": [1, 0, 2] } }));
        assert_eq!(in_file(), [json!({ "30104": 7 }), Value::Null], "nothing is written until it is noted");
        let noted = exchange.finish(|| {
            assert_eq!(in_file(), [json!({ "30104": 5 }), json!({ "41001": [0, 0, 0] })]);
            Err("disk full".into())
        });
        assert_eq!((noted, there()), (Err("disk full".into()), before));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_backpack_that_nothing_is_taken_from_is_left_alone() {
        let root = make_temp_root("backpack-left-alone");
        std::fs::create_dir_all(FILES.dir(&root).join("CN")).unwrap();
        std::fs::write(backpack_path(&root, ACCOUNT), "{}").unwrap();
        assert_eq!(Exchange::with(&root, ACCOUNT).finish(|| Ok(())), Ok(()));
        assert!(Exchange::with(&root, ACCOUNT).take(&Map::new()).is_err());
        assert_eq!(std::fs::read_to_string(backpack_path(&root, ACCOUNT)).unwrap(), "{}");
        for no_receipt in [json!(null), json!({ "toys": { "1": 1 } }), json!({ "planting": { "x": 1 } }), json!({ "planting": { "1": [1] } })] {
            assert!(Receipt::kept(&no_receipt).is_none(), "{no_receipt}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_number_typed_in_during_a_scan_stands_whatever_tab_the_scan_read_it_on() {
        let root = make_temp_root("backpack-typed-meanwhile");
        edit(&root, json!({ "30104": [3] })).unwrap();
        let tab = |count: u64| json!({ "cells": 1, "unknown": 0, "items": [cell("30104", Some(count), 0)] });
        for (began, left) in [("2026-01-01T00:00:00Z", 3), ("9999-12-31T00:00:00Z", 6)] {
            let fields = Map::from_iter([("results".to_string(), json!({ "consumables": tab(7), "planting": tab(6) }))]);
            let mut scan = Found::now(ACCOUNT, true, fields);
            scan.since = began.into();
            keep_scan(&root, scan).unwrap();
            assert_eq!(held(&told_of(&root, ACCOUNT).unwrap(), "30104"), json!([left]), "since {began}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_thing_on_several_cells_is_added_up_unless_one_could_not_be_read() {
        let root = make_temp_root("backpack-cells");
        for (one, other) in [(Some(26), Some(2)), (Some(26), None), (None, Some(2))] {
            save_cells(&root, json!({ "furniture": { "unknown": 0, "items": [cell("1", one, 0), cell("1", other, 0)] } }));
            let sum = one.zip(other).map(|(one, other)| one + other);
            assert_eq!(stored(&root, "furniture")["items"], json!({ "1": sum }));
        }
        let after = save_cells(&root, json!({ "creatures": { "unknown": 1, "items": [
            cell("41001", Some(4), 3), cell("41001", Some(99), 1), cell("41001", Some(12), 1), cell("41002", Some(5), 1),
            cell("41002", None, 2), cell("41006", Some(7), 0), cell("44062", Some(2), 1), cell("44062", Some(1), 2),
        ] } }));
        assert_eq!(after["items"], json!({ "41001": [111, 0, 4], "41002": [5, 0, 0] }));
        assert_eq!(after["unresolved"], json!([
            { "rank": 0, "stars": 2, "count": null, "material": "41002" },
            { "rank": 0, "stars": 0, "count": 7, "material": "41006" },
        ]));
        // Fireflies are no ingredient.
        assert_eq!(stored(&root, "creatures")["items"], json!({ "44062": 3 }));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_thing_that_no_list_has_leaves_a_tab_in_doubt_where_the_lists_have_everything() {
        let root = make_temp_root("backpack-unlisted");
        let before = json!({ "creatures": { "unknown": 0, "items": [cell("41011", Some(6), 1)] }, "planting": { "unknown": 0, "items": [] } });
        save_cells(&root, before);
        // Review of #1606: in a game in 繁體中文 the card of 罗非鱼 says 吳郭魚, which no list has.
        let after = save_cells(&root, json!({
            "others": { "unknown": 0, "items": [cell("201016", Some(3), 0), unlisted()] },
            "furniture": { "unknown": 1, "items": [cell("1101", Some(1), 0), unlisted()] },
            "creatures": { "unknown": 0, "items": [cell("41001", Some(4), 3), unlisted()] },
            "planting": { "unknown": 1, "items": [cell("120110", Some(32), 0), unlisted()] },
        }));
        let doubts = ["others", "furniture", "creatures", "planting"].map(|tab| stored(&root, tab)["unknown"].clone());
        assert_eq!(doubts, [0, 2, 1, 2].map(|n| json!(n)));
        // It may be the one that was counted before, or any other that was not seen.
        assert_eq!(after["items"], json!({ "41001": [0, 0, 4], "120110": [32] }));
        assert_eq!((&after["carried"], &after["coverage"]), (&json!({ "41011": [6, 0, 0] }), &json!("partial")));
        let unknown = &told_of(&root, ACCOUNT).unwrap()["inventory"]["unknown"];
        assert_eq!((&unknown["41002"], &unknown["50130"]), (&json!([1, 2, 3]), &json!([0])));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ingredients_still_in_the_old_place_are_moved_and_malformed_ones_refused() {
        let root = make_temp_root("backpack-old-ingredients");
        let path = root.join("config/cuisine/CN/500000001.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let old = json!({
            "schema_version": 1, "cooking_level": 7, "recipes": {},
            "inventory": { "items": { "41001": [5, 1, 0], "50130": [18] }, "source": "scan" },
        });
        std::fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
        for bad in [
            json!({ "consumables": { "unknown": 0, "items": [{ "id": "41001", "name": "", "count": 3 }] } }),
            json!({ "consumables": { "unknown": 0, "items": [cell("x", Some(1), 0)] } }),
            json!({ "consumables": { "unknown": 0, "items": [cell("41001", Some(1), 4)] } }),
            json!({ "consumables": { "unknown": 0, "items": [cell("41001", Some(0), 1)] } }),
            json!({ "consumables": { "items": [cell("41001", Some(1), 1)] } }),
            json!({ "consumables": { "unknown": 0 } }),
        ] {
            assert!(read(&root, ACCOUNT, bad.clone()).is_err(), "{bad}");
        }
        assert!(!backpack_path(&root, ACCOUNT).exists());
        let view = save(&root, json!({ "consumables": { "items": {}, "unknown": 0 } })).unwrap();
        assert_eq!([held(&view, "41001"), held(&view, "50130")], [json!([5, 1, 0]), json!([18])]);
        assert_eq!(stored(&root, INGREDIENTS), Value::Null);
        let after = save_cells(&root, json!({ "consumables": { "unknown": 0, "items": [cell("41001", Some(7), 1)] } }));
        assert_eq!(after["items"], json!({ "41001": [7, 0, 0], "50130": [18] }));
        let own: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(own.get("inventory").is_none() && own["cooking_level"] == 7);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_malformed_scan_is_refused_and_a_broken_section_reads_as_never_scanned() {
        let root = make_temp_root("backpack-bad-scan");
        for bad in [
            json!({ "ingredients": { "items": {}, "unknown": 0 } }),
            json!({ "furniture": { "items": { "1": 0 }, "unknown": 0 } }),
            json!({ "furniture": { "items": { "x": 1 }, "unknown": 0 } }),
            json!({ "furniture": { "items": {}, "unknown": -1 } }),
            json!({ "furniture": { "items": {} } }),
            json!({ "clothing": { "items": { "1": 1 }, "unknown": 0 }, "furniture": {} }),
        ] {
            assert!(save(&root, bad).is_err());
        }
        for (cells, more) in [(1, json!({})), (0, json!({ "furniture": { "cells": 0, "unknown": 0, "items": [], "rows": 0 } }))] {
            let mut results = json!({ "others": { "cells": cells, "unknown": 0, "items": [] } });
            results.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            let fields = Map::from_iter([("results".to_string(), results)]);
            assert!(keep_scan(&root, Found::now(ACCOUNT, true, fields)).is_err(), "a cell or a field that nobody accounts for");
        }
        assert!(!backpack_path(&root, ACCOUNT).exists());
        put_section(&root, ACCOUNT, "furniture", &json!({ "items": 3 }), "2026-01-01T00:00:00Z");
        let view = told_of(&root, ACCOUNT).unwrap();
        assert_eq!((&view["inventory"]["looks"], &view["inventory"]["unreadable"]), (&json!({}), &json!(["furniture"])));
        let view = save(&root, json!({ "furniture": { "items": { "1": 1 }, "unknown": 9 } })).unwrap();
        assert_eq!(held(&view, "1"), json!([1]));
        // A broken inventory leaves everything else readable, and says nothing about any ingredient.
        put_section(&root, ACCOUNT, INGREDIENTS, &json!({ "items": 3 }), "2026-01-01T00:00:00Z");
        let view = told_of(&root, ACCOUNT).unwrap();
        assert_eq!(held(&view, "1"), json!([1]));
        assert_eq!((&view["inventory"]["complete"], &view["inventory"]["unknown"]["50130"]), (&json!(false), &json!([0])));
        std::fs::remove_dir_all(root).unwrap();
    }

    fn edit(root: &Path, changes: Value) -> Result<Value, String> {
        edit_of(root, ACCOUNT, changes)
    }

    #[test]
    fn a_number_entered_by_hand_stays_until_the_next_scan() {
        let root = make_temp_root("backpack-edit");
        let scan =
            |items: Value, unknown: u32| json!({ "planting": { "items": items, "unknown": unknown } });
        save(&root, scan(json!({ "1": 5, "2": null, "4": 6 }), 1)).unwrap();
        save(&root, scan(json!({ "1": 5, "2": null }), 1)).unwrap();
        date(&root, "planting", "2026-01-01T00:00:00Z");
        let changes = json!({ "1": [0], "2": [7], "4": [8], "5": [0], "41001": [1, 0, 2] });
        let view = edit(&root, changes).unwrap();
        let section = stored(&root, "planting");
        assert_eq!(section["items"], json!({ "2": 7, "4": 8 }));
        // The scan keeps its time and what it said of the other cells.
        assert_eq!(section["updated_at"], "2026-01-01T00:00:00Z");
        assert_eq!(section["unknown"], 1);
        assert_eq!(section["source"], "scan");
        assert!(section.get("carried").is_none() && section.get("carried_at").is_none());
        let edited: Vec<_> = section["edited"].as_object().unwrap().keys().collect();
        assert_eq!(edited, ["1", "2", "4", "5"]);
        assert_eq!(stored(&root, INGREDIENTS)["items"], json!({ "41001": [1, 0, 2] }));
        let typed = |id: &str| view["inventory"]["items"][id]["levels"][0].clone();
        assert_eq!(typed("2"), json!({ "count": 7, "sure": true, "typed": true, "at": section["edited"]["2"] }));
        assert_eq!(typed("5"), json!({ "count": 0, "sure": true, "typed": true, "at": section["edited"]["5"] }));
        assert_eq!(told_of(&root, ACCOUNT).unwrap(), view);
        save(&root, scan(json!({ "1": 3 }), 0)).unwrap();
        let section = stored(&root, "planting");
        assert_eq!(section["items"], json!({ "1": 3 }));
        assert!(section.get("edited").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_number_goes_where_a_scan_would_put_it_and_none_is_a_number_too() {
        let root = make_temp_root("backpack-edit-place");
        // Wood, two insects, and two ingredients, of which there are three star levels and one.
        let view = edit(&root, json!({ "30104": [8], "44053": [2], "44062": [0], "41019": [0, 0, 0], "50195": [5] })).unwrap();
        assert_eq!(stored(&root, "planting")["items"], json!({ "30104": 8 }));
        assert_eq!(stored(&root, "creatures")["items"], json!({ "44053": 2 }));
        assert_eq!(stored(&root, INGREDIENTS)["items"], json!({ "41019": [0, 0, 0], "50195": [5] }));
        assert_eq!((held(&view, "41019"), held(&view, "44062")), (json!([0, 0, 0]), json!([0])));
        assert_eq!([&view["inventory"]["unknown"]["41019"], &view["inventory"]["unknown"]["44062"]], [&Value::Null; 2]);
        // Typed numbers are no scan of any tab.
        let looks: Vec<&String> = view["inventory"]["looks"].as_object().unwrap().keys().collect();
        assert_eq!(looks, [INGREDIENTS]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_was_recorded_before_an_account_was_known_is_mentioned_and_left_alone() {
        let root = make_temp_root("backpack-before-account");
        assert_eq!(told_of(&root, ACCOUNT).unwrap()["before_account"], false);
        let entered = json!({ "30104": [4] });
        let view = edit_of(&root, "default", entered.clone()).unwrap();
        assert_eq!(view["before_account"], false);
        let path = backpack_path(&root, "default");
        let kept = std::fs::read(&path).unwrap();
        let view = told_of(&root, ACCOUNT).unwrap();
        assert_eq!((&view["inventory"]["items"], &view["before_account"]), (&json!({}), &json!(true)));
        let view = edit(&root, entered).unwrap();
        assert_eq!(view["before_account"], true);
        assert_eq!(std::fs::read(&path).unwrap(), kept);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_section_entered_by_hand_does_not_pass_for_a_scan() {
        let root = make_temp_root("backpack-edit-first");
        for bad in [
            json!({ "x": [1] }),
            json!({ "x": null }),
            json!({ "1": [-1] }),
            json!({ "1": [1_000_000] }),
            json!({ "1": 1 }),
            json!({ "1": [1, 2] }),
            json!({ "1": [1], "41001": 3 }),
        ] {
            assert!(edit(&root, bad).is_err());
        }
        assert!(!backpack_path(&root, ACCOUNT).exists());
        edit(&root, json!({ "1": [4] })).unwrap();
        let section = stored(&root, "planting");
        assert_eq!((&section["source"], &section["items"]), (&json!("manual"), &json!({ "1": 4 })));
        let scan = json!({ "planting": { "items": { "2": 1 }, "unknown": 1 } });
        let view = save(&root, scan).unwrap();
        let section = stored(&root, "planting");
        assert_eq!((&section["source"], &section["carried"]), (&json!("scan"), &json!({ "1": 4 })));
        // It is still known to be a number that was typed in, and when.
        assert_eq!(view["inventory"]["items"]["1"]["levels"], json!([
            { "count": 0, "sure": false, "old": 4, "typed": true, "at": section["carried_at"] },
        ]));
        // Nor do ingredients entered here, or the star levels of one that were left open.
        edit(&root, json!({ "41001": [5, null, null] })).unwrap();
        let ingredients = stored(&root, INGREDIENTS);
        assert_eq!(ingredients["items"], json!({ "41001": [5, 0, 0] }));
        assert_eq!(ingredients["unread_levels"], json!({ "41001": [2, 3] }));
        assert_eq!(ingredients["coverage"], "partial");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_backpack_in_an_unknown_format_is_not_overwritten() {
        let root = make_temp_root("backpack-scan-format");
        let path = backpack_path(&root, ACCOUNT);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, br#"{"schema_version": 2, "sections": {}}"#).unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(told_of(&root, ACCOUNT).is_err());
        assert!(save(&root, json!({ "furniture": { "items": {}, "unknown": 0 } })).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn typing_changes_one_ingredient_and_keeps_the_rest() {
        let root = make_temp_root("backpack-one-ingredient");
        let scan = json!({ "items": { "41001": [3, 0, 1], "30161": [12] }, "source": "scan", "updated_at": "2026-12-01T08:00:00Z" });
        put_section(&root, ACCOUNT, INGREDIENTS, &scan, "2026-12-01T08:00:00Z");
        edit(&root, json!({ "41001": [3, 2, 1], "30161": null, "41002": [0, 0, 4] })).unwrap();
        let typed = stored(&root, INGREDIENTS);
        assert_eq!(typed["items"], json!({ "41001": [3, 2, 1], "41002": [0, 0, 4] }));
        assert_eq!(typed["source"], "manual");
        assert!(typed["updated_at"].is_string());
        for bad in [
            json!({ "41001": [] }),
            json!({ "41001": [1, 2, 3, 4] }),
            json!({ "41001": [-1] }),
            json!({ "41001": [1_000_000] }),
            json!({ "41001": [null, null, null] }),
            json!({ "41001": [1, null] }),
        ] {
            assert!(edit(&root, bad.clone()).is_err(), "{bad}");
        }
        assert_eq!(stored(&root, INGREDIENTS), typed);
        // Null forgets anything else as well: nobody knows any more whether there is some.
        let known = |view: &Value| (held(view, "30104"), view["inventory"]["unknown"].get("30104").cloned());
        assert_eq!(known(&edit(&root, json!({ "30104": [0] })).unwrap()), (json!([0]), None));
        assert_eq!(known(&edit(&root, json!({ "30104": null })).unwrap()), (json!([]), Some(json!([0]))));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_list_begun_by_hand_does_not_pass_for_a_complete_one() {
        let root = make_temp_root("backpack-begun-by-hand");
        // Nobody looked for the other ingredients: they are not known, rather than none.
        edit(&root, json!({ "50195": [5] })).unwrap();
        assert_eq!(stored(&root, INGREDIENTS)["coverage"], "partial");
        // A look at the whole list was one at the others, and a number corrected afterwards takes nothing from it.
        put_section(&root, ACCOUNT, INGREDIENTS, &json!({ "items": { "50195": [4] }, "source": "scan" }), "2026-12-01T08:00:00Z");
        edit(&root, json!({ "30161": [5] })).unwrap();
        assert!(stored(&root, INGREDIENTS).get("coverage").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_typed_number_takes_the_place_of_what_a_partial_scan_carried_or_missed_for_it() {
        let root = make_temp_root("backpack-edit-partial");
        let nameless = json!({ "rank": 1, "stars": 2, "count": null });
        let scan = json!({
            "items": { "41001": [0, 4, 0] }, "source": "scan", "coverage": "partial", "updated_at": "2026-12-02T08:00:00Z",
            "unresolved": [{ "rank": 0, "stars": 3, "count": null, "material": "41001" }, nameless],
            "carried": { "41001": [3, 0, 1], "30161": [12] }, "carried_at": "2026-12-01T08:00:00Z",
        });
        put_section(&root, ACCOUNT, INGREDIENTS, &scan, "2026-12-02T08:00:00Z");
        let view = edit(&root, json!({ "41001": [1, 4, 2] })).unwrap();
        let left = stored(&root, INGREDIENTS);
        assert_eq!((&left["items"]["41001"], &left["carried"]), (&json!([1, 4, 2]), &json!({ "30161": [12] })));
        assert_eq!((&left["unresolved"], &left["coverage"]), (&json!([nameless]), &json!("partial")));
        assert_eq!(left["carried_at"], "2026-12-01T08:00:00Z");
        assert_eq!(told_of(&root, ACCOUNT).unwrap(), view);
        // The last old number goes with its time. The scan still did not cover the list.
        edit(&root, json!({ "30161": null })).unwrap();
        let left = stored(&root, INGREDIENTS);
        assert!(["carried", "carried_at"].iter().all(|field| left.get(*field).is_none()) && left["coverage"] == "partial");
        std::fs::remove_dir_all(root).unwrap();
    }

    /// A cooking record from before there was a backpack, with its ingredients in it.
    fn earlier_record(root: &Path) -> (std::path::PathBuf, Value) {
        let path = crate::account_files::COOKING.path(root, ACCOUNT);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let record = json!({
            "schema_version": 1, "cooking_level": 4, "recipes": {}, "collected": null, "collected_recipes": null, "updated_at": "2026-12-01T08:00:00Z",
            "inventory": { "items": { "41001": [1, 0, 2] }, "source": "scan", "updated_at": "2026-12-01T08:00:00Z" },
        });
        std::fs::write(&path, record.to_string()).unwrap();
        (path, record)
    }

    fn json_at(path: &Path) -> Value {
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    #[test]
    fn ingredients_from_before_the_backpack_move_in_with_the_first_change_to_either_record() {
        let by_a_level = |root: &Path| drop(cook(root, json!({ "cooking_level": 5 })).unwrap());
        let by_a_number = |root: &Path| drop(edit(root, json!({ "30161": [7] })).unwrap());
        for (change, level, items) in [
            (&by_a_level as &dyn Fn(&Path), 5, json!({ "41001": [1, 0, 2] })),
            (&by_a_number, 4, json!({ "30161": [7], "41001": [1, 0, 2] })),
        ] {
            let root = make_temp_root("backpack-earlier");
            let (path, record) = earlier_record(&root);
            // Looking, or a change of anything else, leaves them there.
            for view in [told_of(&root, ACCOUNT).unwrap(), edit(&root, json!({ "30104": [1] })).unwrap()] {
                assert_eq!(held(&view, "41001"), json!([1, 0, 2]));
            }
            assert_eq!((json_at(&path), stored(&root, INGREDIENTS)), (record, Value::Null));
            change(&root);
            let own = json_at(&path);
            assert!(own.get("inventory").is_none() && own["cooking_level"] == level, "{own}");
            assert_eq!(stored(&root, INGREDIENTS)["items"], items);
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn the_backpack_wins_over_ingredients_left_in_the_earlier_place() {
        // A move cut short after its first half: the backpack is written, the cooking record not yet.
        let root = make_temp_root("backpack-cut-short");
        let (path, _) = earlier_record(&root);
        let newer = json!({ "items": { "41001": [9] }, "source": "scan", "updated_at": null });
        put_section(&root, ACCOUNT, INGREDIENTS, &newer, "2026-12-02T00:00:00Z");
        assert_eq!(held(&told_of(&root, ACCOUNT).unwrap(), "41001"), json!([9]));
        cook(&root, json!({ "cooking_level": 5 })).unwrap();
        assert_eq!((stored(&root, INGREDIENTS), json_at(&path).get("inventory").cloned()), (newer, None));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ingredients_that_make_no_sense_in_the_earlier_place_are_neither_moved_nor_written_over() {
        for left in [json!({ "items": { "41001": [-1] } }), json!({ "items": {}, "unresolved": [123] })] {
            let root = make_temp_root("backpack-earlier-broken");
            let (path, mut record) = earlier_record(&root);
            record["inventory"] = left;
            std::fs::write(&path, record.to_string()).unwrap();
            assert_eq!(told_of(&root, ACCOUNT).unwrap()["inventory"]["unreadable"], json!([INGREDIENTS]));
            // The rest of that file can be read, and is not written: they would be gone.
            assert_eq!(AccountRecord::cooking.read(&root, Some(ACCOUNT)).unwrap()["cooking_level"], 4);
            assert!(cook(&root, json!({ "cooking_level": 1 })).is_err());
            assert!(edit(&root, json!({ "41001": [1, 0, 0] })).is_err());
            assert_eq!(json_at(&path), record);
            // A look at the whole list says all there is.
            assert_eq!(stove(&root, true, json!({ "30161": [7] }), json!([])), saved());
            assert_eq!(held(&told_of(&root, ACCOUNT).unwrap(), "30161"), json!([7]));
            assert_eq!(json_at(&path).get("inventory"), None);
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn the_mushroom_without_a_price_is_an_ingredient_however_it_got_here() {
        let root = make_temp_root("backpack-mushroom");
        edit(&root, json!({ "50138": [5] })).unwrap();
        assert_eq!(stored(&root, INGREDIENTS)["items"], json!({ "50138": [5] }));
        let after = save_cells(&root, json!({ "planting": { "unknown": 0, "items": [cell("50138", Some(3), 0)] } }));
        assert_eq!((&after["items"], &stored(&root, "planting")["items"]), (&json!({ "50138": [3] }), &json!({})));
        // It was used up.
        let after = save_cells(&root, json!({ "planting": { "unknown": 0, "items": [] } }));
        assert_eq!(after["items"], json!({}));
        std::fs::remove_dir_all(root).unwrap();
    }

    // ── the list of ingredients at the stove ────────────────────────────────
    const BEFORE: &str = "2026-12-01T08:00:00Z";

    fn stove(root: &Path, whole: bool, items: Value, unresolved: Value) -> Result<Kept, NotKept> {
        let fields = json!({ "whole": whole, "items": items, "unresolved": unresolved });
        keep_ingredients(root, Found::now(ACCOUNT, true, fields.as_object().unwrap().clone()))
    }

    fn saved() -> Result<Kept, NotKept> {
        Ok(Kept::whole(ACCOUNT, true))
    }

    #[test]
    fn what_a_whole_list_does_not_show_is_gone_and_what_a_part_does_not_show_is_an_old_number() {
        let root = make_temp_root("stove-whole");
        put_section(&root, ACCOUNT, "furniture", &json!({ "items": { "1": 2 }, "unknown": 0, "updated_at": BEFORE }), BEFORE);
        let unresolved = json!([{ "rank": 1, "stars": 2, "count": null }, { "rank": null, "stars": 0, "count": null }, { "rank": 0, "stars": 0, "count": 3, "material": "41002" }]);
        assert_eq!(stove(&root, true, json!({ "41002": [5, 2, 1], "30161": [7] }), json!([])), saved());
        assert_eq!(stove(&root, false, json!({ "41002": [0, 4, 0] }), unresolved.clone()), saved());
        let part = stored(&root, INGREDIENTS);
        assert_eq!((&part["items"], &part["carried"], &part["coverage"]), (&json!({ "41002": [0, 4, 0] }), &json!({ "30161": [7], "41002": [5, 0, 1] }), &json!("partial")));
        assert_eq!(part["unresolved"].as_array().unwrap().len(), unresolved.as_array().unwrap().len());
        assert_eq!(stove(&root, true, json!({ "41002": [0, 4, 0] }), json!([])), saved());
        let whole = stored(&root, INGREDIENTS);
        assert_eq!(whole["items"], json!({ "41002": [0, 4, 0] }));
        assert!(["carried", "coverage", "unresolved"].iter().all(|field| whole.get(*field).is_none()));
        // It is about nothing else: not the other tabs, nor the cooking record.
        assert_eq!(stored(&root, "furniture")["items"], json!({ "1": 2 }));
        assert!(!crate::account_files::COOKING.path(&root, ACCOUNT).exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_part_of_the_list_without_any_stack_says_nothing_and_a_whole_one_says_that_there_is_none() {
        let root = make_temp_root("stove-nothing");
        stove(&root, true, json!({ "30161": [7] }), json!([])).unwrap();
        let before = stored(&root, INGREDIENTS);
        assert_eq!(stove(&root, false, json!({}), json!([])), Err(NotKept::Nothing));
        assert_eq!(stored(&root, INGREDIENTS), before);
        assert_eq!(stove(&root, true, json!({}), json!([])), saved());
        assert_eq!(stored(&root, INGREDIENTS)["items"], json!({}));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_look_at_the_whole_list_puts_right_an_inventory_that_does_not_read_and_a_part_does_not() {
        let root = make_temp_root("stove-broken");
        let seen = || json!({ "30161": [7] });
        let broken = json!({ "items": { "x": [1] }, "updated_at": BEFORE });
        put_section(&root, ACCOUNT, INGREDIENTS, &broken, BEFORE);
        assert!(stove(&root, false, seen(), json!([])).is_err());
        assert_eq!(stored(&root, INGREDIENTS), broken);
        assert_eq!(stove(&root, true, seen(), json!([])), saved());
        assert_eq!(held(&told_of(&root, ACCOUNT).unwrap(), "30161"), json!([7]));
        // A file of another version stays as it is: the backpack, and the cooking record, where they may have been before.
        let later = r#"{"schema_version": 9, "inventory": "of a later version"}"#;
        std::fs::write(backpack_path(&root, ACCOUNT), later).unwrap();
        assert!(stove(&root, true, seen(), json!([])).is_err());
        assert_eq!(std::fs::read_to_string(backpack_path(&root, ACCOUNT)).unwrap(), later);
        std::fs::remove_file(backpack_path(&root, ACCOUNT)).unwrap();
        let cooking = crate::account_files::COOKING.path(&root, ACCOUNT);
        std::fs::create_dir_all(cooking.parent().unwrap()).unwrap();
        std::fs::write(&cooking, later).unwrap();
        assert!(stove(&root, false, seen(), json!([])).is_err());
        assert_eq!(stove(&root, true, seen(), json!([])), saved());
        assert_eq!(held(&told_of(&root, ACCOUNT).unwrap(), "30161"), json!([7]));
        assert_eq!(std::fs::read_to_string(cooking).unwrap(), later);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_scan_at_the_stove_that_makes_no_sense_changes_nothing() {
        let root = make_temp_root("stove-nonsense");
        for (items, unresolved) in [
            (json!({ "fish": [1] }), json!([])),
            (json!({ "41002": [1, 2, 3, 4] }), json!([])),
            (json!({}), json!([{ "rank": 4 }])),
            (json!({}), json!(["bad"])),
            (json!([]), json!([])),
        ] {
            assert!(stove(&root, true, items.clone(), unresolved.clone()).is_err(), "{items}, {unresolved}");
        }
        assert!(!backpack_path(&root, ACCOUNT).exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
