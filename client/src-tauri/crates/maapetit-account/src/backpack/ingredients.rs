//! What an account has of each ingredient, and how sure that is.
//!
//! Recorded is what was seen and typed in: a number for each star level, when that was, and for
//! every place that shows all of a category of ingredients (`materials::PLACES`) when somebody last
//! looked there and whether anything stayed open. What follows from it is worked out here when
//! somebody asks. The last look at its place decides:
//!
//! - a number read or typed in since that look stands;
//! - what a look that left nothing open did not show is not there;
//! - after a look that left something open, what it did not show is an old number, or not known.
//!
//! Looks are kept in their order, and old numbers apart from those that stand, so nothing depends
//! on the computer's clock: the times only say how old a number is. There is one exception, within
//! the few minutes of one look: a number typed in while it was under way is newer than what it read,
//! and stands (`Number::typed_during`).
//!
//! What a look makes of the numbers is said here alone. The agent changes them for what cooking reads in a slot and what it
//! uses up, and works out what follows from them as well (`shared/inventory.py`): both read the cases in
//! `tests/fixtures/cooking/inventory_events.json`. A client is told what follows (`View`) and decides
//! nothing. How it is written down is in `file`; it is one part of the `inventory`.
use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::number::{which_tab_counts, Level, Number, Shown, Summary, MAX_COUNT};
use crate::materials::{valid_material_id, Material, MATERIALS, MAX_MATERIALS, PLACES, STOVE};

mod file;

const MAX_STARS: usize = 3;

#[derive(Serialize)]
pub(super) struct Item {
    /// One for each star level, the lowest first; one for a thing without.
    pub levels: Vec<Level>,
    /// A stack of it was seen whose stars nobody could read: there may be more at any level.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub starless: bool,
}

