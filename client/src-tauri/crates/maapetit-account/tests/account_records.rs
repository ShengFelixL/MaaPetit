//! The rules of every record that the host keeps, side by side and through the calls the clients make: whose record is
//! shown and changed, what becomes of the one made before an account was known, what is locked, and what a player reads when a
//! file cannot be used.
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use maapetit_account::{get_account_record, keep_scan_report, update_account_record, AccountRecord};
use serde_json::{json, Map, Value};

type Reply = Result<Value, String>;
type Call<'a> = &'a dyn Fn() -> Reply;

const FIRST: &str = "CN:100000001";
const SECOND: &str = "CN:100000002";
const DEFAULT: &str = "default";
const COOKING: AccountRecord = AccountRecord::cooking;
const BACKPACK: AccountRecord = AccountRecord::backpack;
/// What was recorded without an account stays apart in these, and everybody has the groups together. In all others the first
/// account takes it over: a new record is asked the same as they are.
const STAY_APART: [AccountRecord; 2] = [COOKING, BACKPACK];
const FOR_ALL: AccountRecord = AccountRecord::ingredient_groups;

/// An empty data folder. There is one per process, so the tests take turns.
struct Home {
    root: &'static Path,
    _turn: MutexGuard<'static, ()>,
}

impl Home {
    fn new() -> Self {
        static ROOT: OnceLock<PathBuf> = OnceLock::new();
        static TURN: Mutex<()> = Mutex::new(());
        let turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
        let root = ROOT.get_or_init(|| {
            let name = format!("maapetit-account-records-{}", std::process::id());
            let root = std::env::temp_dir().join(name);
            maapetit_storage::set_runtime_dirs(None, Some(root.clone()));
            root
        });
        let home = Self { root, _turn: turn };
        home.clear();
        home
    }

    fn clear(&self) {
        let _ = fs::remove_dir_all(self.root);
    }

    /// The folder of a record below `config`, and that with its lock.
    fn folder(&self, name: &str) -> PathBuf {
        self.root.join("config").join(name)
    }

    fn in_folder(&self, folder: &str, key: &str) -> PathBuf {
        self.folder(folder).join(match key.strip_prefix("CN:") {
            Some(uid) => format!("CN/{uid}.json"),
            None => format!("{key}.json"),
        })
    }

    fn path(&self, record: AccountRecord, key: &str) -> PathBuf {
        match record {
            AccountRecord::ingredient_groups => self.folder("cuisine").join("ingredient_groups.json"),
            _ => self.in_folder(folder_of(record), key),
        }
    }

    fn write(&self, path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn sign_in(&self, key: &str) {
        let index = json!({ "active_game_account": key }).to_string();
        self.write(&self.folder("accounts").join("index.json"), &index);
    }

    /// The accounts with a file of this record.
    fn recorded(&self, record: AccountRecord) -> Vec<&'static str> {
        let exists = |key: &&str| self.path(record, key).exists();
        [FIRST, SECOND, DEFAULT]
            .into_iter()
            .filter(exists)
            .collect()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        self.clear();
    }
}

/// Cooking had its folder before the others came.
fn folder_of(record: AccountRecord) -> &'static str {
    if record.name() == COOKING.name() { "cuisine" } else { record.name() }
}

fn wait<T>(call: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(call)
}

/// Without a key as a page opens it.
fn read(record: AccountRecord, key: Option<&str>) -> Reply {
    wait(get_account_record(record, key.map(str::to_string)))
}

fn change(record: AccountRecord, key: &str, changes: Value) -> Reply {
    wait(update_account_record(|| {}, record, key.to_string(), changes.as_object().unwrap().clone()))
}

/// The first change of its case in `tests/fixtures/records`. So whatever is asked of every record here
/// is asked of a new one, too.
fn change_as_a_page(record: AccountRecord, key: &str) -> Reply {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../../tests/fixtures/records");
    let case = fs::read_to_string(format!("{folder}/{}.json", record.name())).unwrap();
    let case: Vec<Value> = serde_json::from_str(&case).unwrap();
    let asked = case.iter().flat_map(|exchange| exchange["asked"].as_array().unwrap());
    let changes = asked.map(|question| &question[2]["changes"]).find(|changes| changes.is_object());
    change(record, key, changes.unwrap().clone())
}

fn all() -> impl Iterator<Item = AccountRecord> {
    AccountRecord::ALL.iter().copied()
}

