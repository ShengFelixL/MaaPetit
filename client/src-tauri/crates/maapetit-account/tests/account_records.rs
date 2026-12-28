//! The rules of every record that is kept per account, side by side and through the calls the
//! clients make: whose record is shown and changed, what becomes of the one made before an account
//! was known, what is locked, and what a player reads when a file cannot be used.
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use maapetit_account::{
    edit_backpack, get_account_record, get_backpack, get_cuisine_record, get_wishlist,
    save_backpack_scan, update_account_record, update_cuisine_record, update_ingredient_groups,
    update_wishlist, AccountRecord,
};
use serde_json::{json, Map, Value};

type Reply = Result<Value, String>;
type Call<'a> = &'a dyn Fn() -> Reply;

const FIRST: &str = "CN:100000001";
const SECOND: &str = "CN:100000002";
const DEFAULT: &str = "default";
/// The folders under `config` with one file per account.
const COOKING: &str = "cuisine";
const BACKPACK: &str = "backpack";
const WISHLIST: &str = "wishlist";
const NEIGHBORS: &str = "neighbors";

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

    fn path(&self, folder: &str, key: &str) -> PathBuf {
        let name = match key.strip_prefix("CN:") {
            Some(uid) => format!("CN/{uid}.json"),
            None => format!("{key}.json"),
        };
        self.root.join("config").join(folder).join(name)
    }

    fn write(&self, path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn sign_in(&self, key: &str) {
        let index = json!({ "active_game_account": key }).to_string();
        self.write(&self.root.join("config/accounts/index.json"), &index);
    }

    /// The accounts with a file of this record.
    fn recorded(&self, folder: &str) -> Vec<&'static str> {
        let exists = |key: &&str| self.path(folder, key).exists();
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

fn wait<T>(call: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(call)
}

fn map(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

fn cooking(key: Option<&str>) -> Reply {
    wait(get_cuisine_record(key.map(str::to_string)))
}

fn change_cooking(key: Option<&str>, patch: Value) -> Reply {
    wait(update_cuisine_record(|| {}, key.map(str::to_string), patch))
}

fn backpack(key: Option<&str>) -> Reply {
    wait(get_backpack(key.map(str::to_string)))
}

fn change_backpack(key: &str, changes: Value) -> Reply {
    wait(edit_backpack(|| {}, key.to_string(), map(changes)))
}

fn scan_backpack(key: &str, ingredients: Value) -> Reply {
    let furniture = map(json!({ "furniture": { "items": { "1101": 1 }, "unknown": 0 } }));
    wait(save_backpack_scan(
        || {},
        key.to_string(),
        furniture,
        Some(ingredients),
    ))
}

fn change_wishlist(key: &str) -> Reply {
    let changes = map(json!({ "1101": { "count": 1 } }));
    wait(update_wishlist(|| {}, key.to_string(), changes))
}

fn change_neighbors(key: &str) -> Reply {
    let changes = map(json!({ "found": { "heyu": { "like": { "#白色": true } } } }));
    wait(update_account_record(|_| {}, AccountRecord::Neighbors, key.to_string(), changes))
}

fn change_groups() -> Reply {
    wait(update_ingredient_groups(
        || {},
        map(json!({ "u-a": { "name": "鱼", "items": [] } })),
    ))
}

fn furniture() -> Value {
    json!({ "furniture": { "1101": 1 } })
}

/// Write one record of each kind for this account.
fn record_everything(key: &str) {
    change_cooking(Some(key), json!({ "cooking_level": 5 })).unwrap();
    change_backpack(key, furniture()).unwrap();
    change_wishlist(key).unwrap();
    change_neighbors(key).unwrap();
}

/// Whose record the client opens: cooking, the backpack, the wishlist, the neighbors.
fn shown() -> [String; 4] {
    let key = |reply: Reply, field: &str| reply.unwrap()[field].as_str().unwrap().to_string();
    [
        key(cooking(None), "selected_key"),
        key(backpack(None), "selected_key"),
        key(wait(get_wishlist()), "account_key"),
        key(wait(get_account_record(AccountRecord::Neighbors, None)), "account_key"),
    ]
}

#[test]
fn the_account_in_use_is_shown_or_the_only_one_there_is() {
    let home = Home::new();
    assert_eq!(shown(), [DEFAULT; 4]);
    // A file in one of these folders makes its account known, whatever it holds.
    for folder in ["accounts", COOKING, BACKPACK, NEIGHBORS] {
        home.clear();
        home.write(&home.path(folder, FIRST), "{}");
        let seen = cooking(Some(SECOND)).unwrap();
        assert_eq!(seen["accounts"][0]["key"], FIRST, "{folder}");
    }
    home.clear();
    home.write(&home.path("accounts", FIRST), "{}");
    assert_eq!(shown(), [FIRST; 4]);
    // The agent's own state is asked when the index names nobody. It may hold a bare UID.
    home.write(&home.path("accounts", SECOND), "{}");
    let state = home.root.join("config/account_state.json");
    home.write(&state, r#"{ "current_uid": "100000002" }"#);
    assert_eq!(shown(), [SECOND; 4]);
    home.sign_in("");
    assert_eq!(shown(), [SECOND; 4]);
    home.sign_in(FIRST);
    assert_eq!(shown(), [FIRST; 4]);
    // An index that does not read counts as one that names nobody.
    home.write(&home.root.join("config/accounts/index.json"), "{");
    assert_eq!(shown(), [SECOND; 4]);
}

#[test]
fn of_several_accounts_cooking_shows_the_first_and_the_others_do_not_guess() {
    let home = Home::new();
    for key in [SECOND, FIRST] {
        home.write(&home.path("accounts", key), "{}");
    }
    assert_eq!(shown(), [FIRST, FIRST, DEFAULT, DEFAULT]);
    record_everything(SECOND);
    assert_eq!(shown(), [FIRST, FIRST, SECOND, SECOND]);
    record_everything(DEFAULT);
    assert_eq!(shown(), [FIRST, FIRST, DEFAULT, DEFAULT]);
}

#[test]
fn an_account_only_the_neighbors_know_does_not_hide_what_was_cooked_without_one() {
    let home = Home::new();
    change_cooking(None, json!({ "cooking_level": 5 })).unwrap();
    change_backpack(DEFAULT, furniture()).unwrap();
    change_neighbors(FIRST).unwrap();
    assert_eq!(shown(), [DEFAULT, DEFAULT, FIRST, FIRST]);
    let seen = cooking(None).unwrap();
    assert_eq!(seen["record"]["cooking_level"], 5);
    let listed = seen["accounts"].as_array().unwrap().iter();
    assert!(listed.map(|account| &account["key"]).eq([FIRST, DEFAULT]));
    let furniture = &backpack(None).unwrap()["sections"]["furniture"];
    assert_eq!(furniture["items"], json!({ "1101": 1 }));
    // With nothing to hide, the known account is opened, and so is one with a cooking record.
    for folder in [COOKING, BACKPACK] {
        fs::remove_file(home.path(folder, DEFAULT)).unwrap();
    }
    assert_eq!(shown(), [FIRST; 4]);
    change_cooking(Some(SECOND), json!({ "cooking_level": 6 })).unwrap();
    assert_eq!(shown()[..2], [SECOND, SECOND]);
}

#[test]
fn the_record_made_without_an_account_is_kept_apart_by_cooking_and_taken_over_by_the_others() {
    let home = Home::new();
    record_everything(DEFAULT);
    home.sign_in(FIRST);
    assert_eq!(shown(), [FIRST; 4]);
    let seen = cooking(None).unwrap();
    assert!(seen["record"]["cooking_level"].is_null());
    let listed = json!([
        { "key": FIRST, "uid": "100000001", "is_active": true },
        { "key": DEFAULT, "uid": null, "is_active": false },
    ]);
    assert_eq!(seen["accounts"], listed);
    assert_eq!(backpack(None).unwrap()["sections"], json!({}));
    for folder in [COOKING, BACKPACK] {
        assert_eq!(home.recorded(folder), [DEFAULT], "{folder}");
    }
    for folder in [WISHLIST, NEIGHBORS] {
        assert_eq!(home.recorded(folder), [FIRST], "{folder}");
    }
    // It can still be asked for and changed.
    let seen = change_cooking(Some(DEFAULT), json!({ "cooking_level": 6 })).unwrap();
    assert_eq!(
        (&seen["selected_key"], &seen["active_key"]),
        (&json!(DEFAULT), &json!(FIRST))
    );
    let seen = change_backpack(DEFAULT, json!({ "ingredients": { "41001": [1, 0, 0] } })).unwrap();
    assert_eq!(seen["selected_key"], DEFAULT);
    assert_eq!(home.recorded(COOKING), [DEFAULT]);
    // One of these two still on its way goes to the account.
    assert_eq!(change_wishlist(DEFAULT).unwrap()["account_key"], FIRST);
    assert_eq!(change_neighbors(DEFAULT).unwrap()["account_key"], FIRST);
    for folder in [WISHLIST, NEIGHBORS] {
        assert_eq!(home.recorded(folder), [FIRST], "{folder}");
    }
    // Either file of the default record keeps it on the list.
    fs::remove_file(home.path(COOKING, DEFAULT)).unwrap();
    assert_eq!(cooking(None).unwrap()["accounts"], listed);
    fs::remove_file(home.path(BACKPACK, DEFAULT)).unwrap();
    assert_eq!(
        cooking(None).unwrap()["accounts"].as_array().unwrap().len(),
        1
    );
}

#[test]
fn only_the_first_account_with_a_record_takes_over_the_one_made_without() {
    type Change = fn(&str) -> Reply;
    let home = Home::new();
    let kinds: [(&str, Change, Call); 2] = [
        (WISHLIST, change_wishlist, &|| wait(get_wishlist())),
        (NEIGHBORS, change_neighbors, &|| wait(get_account_record(AccountRecord::Neighbors, None))),
    ];
    for (folder, change, read) in kinds {
        // A change can name the first account there is: a scan has read it from the game.
        home.clear();
        change(DEFAULT).unwrap();
        change(FIRST).unwrap();
        assert_eq!(home.recorded(folder), [FIRST], "{folder}");
        // With two known by then nobody can tell whose it is, also when one of them signs in.
        home.clear();
        for key in [FIRST, SECOND] {
            home.write(&home.path("accounts", key), "{}");
        }
        change(DEFAULT).unwrap();
        change(FIRST).unwrap();
        home.sign_in(SECOND);
        read().unwrap();
        change(DEFAULT).unwrap();
        assert_eq!(home.recorded(folder), [FIRST, DEFAULT], "{folder}");
    }
}

#[test]
fn an_account_is_asked_for_by_its_key() {
    let home = Home::new();
    home.sign_in(FIRST);
    for none in [None, Some(""), Some("  ")] {
        assert_eq!(cooking(none).unwrap()["selected_key"], FIRST);
        assert_eq!(backpack(none).unwrap()["selected_key"], FIRST);
    }
    assert_eq!(
        cooking(Some(" CN:100000002 ")).unwrap()["selected_key"],
        SECOND
    );
    let uid = "账号 UID 无效。";
    for key in ["100000002", "CN:", "CN:../x", "DEFAULT"] {
        assert_eq!(cooking(Some(key)).unwrap_err(), uid, "{key}");
        assert_eq!(
            change_cooking(Some(key), json!({ "cooking_level": 1 })).unwrap_err(),
            uid
        );
        assert_eq!(backpack(Some(key)).unwrap_err(), uid);
        assert_eq!(change_backpack(key, furniture()).unwrap_err(), uid);
        assert_eq!(change_wishlist(key).unwrap_err(), uid);
        assert_eq!(change_neighbors(key).unwrap_err(), uid);
    }
    // The backpack is never changed for an account that was only guessed or cleaned up.
    let unnamed = "没有写明要存到哪个账号的背包。";
    for key in ["", " ", " CN:100000002"] {
        assert_eq!(
            change_backpack(key, furniture()).unwrap_err(),
            unnamed,
            "{key:?}"
        );
    }
    for folder in [COOKING, BACKPACK, WISHLIST, NEIGHBORS] {
        assert!(home.recorded(folder).is_empty(), "{folder}");
    }
}

#[test]
fn cooking_the_backpack_and_the_groups_share_a_lock_and_read_without_it() {
    let home = Home::new();
    let block = |folder: &str| {
        let lock = home.root.join("config").join(folder).join("store.lock");
        let _ = fs::remove_file(&lock);
        fs::create_dir_all(lock).unwrap();
    };
    record_everything(FIRST);
    change_groups().unwrap();
    assert!(!home.root.join("config/backpack/store.lock").exists());
    block(COOKING);
    let level = json!({ "cooking_level": 6 });
    let locked = "无法打开料理记录锁文件。";
    assert_eq!(change_cooking(Some(FIRST), level).unwrap_err(), locked);
    assert_eq!(change_backpack(FIRST, furniture()).unwrap_err(), locked);
    assert_eq!(change_groups().unwrap_err(), locked);
    assert_eq!(cooking(Some(FIRST)).unwrap()["record"]["cooking_level"], 5);
    let section = &backpack(Some(FIRST)).unwrap()["sections"]["furniture"];
    assert_eq!(section["items"], json!({ "1101": 1 }));
    // The other two have a lock each. Reading may move a file, so it needs the lock as well.
    change_wishlist(FIRST).unwrap();
    change_neighbors(FIRST).unwrap();
    block(WISHLIST);
    block(NEIGHBORS);
    assert_eq!(
        change_wishlist(FIRST).unwrap_err(),
        "无法打开愿望单锁文件。"
    );
    assert_eq!(wait(get_wishlist()).unwrap_err(), "无法打开愿望单锁文件。");
    assert_eq!(
        change_neighbors(FIRST).unwrap_err(),
        "无法打开友邻记录锁文件。"
    );
    assert_eq!(
        wait(get_account_record(AccountRecord::Neighbors, None)).unwrap_err(),
        "无法打开友邻记录锁文件。"
    );
}

#[test]
fn looking_at_the_cooking_record_or_the_backpack_leaves_no_trace() {
    let home = Home::new();
    cooking(None).unwrap();
    backpack(Some(FIRST)).unwrap();
    change_backpack("", furniture()).unwrap_err();
    assert!(!home.root.exists());
    // Nor does a change of nothing leave a record.
    change_cooking(Some(FIRST), json!({})).unwrap();
    assert!(home.recorded(COOKING).is_empty() && home.recorded(BACKPACK).is_empty());
}

#[test]
fn a_file_in_an_unknown_format_is_named_and_left_as_it_is() {
    let home = Home::new();
    home.sign_in(FIRST);
    let level = || change_cooking(Some(FIRST), json!({ "cooking_level": 1 }));
    let nothing =
        json!({ "items": {}, "gone": [], "doubtful": [], "unresolved": [], "full": false });
    let scan = || scan_backpack(FIRST, nothing.clone());
    let calls: [(&str, &str, Vec<Call>); 4] = [
        (
            COOKING,
            "料理记录格式无效。",
            vec![&|| cooking(None), &level],
        ),
        (
            BACKPACK,
            "背包记录格式无效。",
            vec![
                &|| cooking(None),
                &level,
                &|| backpack(None),
                &|| change_backpack(FIRST, furniture()),
                &scan,
            ],
        ),
        (
            WISHLIST,
            "愿望单文件格式无效。",
            vec![&|| wait(get_wishlist()), &|| change_wishlist(FIRST)],
        ),
        (
            NEIGHBORS,
            "友邻记录文件格式无效。",
            vec![&|| wait(get_account_record(AccountRecord::Neighbors, None)), &|| change_neighbors(FIRST)],
        ),
    ];
    for (folder, invalid, calls) in calls {
        let path = home.path(folder, FIRST);
        for text in [r#"{"schema_version": 2}"#, "{}", "[]", "null"] {
            home.write(&path, text);
            for call in &calls {
                assert_eq!(call().unwrap_err(), invalid, "{folder} {text}");
            }
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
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
fn a_broken_half_of_the_ingredients_costs_no_more_than_it_has_to() {
    let home = Home::new();
    home.sign_in(FIRST);
    let found = |items: Value| json!({ "items": items, "gone": [], "doubtful": [], "unresolved": [], "full": false });
    // A broken cooking record: the counted sections do not depend on it, the ingredients do.
    home.write(&home.path(COOKING, FIRST), "{}");
    assert!(backpack(None).unwrap()["ingredients"].is_null());
    let seen = scan_backpack(FIRST, found(json!({}))).unwrap();
    assert_eq!(seen["sections"]["furniture"]["items"], json!({ "1101": 1 }));
    let invalid = "料理记录格式无效。";
    let scan = found(json!({ "41001": [1, 0, 0] }));
    assert_eq!(scan_backpack(FIRST, scan).unwrap_err(), invalid);
    let changes = json!({ "ingredients": { "41001": [1, 0, 0] } });
    assert_eq!(
        change_backpack(FIRST, changes.clone()).unwrap_err(),
        invalid
    );
    assert_eq!(fs::read_to_string(home.path(COOKING, FIRST)).unwrap(), "{}");
    // Broken ingredients in a good backpack: the cooking record is refused, the rest is not.
    fs::remove_file(home.path(COOKING, FIRST)).unwrap();
    let broken = r#"{"schema_version": 1, "sections": {"ingredients": {"items": 3}}}"#;
    home.write(&home.path(BACKPACK, FIRST), broken);
    assert!(backpack(None).unwrap()["ingredients"].is_null());
    let invalid = "背包记录格式无效。";
    assert_eq!(cooking(None).unwrap_err(), invalid);
    assert_eq!(change_backpack(FIRST, changes).unwrap_err(), invalid);
    change_backpack(FIRST, furniture()).unwrap();
}

#[test]
fn ingredients_in_the_old_place_move_out_with_an_edit_on_the_backpack_page() {
    let home = Home::new();
    let path = home.path(COOKING, FIRST);
    let old = json!({
        "schema_version": 1, "cooking_level": 7, "recipes": {}, "updated_at": "2026-01-01T00:00:00Z",
        "inventory": { "items": { "41001": [5, 1, 0], "50130": [18] }, "source": "scan" },
    });
    home.write(&path, &old.to_string());
    // Looking, or changing something else, leaves them there.
    let seen = change_backpack(FIRST, furniture()).unwrap();
    assert_eq!(seen["ingredients"]["items"], old["inventory"]["items"]);
    assert_eq!(fs::read_to_string(&path).unwrap(), old.to_string());
    let seen = change_backpack(FIRST, json!({ "ingredients": { "41001": null } })).unwrap();
    assert_eq!(seen["ingredients"]["items"], json!({ "50130": [18] }));
    let file = |path: &Path| -> Value { serde_json::from_slice(&fs::read(path).unwrap()).unwrap() };
    let (own, stored) = (file(&path), file(&home.path(BACKPACK, FIRST)));
    assert!(own.get("inventory").is_none());
    assert_eq!(own["cooking_level"], 7);
    assert_eq!(own["updated_at"], stored["updated_at"]);
    assert_eq!(stored["sections"]["ingredients"], seen["ingredients"]);
}

#[test]
fn a_folder_that_cannot_be_made_is_reported() {
    let home = Home::new();
    for folder in [COOKING, WISHLIST, NEIGHBORS] {
        home.write(&home.root.join("config").join(folder), "");
    }
    let cooking_folder = "无法创建料理记录目录。";
    let level = json!({ "cooking_level": 1 });
    assert_eq!(
        change_cooking(Some(FIRST), level).unwrap_err(),
        cooking_folder
    );
    assert_eq!(
        change_backpack(FIRST, furniture()).unwrap_err(),
        cooking_folder
    );
    assert_eq!(change_groups().unwrap_err(), cooking_folder);
    assert_eq!(change_wishlist(FIRST).unwrap_err(), "无法创建愿望单目录。");
    assert_eq!(
        change_neighbors(FIRST).unwrap_err(),
        "无法创建友邻记录目录。"
    );
    fs::remove_file(home.root.join("config/cuisine")).unwrap();
    home.write(&home.root.join("config/backpack"), "");
    assert_eq!(
        change_backpack(FIRST, furniture()).unwrap_err(),
        "无法创建背包记录目录。"
    );
}
