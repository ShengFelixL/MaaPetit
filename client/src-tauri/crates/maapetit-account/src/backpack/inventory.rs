//! What one account has: how many there are of each thing and how sure that is, whatever kind of thing it is. All of it is
//! looked for, typed in, scanned and taken out by its id.
//!
//! An ingredient has a number for each star level in one list, which the list at the stove and the tabs of the backpack fill
//! alike (`ingredients`). Everything else is recorded with the tab that showed it (`tab`). Which of the two a thing is, is asked
//! in `apart` alone: whoever wants to know of a thing how many there are does not have to know.
//!
//! In which file it stands is for `backpack` to say.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Map, Value};

use super::ingredients::{Ingredients, Item, Reading};
use super::number::{which_tab_counts, Level, Number, Shown, Summary, MAX_COUNT};
use super::tab::{number_of, things, Tab, Tabs};
use crate::materials::{tabs, valid_material_id, Material, MATERIALS};
use crate::reading::Unsaved;

/// The part that has the ingredients. The others have the names of the `tabs`.
pub(super) const INGREDIENTS: &str = "ingredients";
const BAD_CHANGE: &str = "背包修改格式无效。";
const BAD_TAB: &str = "背包里这一栏的记录读不出来，没有改。再扫描一次这一栏就能恢复。";

pub(super) struct Inventory {
    tabs: Tabs,
    /// The tabs whose record makes no sense: nobody knows what is on them until they are scanned again.
    broken: Vec<&'static str>,
    /// `None` before any was recorded, and why, when their record makes no sense.
    ingredients: Result<Option<Ingredients>, String>,
    /// The parts that are other than they were read.
    changed: BTreeSet<&'static str>,
}

/// What a scan saw on one tab.
pub(super) struct Seen {
    /// What was recognized, by id.
    pub things: BTreeMap<String, Reading>,
    /// How many cells may be something that was counted before.
    pub doubt: u64,
    /// The list was seen from its top to its end.
    pub to_its_end: bool,
}

type Things<T> = Vec<(String, T)>;

/// The ingredients among these things, and everything else.
fn apart<T>(things: impl IntoIterator<Item = (String, T)>) -> (Things<T>, Things<T>) {
    things.into_iter().partition(|(id, _)| MATERIALS.get(id).is_some_and(Material::is_ingredient))
}

impl Inventory {
    /// What is recorded under the names of the tabs, and the ingredients. One part that makes no sense costs nobody the others.
    pub(super) fn read(recorded: &Map<String, Value>, ingredients: Result<Option<Ingredients>, String>) -> Self {
        let (mut read, mut broken) = (Tabs::new(), Vec::new());
        for name in tabs() {
            match recorded.get(name).filter(|part| !part.is_null()).map(Tab::parse) {
                Some(Some(tab)) => drop(read.insert(name, tab)),
                Some(None) => broken.push(name),
                None => {}
            }
        }
        Self { tabs: read, broken, ingredients, changed: BTreeSet::new() }
    }

    pub(super) fn ingredients(&self) -> Result<Option<&Ingredients>, String> {
        self.ingredients.as_ref().map(Option::as_ref).map_err(String::clone)
    }

    pub(super) fn ingredients_mut(&mut self) -> Result<&mut Option<Ingredients>, String> {
        let ingredients = self.ingredients.as_mut().map_err(|reason| reason.clone())?;
        self.changed.insert(INGREDIENTS);
        Ok(ingredients)
    }

    /// Have these parts recorded again as they were read.
    pub(super) fn as_before(&mut self, parts: impl IntoIterator<Item = &'static str>) {
        self.changed.extend(parts);
    }