/// What a client is told. A material that is neither in `items` nor in `unknown` is not there.
#[derive(Serialize)]
pub(super) struct View {
    /// By id, everything there is a number of or that was seen.
    pub items: BTreeMap<String, Item>,
    /// What may be there all the same, also what is no ingredient: the star levels, 0 for a material without.
    pub unknown: BTreeMap<String, Vec<usize>>,
    /// The stacks at the stove that nobody recognized, and how many could not be read in all.
    unrecognized: Vec<Value>,
    unread_stacks: usize,
    /// The last look at every ingredient left nothing open.
    complete: bool,
    /// How the ingredients were changed last, `"scan"` or `"manual"`, and when.
    source: &'static str,
    updated_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct Look {
    place: String,
    at: Option<String>,
    /// Nothing stayed open: what this look did not show is not there.
    whole: bool,
}

/// All there is of the ingredient can be seen at the place. The stove lists whatever can be in the inventory.
fn shown_at(place: &str, id: &str) -> bool {
    place == STOVE || MATERIALS.get(id).is_some_and(|material| material.shown_at(place))
}

impl Look {
    fn shows(&self, id: &str) -> bool {
        shown_at(&self.place, id)
    }
}

/// What a scan read of one ingredient.
#[derive(Clone, Default)]
pub(super) struct Reading {
    /// A number for each star level; empty when no stack of it could be read.
    pub counts: Vec<u64>,
    /// The stacks that could not, as in `Ingredients`.
    pub stacks: Vec<Value>,
}

impl Reading {
    /// How many there are in all; `None` when a stack could not be read.
    pub(super) fn total(&self) -> Option<u64> {
        self.stacks.is_empty().then(|| self.counts.iter().sum())
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Ingredients {
    /// By material id, one for each star level; `None` is not known.
    numbers: BTreeMap<String, Vec<Option<Number>>>,
    /// Seen but not read: `{"rank", "stars", "count"}`, with `"material"` when it was recognized, and `"at"` where no
    /// look says when that was.
    stacks: Vec<Value>,
    /// The last one at each place, the oldest first.
    looks: Vec<Look>,
    /// What changed it last, and when.
    by_hand: bool,
    updated_at: Option<String>,
}

/// What happened.
impl Ingredients {
    /// Somebody went through what `place` shows. `whole`: nothing stayed open.
    fn look(&mut self, place: &str, whole: bool, found: &BTreeMap<String, Reading>, at: &str) {
        let look = Look { place: place.to_string(), at: Some(at.to_string()), whole };
        let listed = self.numbers.keys().filter(|id| look.shows(id));
        let ids: BTreeSet<String> = listed.chain(found.keys()).cloned().collect();
        for id in ids {
            let counts = found.get(&id).map(|reading| &reading.counts).filter(|counts| !counts.is_empty());
            let mut before = self.numbers.remove(&id).unwrap_or_default();
            if let Some(counts) = counts.filter(|counts| counts.len() != before.len()) {
                before = vec![None; counts.len()];
            }
            let levels = before.into_iter().enumerate();
            self.put(id, levels.map(|(level, before)| after_look(before, counts.map(|counts| counts[level]), whole, at)).collect());
        }
        // What a look could not read says something only as long as it is the last one. Of a stack that it cannot
        // name only the stove's list says so much.
        self.stacks.retain(|stack| match stack["material"].as_str() {
            None => place != STOVE,
            Some(id) => !look.shows(id),
        });
        self.stacks.extend(found.values().flat_map(|reading| reading.stacks.iter().cloned()));
        self.looks.retain(|look| look.place != place);
        self.looks.push(look);
        self.drop_outdated_looks();
    }

    /// A look says nothing any more once all it showed was looked at again, and neither do the stacks
    /// that nobody recognized in it.
    fn drop_outdated_looks(&mut self) {
        let last: Vec<Look> = PLACES[STOVE].iter().filter_map(|category| self.last_look_at(category).cloned()).collect();
        self.looks.retain(|look| last.contains(look));
        if !self.looks.iter().any(|look| look.place == STOVE) {
            self.stacks.retain(|stack| stack["material"].is_string());
        }
    }

    /// Put in what a scan read on some tabs of the backpack: the names of those that show all of a category,
    /// each with whether nothing stayed open there, and what was read, wherever it was. The scan began at `since`.
    pub(super) fn scan(&mut self, tabs: &[(&str, bool)], mut found: BTreeMap<String, Reading>, since: &str, at: &str) {
        let typed = |number: &Option<Number>| number.clone().filter(|number| number.typed_during(since, at));
        let typed: Vec<(String, Vec<Option<Number>>)> =
            self.numbers.iter().map(|(id, numbers)| (id.clone(), numbers.iter().map(typed).collect())).collect();
        for (tab, whole) in tabs {
            let (here, elsewhere) = found.into_iter().partition(|(id, _)| shown_at(tab, id));
            found = elsewhere;
            self.look(tab, *whole, &here, at);
        }
        // Seen on a tab that shows only part of its category: that says how many there are, and nothing of others.
        // No look has the time of a stack there, so it keeps its own. The list has one row for an ingredient, whatever
        // tab it was read on, so what stands there is taken for the word of the tab that shows all of its category.
        for (id, reading) in found {
            let (recorded, read) = (self.in_one(&id), Number::read(reading.total(), at));
            let recorded = recorded.as_ref().map(|number| Shown { tab: false, number, home: true });
            if which_tab_counts(recorded.into_iter().chain([Shown { tab: true, number: &read, home: false }])) == Some(false) {
                continue;
            }
            self.remove(&id);
            self.stacks.extend(reading.stacks.into_iter().map(|mut stack| {
                stack["at"] = json!(at);
                stack
            }));
            self.put(id, reading.counts.into_iter().map(|count| Some(Number::read(Some(count), at))).collect());
        }
        for (id, numbers) in typed.into_iter().filter(|(_, numbers)| numbers.iter().any(Option::is_some)) {
            let entered: Vec<Option<u64>> = numbers.iter().map(|number| number.as_ref()?.count).collect();
            if self.enter(&id, &entered, at).is_some() {
                let entered = self.numbers.get_mut(&id).into_iter().flatten();
                entered.zip(numbers).filter(|(_, number)| number.is_some()).for_each(|(entered, number)| *entered = number);
            }
        }
        self.by_hand = false;
        self.updated_at = Some(at.to_string());
    }

    /// Put in what a scan of the list at the stove read, in the form of a section: `items`, how many there are at each star level,
    /// and `unresolved`, the stacks that it could not read, some of them without a name.
    pub(super) fn scan_stove(&mut self, whole: bool, items: Map<String, Value>, unresolved: Vec<Value>, since: &str, at: &str) -> Result<(), String> {
        let counts = file::clean_counts(&Value::Object(items));
        let stacks: Option<Vec<Value>> = unresolved.iter().map(file::clean_unresolved).collect();
        let (counts, stacks) = counts.zip(stacks.filter(|stacks| stacks.len() <= MAX_MATERIALS)).ok_or("库存扫描结果格式无效。")?;
        let mut found: BTreeMap<String, Reading> = counts.into_iter().map(|(id, counts)| (id, Reading { counts, stacks: Vec::new() })).collect();
        let (named, nameless): (Vec<Value>, Vec<Value>) = stacks.into_iter().partition(|stack| stack["material"].is_string());
        for stack in named {
            found.entry(stack["material"].as_str().unwrap_or_default().into()).or_default().stacks.push(stack);
        }
        self.scan(&[(STOVE, whole)], found, since, at);
        self.stacks.extend(nameless);
        Ok(())
    }

    /// The star levels of an ingredient as one number: of those that stand or, without any, of the old ones. Whatever is
    /// recorded is from before, so it needs no time.
    fn in_one(&self, id: &str) -> Option<Number> {
        let (old, stand): (Vec<_>, Vec<_>) = self.numbers.get(id)?.iter().flatten().partition(|number| number.old);
        let (old, numbers) = if stand.is_empty() { (true, old) } else { (false, stand) };
        let count = numbers.iter().map(|number| number.count).sum::<Option<u64>>().filter(|_| !numbers.is_empty())?;
        Some(Number { count: Some(count), at: None, typed: false, old })
    }

    /// Numbers typed in: `{"<material id>": [count per star level] | null}`, where a null in the place of a
    /// count is a level that was not touched and null instead of all takes the ingredient out.
    pub(super) fn type_in(&mut self, changes: &Value, at: &str) -> Result<(), String> {
        let changes = changes.as_object().ok_or("库存修改格式无效。")?;
        for (id, change) in changes {
            if !valid_material_id(id) {
                return Err("材料编号无效。".into());
            }
            if change.is_null() {
                self.remove(id);
                continue;
            }
            let entered = file::entered_counts(change).ok_or("库存数量无效。")?;
            self.enter(id, &entered, at).ok_or("库存数量无效。")?;
        }
        if self.numbers.len() > MAX_MATERIALS {
            return Err("库存材料过多。".into());
        }
        self.by_hand = true;
        self.updated_at = Some(at.to_string());
        Ok(())
    }

    /// `None` when some levels are left open and the ingredient is recorded with another number of them.
    fn enter(&mut self, id: &str, entered: &[Option<u64>], at: &str) -> Option<()> {
        let still_open: Vec<u64> = (1..).zip(entered).filter(|(_, count)| count.is_none()).map(|(star, _)| star).collect();
        let mut numbers = self.numbers.remove(id).unwrap_or_else(|| self.unlisted(id, entered.len()));
        if numbers.len() != entered.len() {
            if !still_open.is_empty() {
                return None;
            }
            numbers = vec![None; entered.len()];
        }
        for (number, count) in numbers.iter_mut().zip(entered) {
            if let Some(count) = count {
                *number = Some(Number::typed(*count, at));
            }
        }
        self.numbers.insert(id.to_string(), numbers);
        // A stack whose stars were not read may be at any level that is still open.
        let at_open_levels = |stack: Value| -> Vec<Value> {
            if stack["material"] != id {
                return vec![stack];
            }
            let levels = still_open.iter().filter(|star| stack["stars"] == 0 || stack["stars"] == **star);
            let at = |star: &u64| {
                let mut stack = stack.clone();
                stack["stars"] = json!(star);
                stack
            };
            levels.map(at).collect()
        };
        self.stacks = std::mem::take(&mut self.stacks).into_iter().flat_map(at_open_levels).collect();
        Some(())
    }

    /// The numbers of an ingredient without any: none of it, when the last look says so.
    fn unlisted(&self, id: &str, levels: usize) -> Vec<Option<Number>> {
        let look = self.last_look_for(id).filter(|look| look.whole);
        vec![look.map(|look| Number { at: look.at.clone(), ..Number::read(Some(0), "") }); levels]
    }

    fn remove(&mut self, id: &str) {
        self.numbers.remove(id);
        self.stacks.retain(|stack| stack["material"] != id);
    }

    fn put(&mut self, id: String, numbers: Vec<Option<Number>>) {
        if numbers.iter().any(Option::is_some) {
            self.numbers.insert(id, numbers);
        }
    }

    /// Which star levels these units would come from: the lowest that has some goes first, and never more
    /// than there is on record, which may be older than the game. Old numbers are only used without any that
    /// stands.
    pub(super) fn lowest(&self, id: &str, mut units: u64) -> Vec<u64> {
        let numbers = self.numbers.get(id).map_or(&[][..], Vec::as_slice);
        let all_old = numbers.iter().flatten().all(|number| number.old);
        let taken = numbers.iter().map(|number| {
            let count = number.as_ref().filter(|number| number.old == all_old).and_then(|number| number.count);
            let taken = count.unwrap_or(0).min(units);
            units -= taken;
            taken
        });
        taken.collect()
    }

    /// Take units out, a number for each star level, or put them `back`. This is no new reading: a number
    /// keeps its time, and an old one stays old and says nothing any more once it is used up. An
    /// ingredient that is no longer listed was used up according to a later scan, and stays so.
    pub(super) fn move_units(&mut self, id: &str, units: &[u64], back: bool) {
        let Some(numbers) = self.numbers.remove(id) else {
            return;
        };
        let units = units.iter().copied().chain(std::iter::repeat(0));
        let moved = numbers.into_iter().zip(units).map(|(number, units)| {
            let number = number.map(|number| number.moved(units, back));
            number.filter(|number| !number.old || number.count != Some(0))
        });
        self.put(id.to_string(), moved.collect());
    }
}

/// What becomes of the number of one star level after a look that read `count` there; `None`: it did not
/// show the ingredient. When it did, a level it read nothing for has none, unless it could not tell
/// and there were some: one cell that nobody recognized is no reason to doubt every level of all
/// that was seen.
fn after_look(before: Option<Number>, count: Option<u64>, whole: bool, at: &str) -> Option<Number> {
    if count.is_some_and(|count| count > 0) {
        return Some(Number::read(count, at));
    }
    let left_open = before.filter(|number| !whole && number.count != Some(0));
    left_open.map(Number::into_old).or_else(|| count.map(|_| Number::read(Some(0), at)))
}

/// What follows from it.
impl Ingredients {
    fn last_look_at(&self, category: &String) -> Option<&Look> {
        self.looks.iter().rev().find(|look| PLACES.get(&look.place).is_some_and(|shown| shown.contains(category)))
    }

    fn last_look_for(&self, id: &str) -> Option<&Look> {
        self.looks.iter().rev().find(|look| look.shows(id))
    }

    /// When something that is there was seen, unless it has a time of its own.
    fn usual_time(&self, id: &str) -> Option<&str> {
        self.last_look_for(id).map_or(&self.updated_at, |look| &look.at).as_deref()
    }

    /// The last look left nothing open, whatever the ingredient: what is not listed is not there.
    fn complete(&self) -> bool {
        PLACES[STOVE].iter().all(|category| self.last_look_at(category).is_some_and(|look| look.whole))
    }

    fn item(&self, id: &str) -> Item {
        let known = MATERIALS.get(id);
        let numbers = self.numbers.get(id);
        let size = numbers.map_or_else(|| known.map_or(1, Material::levels), Vec::len);
        let look = self.last_look_for(id);
        let own: Vec<&Value> = self.stacks.iter().filter(|stack| stack["material"] == id).collect();
        // The stove's list was looked at last and has a stack of its colour that nobody recognized, or a gap.
        let nameless = |stack: &&Value| {
            stack["material"].is_null() && (stack["rank"].is_null() || known.is_some_and(|material| stack["rank"] == material.rank))
        };
        let nameless: Vec<&Value> = match look {
            Some(look) if look.place == STOVE => self.stacks.iter().filter(nameless).collect(),
            _ => Vec::new(),
        };
        let starless = size > 1 && own.iter().any(|stack| stack["stars"] == 0);
        let level = |level: usize| {
            let number = numbers.and_then(|numbers| numbers[level].as_ref());
            let known = Level::new(number, look.is_some_and(|look| look.whole));
            let unread = own.iter().any(|stack| size == 1 || stack["stars"] == level + 1);
            let own_time = own.iter().filter_map(|stack| stack["at"].as_str()).max();
            let seen_at = own_time.or_else(|| self.usual_time(id)).filter(|_| unread || starless).map(str::to_string);
            let maybe = nameless.iter().any(|stack| stack["stars"] == 0 || size > 1 && stack["stars"] == level + 1);
            Level { sure: known.sure && !unread, unread, maybe, at: known.at.or(seen_at), ..known }
        };
        Item { levels: (0..size).map(level).collect(), starless }
    }

    /// Everything there is a number of, or that was seen.
    fn listed(&self) -> BTreeMap<String, Item> {
        let seen = self.stacks.iter().filter_map(|stack| stack["material"].as_str());
        let ids: BTreeSet<&str> = self.numbers.keys().map(String::as_str).chain(seen).collect();
        ids.into_iter().map(|id| (id.to_string(), self.item(id))).collect()
    }

    fn unrecognized(&self) -> Vec<Value> {
        self.stacks.iter().filter(|stack| stack["material"].is_null()).cloned().collect()
    }

    pub(super) fn view(&self) -> View {
        let items = self.listed();
        let mut unknown = BTreeMap::new();
        for (id, material) in MATERIALS.iter().filter(|(id, _)| !items.contains_key(*id)) {
            if !material.is_ingredient() {
                unknown.insert(id.clone(), vec![0]);
                continue;
            }
            let levels = self.item(id).levels;
            let first = usize::from(levels.len() > 1);
            let open = (first..).zip(&levels).filter(|(_, level)| !level.sure || level.maybe);
            let open: Vec<usize> = open.map(|(star, _)| star).collect();
            if !open.is_empty() {
                unknown.insert(id.clone(), open);
            }
        }
        View {
            items,
            unknown,
            unrecognized: self.unrecognized(),
            unread_stacks: self.stacks.len(),
            complete: self.complete(),
            source: if self.by_hand { "manual" } else { "scan" },
            updated_at: self.updated_at.clone(),
        }
    }

    /// What there is since the last look anywhere, or since the last change when only a tab that shows a part of them
    /// was ever scanned. `None` before anything was recorded.
    pub(super) fn last_look(&self) -> Option<Summary> {
        let listed = self.listed();
        if listed.is_empty() && self.looks.is_empty() {
            return None;
        }
        let at = self.looks.last().map_or(&self.updated_at, |look| &look.at).clone();
        let mut summary = Summary { at, unknown: self.unrecognized().len() as u64, whole: true, found: 0, unread: 0, old: 0 };
        for Item { levels, starless } in listed.into_values() {
            if starless || levels.iter().any(|level| level.count > 0 || level.unread) {
                summary.found += 1;
                summary.unread += usize::from(starless || levels.iter().any(|level| !level.sure));
            } else if levels.iter().any(|level| level.old.is_some()) {
                summary.old += 1;
            }
        }
        Some(summary)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases() -> Vec<Value> {
        let cases = include_str!("../../../../../../tests/fixtures/cooking/inventory_events.json");
        serde_json::from_str(cases).unwrap()
    }

    /// As the cases write it.
    fn says(level: &Level) -> String {
        match level {
            Level { sure: true, maybe: false, count, .. } => count.to_string(),
            Level { count: 1.., .. } => format!("{}+", level.count),
            Level { unread: true, .. } => "some".into(),
            Level { old: Some(old), .. } => format!("was {}", json!(old)),
            _ => "?".into(),
        }
    }

    fn readings(step: &Value) -> BTreeMap<String, Reading> {
        let mut found: BTreeMap<String, Reading> = BTreeMap::new();
        for (id, counts) in step["found"].as_object().into_iter().flatten() {
            found.entry(id.clone()).or_default().counts = serde_json::from_value(counts.clone()).unwrap();
        }
        for stack in step["unread"].as_array().into_iter().flatten().filter(|stack| stack["material"].is_string()) {
            found.entry(stack["material"].as_str().unwrap().into()).or_default().stacks.push(stack.clone());
        }
        found
    }

    /// The agent reads the same cases (`tests/test_cooking_inventory_events.py`).
    #[test]
    fn a_stack_without_a_number_keeps_the_time_it_was_seen_where_no_look_has_it() {
        let unread = || {
            let stacks = vec![json!({ "rank": 0, "stars": 0, "count": null, "material": "120110" })];
            BTreeMap::from([("120110".to_string(), Reading { counts: vec![0], stacks })])
        };
        let (before, now) = ("2026-12-01T08:00:00Z", "2026-12-02T08:00:00Z");
        let mut have = Ingredients::default();
        have.scan(&[("planting", true)], unread(), before, before);
        assert_eq!(have.item("120110").levels[0].at.as_deref(), Some(before));
        // On 消耗品, which shows only some of its kind: the last look at the others was a day earlier.
        have.scan(&[], unread(), now, now);
        assert_eq!(have.item("120110").levels[0].at.as_deref(), Some(now));
    }

    #[test]
    fn what_follows_from_what_happened() {
        for story in cases() {
            let mut stored = story.get("start").cloned();
            for step in story["steps"].as_array().unwrap() {
                let says_so = format!("{} at {}", story["says"], step["at"]);
                let at = step["at"].as_str().unwrap();
                let mut now = stored.as_ref().map_or_else(Ingredients::default, |stored| Ingredients::parse(stored).unwrap());
                let mut played = true;
                let since = step["since"].as_str().unwrap_or(at);
                if step["look"] == STOVE {
                    let (items, unread) = (step["found"].as_object().unwrap().clone(), step["unread"].as_array().cloned().unwrap_or_default());
                    now.scan_stove(step["whole"] == true, items, unread, since, at).unwrap();
                } else if let Some(place) = step["look"].as_str() {
                    now.scan(&[(place, step["whole"] == true)], readings(step), since, at);
                } else if step.get("typed").is_some() {
                    now.type_in(&step["typed"], at).unwrap();
                } else if step.get("taken").is_some() {
                    let before = now.clone();
                    for (id, units) in step["used"].as_object().unwrap() {
                        let taken = now.lowest(id, units["0"].as_u64().unwrap());
                        assert_eq!(json!(taken), step["taken"].get(id).cloned().unwrap_or(json!([])), "{says_so}");
                        now.move_units(id, &taken, false);
                    }
                    let mut undone = now.clone();
                    for (id, taken) in step["taken"].as_object().unwrap() {
                        let taken: Vec<u64> = serde_json::from_value(taken.clone()).unwrap();
                        undone.move_units(id, &taken, true);
                    }
                    assert_eq!(undone, before, "{says_so}");
                } else {
                    played = false; // the agent's own: a list of one ingredient, a use from a known level
                }
                if played {
                    assert_eq!(now.section(), step["stored"], "{says_so}");
                }
                stored = Some(step["stored"].clone());
                let now = Ingredients::parse(&step["stored"]).unwrap();
                assert_eq!(now.section(), step["stored"], "{says_so}");
                assert_eq!(now.complete(), step["complete"] == true, "{says_so}");
                for (id, known) in step["knows"].as_object().unwrap() {
                    let Item { levels, starless } = now.item(id);
                    let levels = levels.into_iter().map(|level| Level { sure: level.sure && !starless, unread: level.unread || starless, ..level });
                    let told: Vec<String> = levels.map(|level| says(&level)).collect();
                    assert_eq!(json!(told), *known, "{says_so}: {id}");
                }
                for (id, times) in step["times"].as_object().into_iter().flatten() {
                    let time = |level: &Level| level.at.as_ref().map(|at| at.clone() + if level.typed { " typed" } else { "" });
                    let told: Vec<Option<String>> = now.item(id).levels.iter().map(time).collect();
                    assert_eq!(json!(told), *times, "{says_so}: {id}");
                }
            }
        }
    }
}
