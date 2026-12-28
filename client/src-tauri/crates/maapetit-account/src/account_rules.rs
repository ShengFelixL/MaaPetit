//! Account identity and selection shared by the local journals: what a key looks like, which
//! accounts are known, which one is in use, and whether statistics are kept per account.
use maapetit_storage::read_json;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::Path;

/// The key of what was recorded before any game account was known.
pub(super) const DEFAULT_KEY: &str = "default";

pub(super) fn account_uid(key: &str) -> Option<&str> {
    key.strip_prefix("CN:")
        .filter(|uid| !uid.is_empty() && uid.len() <= 32 && uid.bytes().all(|c| c.is_ascii_digit()))
}

pub(super) fn valid_account_key(key: &str) -> bool {
    account_uid(key).is_some()
}

/// A key the client sent: an account's or the default one, nothing else.
pub(super) fn parse_key(key: &str) -> Result<String, String> {
    if key != DEFAULT_KEY && !valid_account_key(key) {
        return Err("账号 UID 无效。".into());
    }
    Ok(key.to_string())
}

/// Legacy cuisine and redemption records can also contain a bare UID.
pub(super) fn normalize_account_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == DEFAULT_KEY {
        return DEFAULT_KEY.to_string();
    }
    if valid_account_key(trimmed) {
        return trimmed.to_string();
    }
    if (6..=32).contains(&trimmed.len()) && trimmed.bytes().all(|c| c.is_ascii_digit()) {
        return format!("CN:{trimmed}");
    }
    DEFAULT_KEY.to_string()
}

/// The account in use: the one the account index names, else the current UID in
/// `account_state.json`. A file that does not read names nobody.
pub(super) fn active_key(root: &Path) -> Option<String> {
    let named = |file: &str, field: &str| {
        let value = read_json(&root.join(file)).ok().flatten()?;
        let key = normalize_account_key(value[field].as_str()?);
        valid_account_key(&key).then_some(key)
    };
    named("config/accounts/index.json", "active_game_account")
        .or_else(|| named("config/account_state.json", "current_uid"))
}

/// The accounts with a file in `dir`, the `CN` folder of one kind of record.
pub(super) fn uid_files(dir: &Path) -> BTreeSet<String> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|v| v.to_str()) != Some("json") {
                return None;
            }
            let key = format!("CN:{}", path.file_stem()?.to_str()?);
            valid_account_key(&key).then_some(key)
        })
        .collect()
}

/// The folders whose accounts the cooking record and the backpack are opened for.
const COOKING_FOLDERS: [&str; 3] = ["accounts", "cuisine", "backpack"];

fn accounts_in(root: &Path, folders: &[&str]) -> BTreeSet<String> {
    folders
        .iter()
        .flat_map(|folder| uid_files(&root.join("config").join(folder).join("CN")))
        .collect()
}

/// The accounts something is recorded for in one of these folders. The agent counts the same ones
/// (`cuisine_record.py`).
pub(super) fn known_accounts(root: &Path) -> BTreeSet<String> {
    let mut known = accounts_in(root, &COOKING_FOLDERS);
    known.extend(accounts_in(root, &["neighbors"]));
    known
}

/// Whether there is a cooking record or a backpack that was made without an account.
pub(super) fn default_cooking_record(root: &Path) -> bool {
    let file = |folder: &str| root.join("config").join(folder).join("default.json");
    file("cuisine").is_file() || file("backpack").is_file()
}

/// The account the player uses: the active one, or the only one there is. `None` before any is
/// known, and when several are and none is active.
pub(super) fn certain_key(root: &Path) -> Option<String> {
    active_key(root).or_else(|| {
        let mut known = known_accounts(root).into_iter();
        known.next().filter(|_| known.next().is_none())
    })
}

