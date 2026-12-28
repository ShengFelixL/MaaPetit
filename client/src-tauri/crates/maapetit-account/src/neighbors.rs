//! What one account knows about its neighbors: which of their gift preferences it has found out, who
//! moved in, and who was given something on which day.
//!
//! Stored in `config/neighbors` (`account_files`). The desktop and web clients edit it, by hand and
//! with what a scan of the game read. Noting a gift takes it out of the same account's backpack, and
//! undoing that puts it back.
//!
//! A thing is known by its id in the game (`"30109"`), as in the other records: the game may give it
//! another name, and two things can have the same. A tag has no id and is known by its name, `"#绿色"`.
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::account_files::{now, AccountFiles};
use super::backpack_counts::{find_items, move_items, valid_found_items};
use super::cuisine::{lock_store, valid_material_id};

const SCHEMA_VERSION: u64 = 1;
const FILES: AccountFiles = AccountFiles {
    folder: "neighbors",
    label: "友邻记录",
};
const KINDS: [&str; 3] = ["love", "like", "dislike"];
const PARTS: [&str; 3] = ["found", "settled", "sent"];
const MAX_NEIGHBORS: usize = 128;
const MAX_GIFTS: usize = 64;
const MAX_LEN: usize = 40;

fn valid_id(id: &str) -> bool {
    (1..=MAX_LEN).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// What a neighbor likes or dislikes: the id of a thing, or a tag as the game writes it.
fn valid_gift(key: &str) -> bool {
    match key.strip_prefix('#') {
        Some(tag) => (1..=MAX_LEN).contains(&tag.chars().count()) && !tag.chars().any(char::is_control),
        None => valid_material_id(key),
    }
}

/// `{"love"|"like"|"dislike": {thing or tag: value}}`, every value accepted by `valid`.
fn valid_found(value: &Value, valid: fn(&Value) -> bool) -> bool {
    value.as_object().is_some_and(|kinds| {
        kinds.iter().all(|(kind, gifts)| {
            KINDS.contains(&kind.as_str())
                && gifts.as_object().is_some_and(|gifts| {
                    gifts.len() <= MAX_GIFTS
                        && gifts.iter().all(|(gift, value)| valid_gift(gift) && valid(value))
                })
        })
    })
}

/// The last gift: `"day"`, that of the game (`"2026-12-23"`), and `"gift"`, the id of the thing, or null when
/// that is not known. What noting it changed is kept with it, to be undone later and on any device:
/// `"learned"`, the preference it showed (`{"kind", "key"}`), and `"taken"`, what went out of the
/// backpack (`find_items`). `"bought": true` says that it was one of the day's purchases.
///
/// To note one, `"uses"` says instead what it takes, `{"<item id>": n}`. `valid_items` accepts the one
/// or the other.
fn valid_sent(value: &Value, valid_items: fn(&str, &Value) -> bool) -> bool {
    let day = value["day"].as_str().unwrap_or_default();
    let digits = |part: &str| part.bytes().all(|b| b.is_ascii_digit());
    let dated = day.len() == 10 && {
        let parts: Vec<_> = day.split('-').collect();
        parts.len() == 3 && parts[0].len() == 4 && parts[1].len() == 2 && parts.into_iter().all(digits)
    };
    dated
        && value.get("gift").is_some()
        && value.as_object().is_some_and(|sent| {
            sent.iter().all(|(field, value)| match field.as_str() {
                "day" => true,
                "gift" => value.is_null() || value.as_str().is_some_and(valid_material_id),
                "learned" => {
                    KINDS.iter().any(|kind| value["kind"] == *kind)
                        && value["key"].as_str().is_some_and(valid_gift)
                        && value.as_object().is_some_and(|learned| learned.len() == 2)
                }
                "bought" => value == &json!(true),
                field => valid_items(field, value),
            })
        })
}

fn valid_uses(value: &Value) -> bool {
    value.as_object().is_some_and(|items| {
        items.len() <= MAX_GIFTS
            && items
                .iter()
                .all(|(id, count)| valid_material_id(id) && count.as_u64().is_some_and(|n| n > 0))
    })
}

/// The parts of a record: what is kept of every neighbor, by their id.
#[derive(Clone, Default)]
struct Neighbors {
    /// kind -> thing or tag -> whether it was found out
    found: Map<String, Value>,
    /// whether they moved in
    settled: Map<String, Value>,
    /// the last gift
    sent: Map<String, Value>,
}

/// What went into the backpack (`true`) or out of it.
type Moved = Vec<(Map<String, Value>, bool)>;

impl Neighbors {
    /// Set or forget single preferences, `{kind: {thing or tag: true | false | null}}`.
    fn set_found(&mut self, id: &str, kinds: &Value) -> Result<(), String> {
        let mut neighbor = self.found.remove(id).unwrap_or_else(|| json!({}));
        for (kind, gifts) in kinds.as_object().into_iter().flatten() {
            for (gift, value) in gifts.as_object().into_iter().flatten() {
                neighbor[kind.as_str()][gift.as_str()] = value.clone();
            }
            if let Some(gifts) = neighbor[kind.as_str()].as_object_mut() {
                gifts.retain(|_, value| !value.is_null());
            }
        }
        if let Some(kinds) = neighbor.as_object_mut() {
            // With nothing in it, it is as if never recorded: the client counts what was found out as soon
            // as there is an entry.
            kinds.retain(|_, gifts| gifts.as_object().is_some_and(|gifts| !gifts.is_empty()));
            if kinds.is_empty() {
                return Ok(());
            }
        }
        if !valid_found(&neighbor, Value::is_boolean) {
            return Err(format!("一位友邻最多记 {MAX_GIFTS} 条喜好。"));
        }
        self.found.insert(id.to_string(), neighbor);
        Ok(())
    }

    /// Say whether the preference a gift showed is found out.
    fn set_learned(&mut self, id: &str, sent: &Value, found: bool) -> Result<(), String> {
        let learned = &sent["learned"];
        match learned["kind"].as_str().zip(learned["key"].as_str()) {
            Some((kind, gift)) => self.set_found(id, &json!({ kind: { gift: found } })),
            None => Ok(()),
        }
    }

    /// Note a gift, or undo the last one with null. The caller holds the backpack's lock.
    fn set_sent(
        &mut self,
        root: &Path,
        key: &str,
        id: &str,
        value: &Value,
        moved: &mut Moved,
    ) -> Result<(), String> {
        // Noted twice on one day, as by a second click or on another device, the later one stands alone.
        let undone = |last: &Value| value.is_null() || last["day"] == value["day"];
        if let Some(last) = self.sent.remove(id).filter(undone) {
            self.set_learned(id, &last, false)?;
            if let Some(items) = last["taken"].as_object() {
                move_items(root, key, items, true)?;
                moved.push((items.clone(), true));
            }
        }
        let Some(mut sent) = value.as_object().cloned() else {
            return Ok(());
        };
        self.set_learned(id, value, true)?;
        if let Some(Value::Object(uses)) = sent.remove("uses") {
            let items = find_items(root, key, &uses)?;
            if !items.is_empty() {
                move_items(root, key, &items, false)?;
                sent.insert("taken".to_string(), json!(items));
                moved.push((items, false));
            }
        }
        self.sent.insert(id.to_string(), Value::Object(sent));
        Ok(())
    }

    /// Apply changes that `valid_change` accepts.
    fn apply(
        &mut self,
        root: &Path,
        key: &str,
        changes: &Map<String, Value>,
        moved: &mut Moved,
    ) -> Result<(), String> {
        let changed = |part: &str| changes.get(part).and_then(Value::as_object).into_iter().flatten();
        for (id, value) in changed("settled") {
            if value.is_null() {
                self.settled.remove(id);
            } else {
                self.settled.insert(id.clone(), value.clone());
            }
        }
        for (id, value) in changed("sent") {
            self.set_sent(root, key, id, value, moved)?;
        }
        for (id, kinds) in changed("found") {
            self.set_found(id, kinds)?;
        }
        if [&self.found, &self.settled, &self.sent].into_iter().any(|part| part.len() > MAX_NEIGHBORS) {
            return Err(format!("最多记 {MAX_NEIGHBORS} 位友邻。"));
        }
        Ok(())
    }
}

fn valid_part(part: &str, value: &Value) -> bool {
    match part {
        "found" => valid_found(value, Value::is_boolean),
        "settled" => value.is_boolean(),
        "sent" => valid_sent(value, |field, items| field == "taken" && valid_found_items(items)),
        _ => false,
    }
}

fn valid_change(part: &str, value: &Value) -> bool {
    match part {
        "found" => valid_found(value, |known| known.is_boolean() || known.is_null()),
        "settled" => value.is_boolean() || value.is_null(),
        "sent" => value.is_null() || valid_sent(value, |field, items| field == "uses" && valid_uses(items)),
        _ => false,
    }
}

/// Name -> id of the things on the lists of the handbook.
static THINGS: LazyLock<BTreeMap<String, String>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Listed {
        gifts: BTreeMap<String, Vec<Gift>>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Gift {
        name: String,
        item_id: Option<u64>,
    }
    let neighbors: Vec<Listed> = serde_json::from_str(include_str!("../../../../src/data/handbook/neighbors.json"))
        .expect("invalid list of neighbors");
    let gifts = neighbors.into_iter().flat_map(|listed| listed.gifts.into_values().flatten());
    gifts.filter_map(|gift| Some((gift.name, gift.item_id?.to_string()))).collect()
});