fn one_of(record: AccountRecord, those: &[AccountRecord]) -> bool {
    those.iter().any(|one| one.name() == record.name())
}

/// The records that each account has one of.
fn of_accounts() -> impl Iterator<Item = AccountRecord> {
    all().filter(|record| !one_of(*record, &[FOR_ALL]))
}

/// Those that the first account takes over.
fn taken_over() -> impl Iterator<Item = AccountRecord> {
    of_accounts().filter(|record| !one_of(*record, &STAY_APART))
}

/// A scan that read one piece of furniture, and these cells of consumables.
fn scan_backpack(key: &str, consumables: Value) -> Reply {
    let tab = |items: Value| json!({ "cells": items.as_array().unwrap().len(), "unknown": 0, "items": items });
    let mut tabs = Map::from_iter([("furniture".to_string(), tab(json!([{ "id": 1101, "name": "", "count": 1 }])))]);
    if consumables != json!([]) {
        tabs.insert("consumables".into(), tab(consumables));
    }
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let session = format!("{:032x}", NEXT.fetch_add(1, Ordering::Relaxed));
    let report = json!({
        "session": session, "status": "succeeded", "lines": [], "account": key, "account_certain": true, "kept": null, "results": tabs,
        "started_at": "9999-12-31T00:00:00Z", // after all that was typed in
    });
    let path = maapetit_storage::get_app_data_dir().unwrap().join("cache/bag-scan.json");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, report.to_string()).unwrap();
    keep_scan_report(&session, false);
    let told: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    match &told["kept"]["reason"] {
        Value::String(reason) => Err(reason.clone()),
        _ => read(BACKPACK, Some(key)),
    }
}

fn level(level: u64) -> Value {
    json!({ "cooking_level": level })
}

/// Something that is no ingredient.
fn wood() -> Value {
    json!({ "30104": [1] })
}

/// How many of something a reply says there are.
fn held(seen: &Value, id: &str) -> Value {
    let levels = seen["inventory"]["items"][id]["levels"].as_array().into_iter().flatten();
    levels.map(|level| level["count"].clone()).collect()
}

/// Write one record of each kind for this account.
fn record_everything(key: &str) {
    for record in all() {
        change_as_a_page(record, key).unwrap();
    }
}

/// Whose things the client opens: whatever record it asks for, they are the same one's.
fn shown() -> String {
    let mut keys = all().map(|record| (record, read(record, None).unwrap()["account_key"].as_str().unwrap().to_string()));
    let (_, first) = keys.next().unwrap();
    for (record, key) in keys {
        assert_eq!(key, first, "{record:?}");
    }
    first
}