    /// The parts that changed, as they are recorded. The others are to stay as they stand in the file.
    pub(super) fn changed(&self) -> BTreeMap<&'static str, Value> {
        let ingredients = || self.ingredients.as_ref().ok()?.as_ref().map(Ingredients::section);
        let part = |name: &str| if name == INGREDIENTS { ingredients() } else { self.tabs.get(name).map(Tab::section) };
        self.changed.iter().map(|name| (*name, part(name).unwrap_or(Value::Null))).collect()
    }

    /// What a client is told: the ingredients (`Ingredients::view`) with everything else, and under `"looks"` the last scan
    /// of each tab, and of the ingredients wherever they were seen. A tab that is missing there was never scanned, or is one of
    /// those that could not be read, `"unreadable"`.
    pub(super) fn view(&self) -> Value {
        let nothing = Ingredients::default();
        let ingredients = self.ingredients.as_ref().ok().and_then(Option::as_ref).unwrap_or(&nothing);
        let mut view = ingredients.view();
        for id in things(&self.tabs) {
            view.unknown.remove(id);
            if let Some((_, number)) = number_of(&self.tabs, id) {
                view.items.entry(id.clone()).or_insert_with(|| Item { levels: vec![Level::new(Some(number), false)], starless: false });
            }
        }
        let seen_whole = |material: &Material| material.tab().and_then(|name| self.tabs.get(name)).is_some_and(Tab::whole);
        view.unknown.retain(|id, _| MATERIALS.get(id).is_none_or(|material| material.is_ingredient() || !seen_whole(material)));
        let tabs = self.tabs.iter().map(|(name, tab)| (*name, tab.last_look()));
        let looks = tabs.chain([(INGREDIENTS, ingredients.last_look())]);
        let looks: BTreeMap<&str, Summary> = looks.filter_map(|(name, look)| Some((name, look?))).collect();
        let unreadable = self.broken.iter().copied().chain(self.ingredients.is_err().then_some(INGREDIENTS));
        let mut view = json!(view);
        view["looks"] = json!(looks);
        view["unreadable"] = unreadable.collect();
        view
    }

    /// Put in what the player typed, `{"<id>": [count per star level] | null}`. A null in the place of a count is a level that was
    /// not touched. Null instead of all forgets what is recorded of the thing: to say that there is none, the counts are 0.
    pub(super) fn type_in(&mut self, changes: &Map<String, Value>, at: &str) -> Result<(), String> {
        let (ingredients, others) = apart(changes.clone());
        for (id, change) in others {
            if !valid_material_id(&id) {
                return Err(BAD_CHANGE.into());
            }
            if change.is_null() {
                self.forget(&id);
                continue;
            }
            let count = change.as_array().filter(|counts| counts.len() == 1).and_then(|counts| counts[0].as_u64());
            let count = count.filter(|n| *n <= MAX_COUNT).ok_or(BAD_CHANGE)?;
            if self.broken.contains(&self.place_of(&id)) {
                return Err(BAD_TAB.into()); // a number there would take the place of all that nobody could read
            }
            self.type_on_tab(&id, count, at);
        }
        if !ingredients.is_empty() {
            self.ingredients_mut()?.get_or_insert_default().type_in(&Value::Object(ingredients.into_iter().collect()), at)?;
        }
        Ok(())
    }

    /// Where a number that is typed in goes: to the tab that shows all things of its kind, else to the one that has it.
    fn place_of(&self, id: &str) -> &'static str {
        let home = MATERIALS.get(id).and_then(Material::tab);
        home.or_else(|| Some(number_of(&self.tabs, id)?.0)).unwrap_or("planting")
    }

    /// It is the last number from then on, so it counts, whatever another tab has.
    fn type_on_tab(&mut self, id: &str, count: u64, at: &str) {
        let place = self.place_of(id);
        self.tabs.entry(place).or_insert_with(|| Tab::typed_first(at)).type_in(id, count, at);
        self.changed.insert(place);
    }

    fn forget(&mut self, id: &str) {
        let had = self.tabs.iter_mut().filter_map(|(name, tab)| tab.forget(id).then_some(*name));
        self.changed.extend(had);
    }

    /// Take in what a scan saw on these tabs, from `since` until `at`. The others stay as they are. Returns the parts that could not take
    /// in what was seen, because what is known of them already does not read.
    pub(super) fn scan(&mut self, seen: BTreeMap<&'static str, Seen>, since: &str, at: &str) -> Vec<Unsaved> {
        let typed = self.typed_during(since, at);
        // The tabs that show all of a category of ingredients, each with whether nothing stayed open there.
        let mut looks: Vec<(&str, bool)> = Vec::new();
        let mut shown: BTreeMap<String, Vec<(&str, Reading, Number)>> = BTreeMap::new();
        for (name, Seen { things, doubt, to_its_end }) in seen {
            if MATERIALS.values().any(|material| material.is_ingredient() && material.shown_at(name)) {
                looks.push((name, to_its_end && doubt == 0));
            }
            let (ingredients, others) = apart(things);
            let others = others.into_iter().map(|(id, reading)| (id, reading.total())).collect();
            let before = self.tabs.remove(name);
            self.tabs.insert(name, Tab::scanned(before, others, doubt, to_its_end, at));
            self.broken.retain(|broken| *broken != name);
            self.changed.insert(name);
            for (id, reading) in ingredients {
                let number = Number::read(reading.total(), at);
                shown.entry(id).or_default().push((name, reading, number));
            }
        }
        for (id, count) in typed {
            self.type_on_tab(&id, count, at);
        }
        let found = shown.into_iter().filter_map(|(id, shown)| {
            let home = MATERIALS.get(&id).and_then(Material::tab);
            let shown = shown.iter().map(|(name, reading, number)| Shown { tab: reading, number, home: home == Some(*name) });
            let reading = which_tab_counts(shown)?.clone();
            Some((id, reading))
        });
        let found: BTreeMap<String, Reading> = found.collect();
        if looks.is_empty() && found.is_empty() {
            return Vec::new();
        }
        match self.ingredients_mut() {
            Ok(ingredients) => ingredients.get_or_insert_default().scan(&looks, found, since, at),
            Err(_) => return vec![Unsaved::Ingredients],
        }
        Vec::new()
    }

    /// Take in what a scan of the list of all ingredients at the stove saw (`Ingredients::scan_stove`). Of the `whole` list nothing is left
    /// open that was known before, so it puts right a record of them that makes no sense.
    pub(super) fn scan_stove(&mut self, whole: bool, items: Map<String, Value>, unresolved: Vec<Value>, since: &str, at: &str) -> Result<(), String> {
        if whole && self.ingredients.is_err() {
            self.ingredients = Ok(None);
        }
        self.ingredients_mut()?.get_or_insert_default().scan_stove(whole, items, unresolved, since, at)
    }

    /// What was typed in while a scan was under way. That is newer than anything it read, on whatever tab.
    fn typed_during(&self, since: &str, until: &str) -> BTreeMap<String, u64> {
        let last = things(&self.tabs).filter_map(|id| Some((id.clone(), number_of(&self.tabs, id)?.1)));
        last.filter(|(_, number)| number.typed_during(since, until)).filter_map(|(id, number)| Some((id, number.count?))).collect()
    }

    /// Take things out, `{"<id>": n}`. Only what was counted can be: never more than there is, and nothing of a thing whose number
    /// was not read. Returns what was taken by the part it was in, `{"<tab>": {"<id>": n}}`, with a number per star level under
    /// `"ingredients"`, the lowest first.
    pub(super) fn take(&mut self, wanted: &Map<String, Value>, at: &str) -> Map<String, Value> {
        let mut taken = Map::new();
        let mut note = |place: &str, id: &str, units: Value| taken.entry(place).or_insert_with(|| json!({}))[id] = units;
        let wanted = wanted.iter().filter_map(|(id, units)| Some((id.clone(), units.as_u64()?)));
        let (ingredients, others) = apart(wanted);
        for (id, wanted) in others {
            let Some((name, number)) = number_of(&self.tabs, &id).filter(|(_, number)| !number.old) else { continue };
            let units = number.count.unwrap_or(0).min(wanted);
            if units > 0 {
                self.tabs.get_mut(name).unwrap().move_units(&id, units, false, at);
                self.changed.insert(name);
                note(name, &id, json!(units));
            }
        }
        if let Ok(Some(listed)) = &mut self.ingredients {
            for (id, wanted) in ingredients {
                let units = listed.lowest(&id, wanted);
                if units.iter().any(|units| *units > 0) {
                    listed.move_units(&id, &units, false);
                    self.changed.insert(INGREDIENTS);
                    note(INGREDIENTS, &id, json!(units));
                }
            }
        }
        taken
    }

    /// Put back what `take` took.
    pub(super) fn put_back(&mut self, taken: &Map<String, Value>, at: &str) -> Result<(), String> {
        let from = |name: &str| taken.get(name).and_then(Value::as_object).into_iter().flatten();
        for name in tabs() {
            for (id, units) in from(name) {
                // Where another tab was scanned since, it was counted without them, and nothing goes back.
                if number_of(&self.tabs, id).is_some_and(|(counts, _)| counts == name) {
                    self.tabs.get_mut(name).unwrap().move_units(id, units.as_u64().unwrap_or(0), true, at);
                    self.changed.insert(name);
                }
            }
        }
        if taken.contains_key(INGREDIENTS) && self.ingredients()?.is_some() {
            let ingredients = self.ingredients_mut()?.get_or_insert_default();
            for (id, units) in from(INGREDIENTS) {
                let units: Vec<u64> = units.as_array().into_iter().flatten().map(|n| n.as_u64().unwrap_or(0)).collect();
                ingredients.move_units(id, &units, true);
            }
        }
        Ok(())
    }
}