/// A part as development versions wrote it before the record was first released, with names for things and tags
/// alike. What was given is told on that day only, so nobody misses a name that is not on the lists.
fn from_names(part: &str, value: &Value) -> Value {
    let key = |name: &str| match THINGS.get(name) {
        Some(id) => id.clone(),
        None if valid_gift(name) => name.to_string(),
        None => format!("#{name}"),
    };
    let mut value = value.clone();
    if part == "found" {
        for gifts in value.as_object_mut().into_iter().flatten().filter_map(|(_, gifts)| gifts.as_object_mut()) {
            *gifts = std::mem::take(gifts).into_iter().map(|(name, known)| (key(&name), known)).collect();
        }
    }
    if part == "sent" {
        if let Some(name) = value["learned"]["name"].as_str().map(key) {
            value["learned"] = json!({ "kind": value["learned"]["kind"], "key": name });
        }
        if let Some(name) = value["gift"].as_str().filter(|gift| !valid_material_id(gift)) {
            value["gift"] = json!(THINGS.get(name));
        }
    }
    value
}

/// A file with a part this version does not know is refused: the next change would drop it.
fn parse(value: &Value) -> Option<Neighbors> {
    if value.get("schema_version")?.as_u64()? != SCHEMA_VERSION {
        return None;
    }
    let mut parts = value.as_object()?.keys().map(String::as_str);
    if !parts.all(|part| PARTS.contains(&part) || ["schema_version", "updated_at"].contains(&part)) {
        return None;
    }
    let part = |name: &str| {
        let Some(neighbors) = value.get(name) else {
            return (name != "found").then(Map::new);
        };
        let neighbors = neighbors.as_object()?.iter().map(|(id, value)| (id.clone(), from_names(name, value)));
        let neighbors: Map<_, _> = neighbors.collect();
        neighbors.iter().all(|(id, value)| valid_id(id) && valid_part(name, value)).then_some(neighbors)
    };
    Some(Neighbors {
        found: part("found")?,
        settled: part("settled")?,
        sent: part("sent")?,
    })
}