/// The account a request for the cooking record or the backpack is about, and the active one. A
/// request that names none is about the active account, or the first one with such a record. An
/// account that only other records know comes after a default record: no account takes that over, so
/// it would seem gone.
pub(super) fn select_key(
    root: &Path,
    requested: Option<&str>,
) -> Result<(String, Option<String>), String> {
    let active = active_key(root);
    let selected = match requested.map(str::trim).filter(|key| !key.is_empty()) {
        Some(key) => parse_key(key)?,
        None => active
            .clone()
            .or_else(|| accounts_in(root, &COOKING_FOLDERS).pop_first())
            .or_else(|| known_accounts(root).pop_first().filter(|_| !default_cooking_record(root)))
            .unwrap_or_else(|| DEFAULT_KEY.to_string()),
    };
    Ok((selected, active))
}

/// The accounts a client can switch between: the active one first, then the other known ones, then
/// what was recorded without an account, if there is such a record or nothing else. The selected one
/// is always listed; it may have no file yet.
pub(super) fn listed_accounts(root: &Path, selected: &str, default_record: bool) -> Vec<Value> {
    let active = active_key(root);
    let mut keys: Vec<String> = active.iter().cloned().collect();
    keys.extend(known_accounts(root).into_iter().filter(|key| Some(key) != active.as_ref()));
    if keys.is_empty() || default_record {
        keys.push(DEFAULT_KEY.to_string());
    }
    if !keys.iter().any(|key| key == selected) {
        keys.push(selected.to_string());
    }
    keys.iter()
        .map(|key| json!({ "key": key, "uid": account_uid(key), "is_active": Some(key) == active.as_ref() }))
        .collect()
}

pub(super) fn multi_account_stats_enabled_in(root: &Path) -> bool {
    read_multi_account_stats(root).unwrap_or(true)
}

pub(super) fn read_multi_account_stats(root: &Path) -> Result<bool, String> {
    let cfg_path = root.join("config/mxu-MaaPetit.json");
    let doc = read_json(&cfg_path)?.unwrap_or_default();
    Ok(doc.get("settings")
        .and_then(|s| s.get("multiAccountStats"))
        .and_then(Value::as_bool)
        .unwrap_or(true))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::make_temp_root;

    #[test]
    fn the_client_chooses_the_account_the_agent_does() {
        // `tests/test_account_choice.py` reads the same cases.
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../../tests/fixtures/account_choice.json"
        ))
        .unwrap();
        for case in cases {
            let root = make_temp_root("choice");
            let write = |name: &str, text: &str| {
                let path = root.join("config").join(name);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, text).unwrap();
            };
            for name in case["files"].as_array().unwrap() {
                write(&format!("{}.json", name.as_str().unwrap()), "{}");
            }
            if let Some(uid) = case.get("current_uid") {
                write("account_state.json", &json!({ "current_uid": uid }).to_string());
            }
            let certain = case["certain"].as_str().filter(|key| *key != DEFAULT_KEY);
            assert_eq!(select_key(&root, None).unwrap().0, case["opened"], "{}", case["about"]);
            assert_eq!(certain_key(&root).as_deref(), certain, "{}", case["about"]);
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn multi_account_stats_enabled_defaults_true_and_honors_false() {
        let root = make_temp_root("toggle");
        assert!(multi_account_stats_enabled_in(&root));

        let cfg_dir = root.join("config");
        std::fs::create_dir_all(&cfg_dir).unwrap();
        let cfg_path = cfg_dir.join("mxu-MaaPetit.json");

        std::fs::write(&cfg_path, r#"{"settings":{}}"#).unwrap();
        assert!(multi_account_stats_enabled_in(&root));

        std::fs::write(&cfg_path, r#"{"settings":{"multiAccountStats":true}}"#).unwrap();
        assert!(multi_account_stats_enabled_in(&root));

        std::fs::write(&cfg_path, r#"{"settings":{"multiAccountStats":false}}"#).unwrap();
        assert!(!multi_account_stats_enabled_in(&root));

        let _ = std::fs::remove_dir_all(&root);
    }
}