#[test]
fn the_account_in_use_is_shown_or_the_only_one_there_is() {
    let home = Home::new();
    assert_eq!(shown(), DEFAULT);
    // A file in one of these folders makes its account known, whatever it holds.
    for folder in ["accounts", "cuisine", "backpack", "marks", "neighbors"] {
        home.clear();
        home.write(&home.in_folder(folder, FIRST), "{}");
        let seen = read(AccountRecord::wishlist, None).unwrap();
        assert_eq!(seen["accounts"][0]["key"], FIRST, "{folder}");
    }
    home.clear();
    home.write(&home.in_folder("accounts", FIRST), "{}");
    assert_eq!(shown(), FIRST);
    // The agent's own state is asked when the index names nobody. It may hold a bare UID.
    home.write(&home.in_folder("accounts", SECOND), "{}");
    let state = home.root.join("config/account_state.json");
    home.write(&state, r#"{ "current_uid": "100000002" }"#);
    assert_eq!(shown(), SECOND);
    home.sign_in("");
    assert_eq!(shown(), SECOND);
    home.sign_in(FIRST);
    assert_eq!(shown(), FIRST);
    // An index that does not read counts as one that names nobody.
    home.write(&home.folder("accounts").join("index.json"), "{");
    assert_eq!(shown(), SECOND);
}

#[test]
fn of_several_accounts_the_first_is_shown_whatever_the_others_have() {
    // Nobody can say who plays. Whoever is shown then, it has to be the same one for every record: the pages put them side by side.
    let home = Home::new();
    for key in [SECOND, FIRST] {
        home.write(&home.in_folder("accounts", key), "{}");
    }
    assert_eq!(shown(), FIRST);
    for key in [SECOND, DEFAULT] {
        record_everything(key);
        assert_eq!(shown(), FIRST);
    }
}

#[test]
fn an_account_only_the_neighbors_know_does_not_hide_what_was_cooked_without_one() {
    let home = Home::new();
    change(COOKING, DEFAULT, level(5)).unwrap();
    change(BACKPACK, DEFAULT, wood()).unwrap();
    change(AccountRecord::neighbors, FIRST, json!({ "settled": { "heyu": true } })).unwrap();
    assert_eq!(shown(), DEFAULT);
    // What is known of the neighbors is that account's all the same: it takes over what was recorded without one.
    assert_eq!(read(AccountRecord::neighbors, None).unwrap()["settled"], json!({ "heyu": true }));
    change(AccountRecord::neighbors, DEFAULT, json!({ "settled": { "tika": true } })).unwrap();
    assert_eq!(home.recorded(AccountRecord::neighbors), [FIRST]);
    let seen = read(COOKING, None).unwrap();
    assert_eq!(seen["cooking_level"], 5);
    let listed = seen["accounts"].as_array().unwrap().iter();
    assert!(listed.map(|account| &account["key"]).eq([FIRST, DEFAULT]));
    assert_eq!(held(&read(BACKPACK, None).unwrap(), "30104"), json!([1]));
    // With nothing to hide, the known account is opened, and so is one with a cooking record.
    for record in STAY_APART {
        fs::remove_file(home.path(record, DEFAULT)).unwrap();
    }
    assert_eq!(shown(), FIRST);
    change(COOKING, SECOND, level(6)).unwrap();
    assert_eq!(shown(), SECOND);
}

#[test]
fn the_record_made_without_an_account_is_kept_apart_by_cooking_and_taken_over_by_the_others() {
    let home = Home::new();
    record_everything(DEFAULT);
    home.sign_in(FIRST);
    assert_eq!(shown(), FIRST);
    let seen = read(COOKING, None).unwrap();
    assert!(seen["cooking_level"].is_null());
    let listed = json!([
        { "key": FIRST, "uid": "100000001", "is_active": true },
        { "key": DEFAULT, "uid": null, "is_active": false },
    ]);
    assert_eq!(read(BACKPACK, None).unwrap()["inventory"]["items"], json!({}));
    for record in STAY_APART {
        assert_eq!(read(record, None).unwrap()["accounts"], listed, "{record:?}");
        assert_eq!(home.recorded(record), [DEFAULT], "{record:?}");
        // It can still be asked for and changed.
        assert_eq!(change_as_a_page(record, DEFAULT).unwrap()["account_key"], DEFAULT, "{record:?}");
        assert_eq!(home.recorded(record), [DEFAULT], "{record:?}");
    }
    for record in taken_over() {
        assert_eq!(home.recorded(record), [FIRST], "{record:?}");
        // A change that is still on its way goes to the account. The page that made it hears that it is there under the name it asked by.
        assert_eq!(change_as_a_page(record, DEFAULT).unwrap()["account_key"], DEFAULT, "{record:?}");
        assert_eq!(home.recorded(record), [FIRST], "{record:?}");
        assert_eq!(read(record, None).unwrap()["accounts"], json!([listed[0]]), "{record:?}");
    }
    // Either file of the default record keeps it on the list of both.
    fs::remove_file(home.path(COOKING, DEFAULT)).unwrap();
    assert!(STAY_APART.iter().all(|record| read(*record, None).unwrap()["accounts"] == listed));
    fs::remove_file(home.path(BACKPACK, DEFAULT)).unwrap();
    assert!(STAY_APART.iter().all(|record| read(*record, None).unwrap()["accounts"] == json!([listed[0]])));
}

#[test]
fn only_the_first_account_with_a_record_takes_over_the_one_made_without() {
    let home = Home::new();
    for record in taken_over() {
        let change = |key: &str| change_as_a_page(record, key);
        // A change can name the first account there is: a scan has read it from the game.
        home.clear();
        change(DEFAULT).unwrap();
        change(FIRST).unwrap();
        assert_eq!(home.recorded(record), [FIRST], "{record:?}");
        // With two known by then nobody can tell whose it is, also when one of them signs in.
        home.clear();
        for key in [FIRST, SECOND] {
            home.write(&home.in_folder("accounts", key), "{}");
        }
        change(DEFAULT).unwrap();
        change(FIRST).unwrap();
        home.sign_in(SECOND);
        read(record, None).unwrap();
        change(DEFAULT).unwrap();
        assert_eq!(home.recorded(record), [FIRST, DEFAULT], "{record:?}");
    }
}

#[test]
fn an_account_is_asked_for_by_its_key() {
    let home = Home::new();
    home.sign_in(FIRST);
    for record in of_accounts() {
        for none in [None, Some(""), Some("  ")] {
            assert_eq!(read(record, none).unwrap()["account_key"], FIRST);
        }
        // Nothing is known of the second one. It has an empty record where showing that gives it nobody else's.
        let shown = if one_of(record, &STAY_APART) { SECOND } else { FIRST };
        assert_eq!(read(record, Some(" CN:100000002 ")).unwrap()["account_key"], shown, "{record:?}");
        for key in ["100000002", "CN:", "CN:../x", "DEFAULT"] {
            assert_eq!(read(record, Some(key)).unwrap_err(), "账号 UID 无效。", "{key}");
        }
        // Nothing is ever changed for an account that was only guessed or cleaned up.
        for key in ["", " ", " CN:100000002", "100000002", "CN:", "CN:../x", "DEFAULT"] {
            assert_eq!(change_as_a_page(record, key).unwrap_err(), "账号 UID 无效。", "{record:?} {key:?}");
        }
        assert!(home.recorded(record).is_empty(), "{record:?}");
    }
}

#[test]
fn the_ingredient_groups_are_the_same_for_every_account() {
    let home = Home::new();
    home.sign_in(FIRST);
    let made = change_as_a_page(FOR_ALL, SECOND).unwrap();
    assert_eq!((&made["account_key"], &made["accounts"]), (&json!(SECOND), &json!([])));
    for (key, shown) in [(None, FIRST), (Some(FIRST), FIRST), (Some(DEFAULT), DEFAULT)] {
        let seen = read(FOR_ALL, key).unwrap();
        assert_eq!((&seen["groups"], &seen["account_key"]), (&made["groups"], &json!(shown)), "{key:?}");
    }
    assert_eq!(home.recorded(COOKING), [""; 0], "they are beside the cooking records, and none of them");
}

#[test]
fn cooking_the_backpack_and_the_groups_share_a_lock_and_the_others_have_one_each() {
    let home = Home::new();
    record_everything(FIRST);
    for (folder, records) in [("cuisine", vec![COOKING, BACKPACK, FOR_ALL])].into_iter().chain(taken_over().map(|record| (record.name(), vec![record]))) {
        let lock = home.folder(folder).join("store.lock");
        fs::remove_file(&lock).unwrap();
        fs::create_dir_all(&lock).unwrap();
        // Reading can move a file, or look into two that change together, so it needs the lock as well.
        for record in all() {
            let blocked = one_of(record, &records);
            for reply in [change(record, FIRST, json!({})), read(record, None)] {
                match reply {
                    Ok(_) => assert!(!blocked, "{record:?} without {folder}"),
                    Err(error) => assert!(blocked && error.starts_with("无法打开") && error.ends_with("锁文件。"), "{record:?}: {error}"),
                }
            }
        }
        fs::remove_dir(&lock).unwrap();
    }
    assert!(!home.folder("backpack").join("store.lock").exists());
}

#[test]
fn a_file_in_an_unknown_format_is_named_and_left_as_it_is() {
    let home = Home::new();
    home.sign_in(FIRST);
    for record in all() {
        let (open, page) = (|| read(record, None), || change_as_a_page(record, FIRST));
        let scan = || scan_backpack(FIRST, json!([]));
        let mut calls: Vec<Call> = vec![&open, &page];
        if one_of(record, &[BACKPACK]) {
            calls.push(&scan);
        }
        let path = home.path(record, FIRST);
        for text in [r#"{"schema_version": 9}"#, "{}", "[]", "null"] {
            home.write(&path, text);
            for call in &calls {
                let error = call().unwrap_err();
                assert!(error.ends_with("格式无效。"), "{record:?} {text}: {error}");
            }
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
        if one_of(record, &[BACKPACK]) {
            // Nothing of the kitchen's own is in there.
            assert_eq!(change(COOKING, FIRST, level(1)).unwrap()["cooking_level"], 1);
            fs::remove_file(home.path(COOKING, FIRST)).unwrap();
        }
        // One that is not even JSON is named by its path.
        home.write(&path, "{");
        let slashes = |text: String| text.replace('\\', "/");
        let broken = slashes(format!("JSON 格式无效：{}", path.display()));
        for call in &calls {
            assert_eq!(slashes(call().unwrap_err()), broken);
        }
        fs::remove_file(path).unwrap();
    }
}

#[test]
fn what_a_record_does_not_know_stays_in_its_file_and_the_clients_are_told() {
    let home = Home::new();
    home.sign_in(FIRST);
    for record in all() {
        change_as_a_page(record, FIRST).unwrap();
        assert_eq!(read(record, None).unwrap().get("left_out"), None, "{record:?}");
        let path = home.path(record, FIRST);
        let file = || -> Value { serde_json::from_slice(&fs::read(&path).unwrap()).unwrap() };
        let mut later = file();
        later["later"] = json!({ "heyu": 1 });
        home.write(&path, &later.to_string());
        assert_eq!(read(record, None).unwrap()["left_out"], 1, "{record:?}");
        assert_eq!(change(record, FIRST, json!({})).unwrap()["left_out"], 1, "{record:?}");
        assert_eq!(file()["later"], later["later"], "{record:?}");
    }
}

#[test]
fn a_broken_half_of_the_ingredients_costs_no_more_than_it_has_to() {
    let home = Home::new();
    home.sign_in(FIRST);
    // A broken cooking record: it may have ingredients in it that are not in the backpack yet. Nothing else there depends on it.
    home.write(&home.path(COOKING, FIRST), "{}");
    let nothing_known = |seen: Value| seen["inventory"]["unknown"]["41001"] == json!([1, 2, 3]);
    assert!(nothing_known(read(BACKPACK, None).unwrap()));
    let seen = scan_backpack(FIRST, json!([])).unwrap();
    assert_eq!(held(&seen, "1101"), json!([1]));
    let invalid = "料理记录格式无效。";
    let scan = json!([{ "id": 41001, "name": "", "count": 1, "stars": 1 }]);
    assert!(nothing_known(scan_backpack(FIRST, scan).unwrap()), "the receipt names them");
    let changes = json!({ "41001": [1, 0, 0] });
    assert_eq!(change(BACKPACK, FIRST, changes.clone()).unwrap_err(), invalid);
    assert_eq!(fs::read_to_string(home.path(COOKING, FIRST)).unwrap(), "{}");
    // As long as the backpack has none itself: the ingredients are its own.
    let own = r#"{"schema_version": 1, "sections": {"ingredients": {"items": {"41001": [3, 0, 0]}, "source": "scan"}}}"#;
    home.write(&home.path(BACKPACK, FIRST), own);
    assert_eq!(held(&read(BACKPACK, None).unwrap(), "41001"), json!([3, 0, 0]));
    assert_eq!(held(&change(BACKPACK, FIRST, changes.clone()).unwrap(), "41001"), json!([1, 0, 0]));
    // Broken ingredients in a good backpack: they alone are neither known nor written. The level and the dishes have nothing to do with them.
    fs::remove_file(home.path(COOKING, FIRST)).unwrap();
    let broken = r#"{"schema_version": 1, "sections": {"ingredients": {"items": 3}}}"#;
    home.write(&home.path(BACKPACK, FIRST), broken);
    let seen = read(BACKPACK, None).unwrap();
    assert_eq!(seen["inventory"]["unreadable"], json!(["ingredients"]));
    assert!(nothing_known(seen));
    assert_eq!(change(BACKPACK, FIRST, changes).unwrap_err(), "背包记录格式无效。");
    change(BACKPACK, FIRST, wood()).unwrap();
    assert_eq!(change(COOKING, FIRST, level(1)).unwrap()["cooking_level"], 1);
    assert_eq!(read(COOKING, None).unwrap()["cooking_level"], 1);
}

#[test]
fn a_folder_that_cannot_be_made_is_reported() {
    let home = Home::new();
    for folder in ["cuisine"].into_iter().chain(taken_over().map(folder_of)) {
        home.write(&home.folder(folder), "");
    }
    for record in all() {
        let error = change_as_a_page(record, FIRST).unwrap_err();
        assert!(error.starts_with("无法创建") && error.ends_with("目录。"), "{record:?}: {error}");
    }
    fs::remove_file(home.folder("cuisine")).unwrap();
    home.write(&home.folder("backpack"), "");
    assert_eq!(change(BACKPACK, FIRST, wood()).unwrap_err(), "无法创建背包记录目录。");
}