fn response(root: &Path, key: &str, known: Neighbors) -> Value {
    json!({
        "account_key": key, "accounts": FILES.accounts(root, key),
        "found": known.found, "settled": known.settled, "sent": known.sent,
    })
}

pub(super) fn read_in(root: &Path, account_key: Option<&str>) -> Result<Value, String> {
    let _lock = FILES.lock(root)?;
    let key = FILES.shown_key(root, account_key)?;
    let known = FILES.load(root, &key, parse)?.unwrap_or_default();
    Ok(response(root, &key, known))
}

/// Apply `{"found": {neighbor id: {kind: {thing or tag: true | false | null}}}, "settled": {neighbor id: true |
/// false | null}, "sent": {neighbor id: gift (`valid_sent`) | null}}`: everything is set or forgotten on
/// its own, so what a change does not mention stays as it was. Also returns whether that changed the
/// account's backpack.
pub(super) fn update_in(
    root: &Path,
    key: &str,
    changes: &Map<String, Value>,
) -> Result<(Value, bool), String> {
    let valid = changes.iter().all(|(part, value)| {
        value.as_object().is_some_and(|neighbors| {
            neighbors.iter().all(|(id, value)| valid_id(id) && valid_change(part, value))
        }) && PARTS.contains(&part.as_str())
    });
    if !valid {
        return Err("友邻记录的内容无效。".into());
    }
    let _lock = FILES.lock(root)?;
    let _backpack = changes.get("sent").map(|_| lock_store(root)).transpose()?;
    let key = FILES.changed_key(root, key)?;
    let mut known = FILES.load(root, &key, parse)?.unwrap_or_default();
    let mut moved = Moved::new();
    let saved = known.apply(root, &key, changes, &mut moved).and_then(|()| {
        let file = json!({
            "schema_version": SCHEMA_VERSION, "found": known.found, "settled": known.settled,
            "sent": known.sent, "updated_at": now(),
        });
        FILES.save(root, &key, &file)
    });
    if let Err(error) = saved {
        // Nothing was noted, so nothing may be missing from the backpack either.
        for (items, back) in moved.iter().rev() {
            let _ = move_items(root, &key, items, !back);
        }
        return Err(error);
    }
    Ok((response(root, &key, known), !moved.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backpack::{read_backpack, write_section, INGREDIENTS};
    use crate::make_temp_root;

    const ACCOUNT: &str = "CN:100000001";
    const OTHER: &str = "CN:100000002";

    fn change(root: &Path, key: &str, changes: Value) -> Result<Value, String> {
        update_in(root, key, changes.as_object().unwrap()).map(|(view, _)| view)
    }

    fn update(root: &Path, key: &str, changes: Value) -> Result<Value, String> {
        change(root, key, json!({ "found": changes }))
    }

    fn read(root: &Path) -> Value {
        read_in(root, None).unwrap()
    }

    #[test]
    fn a_change_leaves_alone_what_it_does_not_mention() {
        let root = make_temp_root("neighbors");
        let nobody = json!([{ "key": "default", "uid": null, "is_active": false }]);
        assert_eq!(read(&root), json!({ "account_key": "default", "accounts": nobody, "found": {}, "settled": {}, "sent": {} }));
        let scan = json!({ "heyu": { "love": { "2289": true, "2010075": false }, "dislike": { "#荤菜": true } } });
        update(&root, "default", scan).unwrap();
        update(&root, "default", json!({ "heyu": { "love": { "2010075": true, "2289": null } } })).unwrap();
        let found = json!({ "heyu": { "love": { "2010075": true }, "dislike": { "#荤菜": true } } });
        assert_eq!(read(&root)["found"], found);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_file_with_names_from_before_the_first_release_is_read_and_written_with_ids() {
        let root = make_temp_root("neighbors-names");
        let path = FILES.path(&root, ACCOUNT);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        // 辣椒 is a tag here, and a thing as well. The chair was only good for its colour, and is on no list.
        let file = json!({
            "schema_version": 1, "updated_at": STAMP, "settled": { "yunguo": true },
            "found": {
                "yunguo": { "love": { "竹子": true, "苹果": false }, "like": { "绿色": true } },
                "manna": { "dislike": { "辣椒": true, "浅黄循环回收箱": false } },
            },
            "sent": {
                "yunguo": { "day": "2026-12-23", "gift": "竹子", "bought": true, "learned": { "kind": "love", "name": "竹子" }, "taken": { "planting": { "30109": 1 } } },
                "tika": { "day": "2026-12-23", "gift": "布艺小方凳", "learned": { "kind": "like", "name": "绿色" } },
                "heyu": { "day": "2026-12-23", "gift": null },
            },
        });
        std::fs::write(&path, file.to_string()).unwrap();
        let mut found = json!({
            "yunguo": { "love": { "30109": true, "30161": false }, "like": { "#绿色": true } },
            "manna": { "dislike": { "#辣椒": true, "1637": false } },
        });
        let sent = json!({
            "yunguo": { "day": "2026-12-23", "gift": "30109", "bought": true, "learned": { "kind": "love", "key": "30109" }, "taken": { "planting": { "30109": 1 } } },
            "tika": { "day": "2026-12-23", "gift": null, "learned": { "kind": "like", "key": "#绿色" } },
            "heyu": { "day": "2026-12-23", "gift": null },
        });
        let seen = read(&root);
        assert_eq!((&seen["found"], &seen["sent"], &seen["settled"]), (&found, &sent, &json!({ "yunguo": true })));
        // Undone, what a gift showed is hidden again.
        change(&root, ACCOUNT, json!({ "sent": { "heyu": null, "tika": null } })).unwrap();
        found["tika"] = json!({ "like": { "#绿色": false } });
        let stored: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!((&stored["found"], &stored["sent"]), (&found, &json!({ "yunguo": sent["yunguo"] })));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_neighbor_nothing_is_recorded_of_is_not_in_the_record() {
        let root = make_temp_root("neighbors-nothing");
        // A scan reports every kind, also one it could tell nothing in.
        let scan = json!({
            "heyu": { "love": { "2289": true }, "like": {}, "dislike": {} },
            "tika": { "love": {}, "like": {}, "dislike": {} },
            "harpeno": {},
        });
        let seen = update(&root, ACCOUNT, scan).unwrap();
        assert_eq!(seen["found"], json!({ "heyu": { "love": { "2289": true } } }));
        // The same after the last mark was taken back.
        update(&root, ACCOUNT, json!({ "heyu": { "love": { "2289": null } } })).unwrap();
        assert_eq!(read(&root)["found"], json!({}));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn who_moved_in_and_who_was_given_something_are_kept_apart() {
        let root = make_temp_root("neighbors-sent");
        let change = |changes: Value| change(&root, ACCOUNT, changes);
        let sent = json!({ "day": "2026-12-23", "gift": "30109", "bought": true });
        let found = json!({ "heyu": { "love": { "2289": true } } });
        change(json!({ "found": found, "settled": { "heyu": true, "harpeno": false } })).unwrap();
        change(json!({ "sent": { "heyu": sent, "tika": { "day": "2026-12-23", "gift": null } } })).unwrap();
        let seen = change(json!({ "sent": { "tika": null }, "settled": { "harpeno": null } })).unwrap();
        assert_eq!(seen["settled"], json!({ "heyu": true }));
        assert_eq!(seen["sent"], json!({ "heyu": sent }));
        assert_eq!(seen["found"], found);
        for bad in [
            json!({ "sent": { "heyu": { "day": "today", "gift": null } } }),
            json!({ "sent": { "heyu": { "day": "2026-12-23" } } }),
            json!({ "sent": { "heyu": { "day": "2026-12-23", "gift": "竹子" } } }),
            json!({ "sent": { "heyu": { "day": "2026-12-23", "gift": null, "note": 1 } } }),
            json!({ "sent": { "heyu": { "day": "2026-12-23", "gift": null, "bought": false } } }),
            json!({ "sent": { "heyu": { "day": "2026-12-23", "gift": "30109", "uses": { "../x": 1 } } } }),
            json!({ "sent": { "heyu": { "day": "2026-12-23", "gift": "30109", "uses": { "30109": 0 } } } }),
            json!({ "sent": { "heyu": { "day": "2026-12-23", "gift": "30109", "taken": { "planting": { "30109": 1 } } } } }),
            json!({ "sent": { "heyu": { "day": "2026-12-23", "gift": "30109", "learned": { "kind": "hate", "key": "30109" } } } }),
            json!({ "settled": { "heyu": "yes" } }),
        ] {
            assert!(change(bad.clone()).is_err(), "{bad}");
        }
        assert_eq!(change(json!({})).unwrap(), seen);
        let _ = std::fs::remove_dir_all(&root);
    }

    const STAMP: &str = "2026-01-01T00:00:00Z";

    /// What the account has in one section of its backpack, as a scan leaves it.
    fn pack(root: &Path, key: &str, name: &str, items: Value) {
        let section = json!({ "items": items, "unknown": 0, "source": "scan", "updated_at": STAMP });
        write_section(root, key, name, &section, STAMP).unwrap();
    }

    fn packed(root: &Path, key: &str, name: &str) -> Value {
        read_backpack(root, key).unwrap().sections[name].clone()
    }

    fn gift(day: &str, more: Value) -> Value {
        let mut gift = json!({ "day": day, "gift": "30109" });
        gift.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        json!({ "sent": { "yunguo": gift } })
    }

    #[test]
    fn a_gift_goes_out_of_the_backpack_and_comes_back_when_it_is_undone() {
        let root = make_temp_root("neighbors-gift");
        let other = OTHER;
        for key in [ACCOUNT, other] {
            pack(&root, key, "planting", json!({ "30109": 2, "30104": 5 }));
            update(&root, key, json!({ "yunguo": { "love": { "30109": false }, "like": { "#绿色": true } } })).unwrap();
        }
        let given = json!({ "learned": { "kind": "love", "key": "30109" }, "uses": { "30109": 1 } });
        let seen = change(&root, ACCOUNT, gift("2026-12-23", given.clone())).unwrap();
        assert_eq!(seen["found"]["yunguo"], json!({ "love": { "30109": true }, "like": { "#绿色": true } }));
        assert_eq!(seen["sent"]["yunguo"]["taken"], json!({ "planting": { "30109": 1 } }));
        assert_eq!(packed(&root, ACCOUNT, "planting")["items"], json!({ "30109": 1, "30104": 5 }));
        // A second click, or one on another device, takes no second one.
        change(&root, ACCOUNT, gift("2026-12-23", given.clone())).unwrap();
        assert_eq!(packed(&root, ACCOUNT, "planting")["items"], json!({ "30109": 1, "30104": 5 }));
        // All it takes to undo it is in the file, and the other account has no part in it.
        change(&root, other, gift("2026-12-23", json!({ "uses": { "30104": 5 } }))).unwrap();
        let undone = change(&root, ACCOUNT, json!({ "sent": { "yunguo": null } })).unwrap();
        assert_eq!((&undone["sent"], &undone["found"]["yunguo"]["love"]), (&json!({}), &json!({ "30109": false })));
        assert_eq!(packed(&root, ACCOUNT, "planting")["items"], json!({ "30109": 2, "30104": 5 }));
        assert_eq!(packed(&root, other, "planting")["items"], json!({ "30109": 2 }));
        // What was given on another day is gone, whatever is noted today.
        change(&root, ACCOUNT, gift("2026-12-23", given.clone())).unwrap();
        change(&root, ACCOUNT, gift("2026-12-24", given)).unwrap();
        assert_eq!(packed(&root, ACCOUNT, "planting")["items"], json!({ "30104": 5 }));
        change(&root, ACCOUNT, json!({ "sent": { "yunguo": null } })).unwrap();
        assert_eq!(packed(&root, ACCOUNT, "planting")["items"], json!({ "30109": 1, "30104": 5 }));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_same_thing_for_two_neighbors_at_once_is_two_pieces() {
        let root = make_temp_root("neighbors-two");
        pack(&root, ACCOUNT, "furniture", json!({ "1": 3 }));
        let given = json!({ "day": "2026-12-23", "gift": "1", "uses": { "1": 1 } });
        std::thread::scope(|scope| {
            for id in ["isaki", "tika"] {
                let changes = json!({ "sent": { id: given } });
                scope.spawn(|| change(&root, ACCOUNT, changes).unwrap());
            }
        });
        assert_eq!(packed(&root, ACCOUNT, "furniture")["items"], json!({ "1": 1 }));
        let seen = change(&root, ACCOUNT, json!({ "sent": { "isaki": null } })).unwrap();
        assert_eq!(seen["sent"].as_object().unwrap().keys().collect::<Vec<_>>(), ["tika"]);
        assert_eq!(packed(&root, ACCOUNT, "furniture")["items"], json!({ "1": 2 }));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_gift_takes_only_what_was_counted_and_leaves_the_rest_of_the_scan_alone() {
        let root = make_temp_root("neighbors-uncounted");
        pack(&root, ACCOUNT, "furniture", json!({ "1": null, "2": 1 }));
        pack(&root, ACCOUNT, "planting", json!({ "7": 3 }));
        pack(&root, ACCOUNT, "consumables", json!({ "7": 3 }));
        let unread = json!({ "rank": 1, "stars": 0, "count": null, "material": "50130" });
        let inventory = json!({
            "items": { "50130": [2], "41001": [1, 0, 2], "41002": [0, 3, 0] }, "source": "scan", "updated_at": STAMP,
            "coverage": "partial", "unresolved": [unread], "unread_levels": { "41002": [1, 3] },
            "carried": { "41001": [0, 4, 0] }, "carried_at": STAMP,
        });
        write_section(&root, ACCOUNT, INGREDIENTS, &inventory, STAMP).unwrap();
        let before = read_backpack(&root, ACCOUNT).unwrap().sections;
        // Something made: more than there is of 2 and 9, none that is known of 1, the lowest stars first.
        let uses = json!({ "1": 1, "2": 4, "7": 1, "9": 1, "50130": 1, "41001": 2, "41002": 1 });
        let seen = change(&root, ACCOUNT, gift("2026-12-23", json!({ "uses": uses }))).unwrap();
        assert_eq!(seen["sent"]["yunguo"]["taken"], json!({
            "furniture": { "2": 1 }, "planting": { "7": 1 }, "consumables": { "7": 1 },
            "ingredients": { "50130": [1], "41001": [1, 0, 1], "41002": [0, 1, 0] },
        }));
        assert_eq!(packed(&root, ACCOUNT, "furniture")["items"], json!({ "1": null }));
        assert_eq!(packed(&root, ACCOUNT, "consumables")["items"], json!({ "7": 2 }));
        let mut left = inventory.clone();
        left["items"] = json!({ "50130": [1], "41001": [0, 0, 1], "41002": [0, 2, 0] });
        assert_eq!(packed(&root, ACCOUNT, INGREDIENTS), left);
        change(&root, ACCOUNT, json!({ "sent": { "yunguo": null } })).unwrap();
        let after = read_backpack(&root, ACCOUNT).unwrap().sections;
        for name in ["furniture", "planting", "consumables"] {
            assert_eq!(after[name]["items"], before[name]["items"], "{name}");
        }
        assert_eq!(after[INGREDIENTS], inventory);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn nothing_goes_back_into_what_was_scanned_since() {
        let root = make_temp_root("neighbors-scanned");
        pack(&root, ACCOUNT, "planting", json!({ "30109": 2 }));
        let given = gift("2026-12-23", json!({ "uses": { "30109": 1 } }));
        change(&root, ACCOUNT, given).unwrap();
        pack(&root, ACCOUNT, "planting", json!({ "30109": 2 }));
        change(&root, ACCOUNT, json!({ "sent": { "yunguo": null } })).unwrap();
        assert_eq!(packed(&root, ACCOUNT, "planting")["items"], json!({ "30109": 2 }));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_gift_that_is_not_noted_takes_nothing() {
        let root = make_temp_root("neighbors-refused");
        pack(&root, ACCOUNT, "planting", json!({ "30109": 2 }));
        let many: Map<String, Value> = (0..MAX_NEIGHBORS).map(|n| (format!("n{n}"), json!(true))).collect();
        change(&root, ACCOUNT, json!({ "settled": many })).unwrap();
        let mut changes = gift("2026-12-23", json!({ "uses": { "30109": 1 } }));
        changes["settled"] = json!({ "one-more": true });
        assert!(change(&root, ACCOUNT, changes).is_err());
        assert_eq!(packed(&root, ACCOUNT, "planting")["items"], json!({ "30109": 2 }));
        assert_eq!(read(&root)["sent"], json!({}));
        // With a backpack that cannot be read, only what takes nothing out of it is noted.
        std::fs::write(crate::backpack::backpack_path(&root, ACCOUNT), "{}").unwrap();
        assert!(change(&root, ACCOUNT, gift("2026-12-23", json!({ "uses": { "30109": 1 } }))).is_err());
        change(&root, ACCOUNT, gift("2026-12-23", json!({}))).unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    fn sign_in(root: &Path, key: &str) {
        let index = root.join("config/accounts/index.json");
        std::fs::create_dir_all(index.parent().unwrap()).unwrap();
        std::fs::write(index, json!({ "active_game_account": key }).to_string()).unwrap();
    }

    #[test]
    fn the_first_account_a_scan_reads_takes_over_what_was_ticked_before() {
        // Nothing says which account is active until some task of the game has written it down.
        let root = make_temp_root("neighbors-account");
        update(&root, "default", json!({ "tika": { "like": { "#绿色": true } } })).unwrap();
        update(&root, ACCOUNT, json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        let both = json!({ "heyu": { "like": { "#白色": true } }, "tika": { "like": { "#绿色": true } } });
        let seen = read(&root);
        assert_eq!((&seen["account_key"], &seen["found"]), (&json!(ACCOUNT), &both));
        assert!(!FILES.path(&root, "default").exists());
        // The second account starts with a record of its own.
        sign_in(&root, OTHER);
        assert_eq!(read(&root)["found"], json!({}));
        sign_in(&root, ACCOUNT);
        assert_eq!(read(&root)["found"], both);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn what_was_ticked_for_one_of_two_accounts_is_given_to_neither() {
        let root = make_temp_root("neighbors-whose");
        std::fs::create_dir_all(root.join("config/backpack/CN")).unwrap();
        for uid in ["100000001", "100000002"] {
            std::fs::write(root.join(format!("config/backpack/CN/{uid}.json")), "{}").unwrap();
        }
        let ticked = json!({ "tika": { "like": { "#绿色": true } } });
        update(&root, "default", ticked.clone()).unwrap();
        update(&root, ACCOUNT, json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        sign_in(&root, OTHER);
        let seen = read(&root);
        assert_eq!((&seen["account_key"], &seen["found"]), (&json!(OTHER), &json!({})));
        // It stays a record of its own, and a change made there stays there.
        let seen = update(&root, "default", json!({ "tika": { "like": { "#蓝色": true } } })).unwrap();
        assert_eq!(seen["account_key"], "default");
        assert_eq!(seen["found"], json!({ "tika": { "like": { "#绿色": true, "#蓝色": true } } }));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn of_several_accounts_the_active_one_is_shown() {
        let root = make_temp_root("neighbors-several");
        let other = OTHER;
        update(&root, "default", json!({ "tika": { "like": { "#绿色": true } } })).unwrap();
        std::fs::create_dir_all(root.join("config/backpack/CN")).unwrap();
        std::fs::write(root.join("config/backpack/CN/100000001.json"), "{}").unwrap();
        update(&root, other, json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        // Whose the record without an account is stays open, so it stays where it is and in sight.
        let seen = read(&root);
        assert_eq!(seen["account_key"], "default");
        assert_eq!(seen["found"]["tika"]["like"]["#绿色"], true);
        // Without it, whoever has a record is shown rather than an account that has none.
        std::fs::remove_file(FILES.path(&root, "default")).unwrap();
        assert_eq!(read(&root)["account_key"], other);
        update(&root, ACCOUNT, json!({})).unwrap();
        assert_eq!(read(&root)["account_key"], ACCOUNT);
        sign_in(&root, other);
        assert_eq!(read(&root)["found"]["heyu"]["like"]["#白色"], true);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_record_of_every_account_can_be_asked_for() {
        let root = make_temp_root("neighbors-asked");
        let listed = |seen: &Value| -> Vec<(String, bool)> {
            let account = |entry: &Value| (entry["key"].as_str().unwrap().into(), entry["is_active"] == true);
            seen["accounts"].as_array().unwrap().iter().map(account).collect()
        };
        // Asking for an account nothing is known of gives it nothing: the usual record is shown.
        update(&root, "default", json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        assert_eq!(read_in(&root, Some(ACCOUNT)).unwrap()["account_key"], "default");
        assert!(FILES.path(&root, "default").exists() && !FILES.path(&root, ACCOUNT).exists());
        update(&root, ACCOUNT, json!({})).unwrap();
        assert_eq!(listed(&read(&root)), [(ACCOUNT.into(), false)]);
        update(&root, OTHER, json!({ "tika": { "like": { "#绿色": true } } })).unwrap();
        // Nothing says who plays: the first one is shown, and the other one is there as well.
        let seen = read(&root);
        assert_eq!(seen["account_key"], ACCOUNT);
        assert_eq!(listed(&seen), [(ACCOUNT.into(), false), (OTHER.into(), false)]);
        let seen = read_in(&root, Some(OTHER)).unwrap();
        assert_eq!((&seen["account_key"], &seen["found"]), (&json!(OTHER), &json!({ "tika": { "like": { "#绿色": true } } })));
        sign_in(&root, OTHER);
        assert_eq!(read(&root)["account_key"], OTHER);
        let seen = read_in(&root, Some(ACCOUNT)).unwrap();
        assert_eq!((&seen["account_key"], &seen["found"]), (&json!(ACCOUNT), &json!({ "heyu": { "like": { "#白色": true } } })));
        assert_eq!(listed(&seen), [(OTHER.into(), true), (ACCOUNT.into(), false)]);
        assert!(read_in(&root, Some("CN:../x")).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn bad_changes_and_bad_files_are_refused_and_nothing_is_written() {
        let root = make_temp_root("neighbors-bad");
        update(&root, ACCOUNT, json!({ "heyu": { "like": { "#白色": true } } })).unwrap();
        let path = FILES.path(&root, ACCOUNT);
        let before = std::fs::read(&path).unwrap();
        let many: Map<String, Value> =
            (0..MAX_GIFTS).map(|n| (format!("#标签{n}"), json!(true))).collect();
        for changes in [
            json!({ "../x": {} }),
            json!({ "heyu": { "hate": { "#白色": true } } }),
            json!({ "heyu": { "like": { "": true } } }),
            // By its name neither a tag nor a thing.
            json!({ "heyu": { "like": { "白色": true } } }),
            json!({ "heyu": { "love": { "地三鲜": true } } }),
            json!({ "heyu": { "like": { "#白色": 1 } } }),
            json!({ "heyu": { "like": ["#白色"] } }),
            json!({ "heyu": { "like": many } }),
        ] {
            assert!(update(&root, ACCOUNT, changes.clone()).is_err(), "{changes}");
        }
        assert!(change(&root, ACCOUNT, json!({ "bond": {} })).is_err());
        assert!(update(&root, "CN:../x", json!({})).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        for text in [
            r#"{"schema_version": 2, "found": {}}"#,
            r#"{"schema_version": 1}"#,
            r#"{"schema_version": 1, "found": {"yunguo": {"love": {"30109": null}}}}"#,
            // The next change would drop what a later version added.
            r#"{"schema_version": 1, "found": {}, "later": {}}"#,
            r#"{"schema_version": 1, "found": {}, "sent": {"heyu": {"day": "2026-12-23", "gift": null, "taken": {"attic": {"1": 1}}}}}"#,
        ] {
            std::fs::write(&path, text).unwrap();
            assert!(update(&root, ACCOUNT, json!({ "tika": {} })).is_err(), "{text}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
