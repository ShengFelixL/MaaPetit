//! Records kept in one file per account: `config/<folder>/CN/<uid>.json`, or
//! `config/<folder>/default.json` before any game account is known.
use std::fs::File;
use std::path::{Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use serde_json::Value;

use super::account_rules::{
    certain_key, known_accounts, listed_accounts, parse_key, uid_files, DEFAULT_KEY,
};
use super::lock::lock_file;
use maapetit_storage::{read_json, write_atomic};

/// The time a change is recorded with.
pub(crate) fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// The file of one account in `dir`.
pub(crate) fn account_path(dir: &Path, key: &str) -> PathBuf {
    match key.strip_prefix("CN:") {
        Some(uid) => dir.join("CN").join(format!("{uid}.json")),
        None => dir.join("default.json"),
    }
}

/// One kind of record. The first account with such a record takes over what was recorded without
/// one, as soon as its record is read or changed (`takes_over`).
pub(crate) struct AccountFiles {
    pub folder: &'static str,
    /// What the record is called in an error.
    pub label: &'static str,
}

impl AccountFiles {
    fn dir(&self, root: &Path) -> PathBuf {
        root.join("config").join(self.folder)
    }

    pub(crate) fn path(&self, root: &Path, key: &str) -> PathBuf {
        account_path(&self.dir(root), key)
    }

    fn create_dir(&self, path: &Path) -> Result<(), String> {
        let Some(dir) = path.parent() else {
            return Ok(());
        };
        std::fs::create_dir_all(dir).map_err(|_| format!("无法创建{}目录。", self.label))
    }

    /// Hold `store.lock` in the folder (creating it) until the returned file is dropped.
    pub(crate) fn lock(&self, root: &Path) -> Result<File, String> {
        let path = self.dir(root).join("store.lock");
        self.create_dir(&path)?;
        lock_file(&path, self.label)
    }

    /// The account the client shows: the one it asks for, else the one the player certainly uses.
    /// When several are known and none is active, the record made without one goes on being shown;
    /// without such a record, the first account that has one.
    pub(crate) fn shown_key(&self, root: &Path, requested: Option<&str>) -> Result<String, String> {
        if let Some(key) = requested.map(str::trim).filter(|key| !key.is_empty()) {
            let key = self.changed_key(root, key)?;
            // Only what is on the list can be asked for: showing an account can give it the default
            // record, and a request does not prove that there is such an account.
            let listed = || certain_key(root).as_ref() == Some(&key) || known_accounts(root).contains(&key);
            if key == DEFAULT_KEY || listed() {
                return Ok(key);
            }
        }
        let recorded = |key: &str| self.path(root, key).exists();
        Ok(certain_key(root)
            .or_else(|| {
                let mut known = known_accounts(root).into_iter();
                known.find(|key| !recorded(DEFAULT_KEY) && recorded(key))
            })
            .unwrap_or_else(|| DEFAULT_KEY.to_string()))
    }

    /// The accounts the client can ask for.
    pub(crate) fn accounts(&self, root: &Path, shown: &str) -> Vec<Value> {
        listed_accounts(root, shown, self.path(root, DEFAULT_KEY).exists())
    }

    /// Whether `key` takes over what was recorded without an account: nobody has a record of this
    /// kind yet, and nothing points to another account it could be from. A scan has read its account
    /// from the game before anything else knows it. What cannot be told apart later, because two
    /// accounts were known by then, stays a record of its own.
    fn takes_over(&self, root: &Path, key: &str) -> bool {
        let nobody_else = || match certain_key(root) {
            Some(account) => account == key,
            None => known_accounts(root).is_empty(),
        };
        key != DEFAULT_KEY && uid_files(&self.dir(root).join("CN")).is_empty() && nobody_else()
    }

    /// The account a change made for `key` belongs to. One of the default record can arrive after an
    /// account took that over, or when one is about to: it goes to that account.
    pub(crate) fn changed_key(&self, root: &Path, key: &str) -> Result<String, String> {
        let key = parse_key(key)?;
        let left = self.path(root, DEFAULT_KEY).exists();
        let account = certain_key(root).filter(|account| {
            key == DEFAULT_KEY && (!left || self.takes_over(root, account))
        });
        Ok(account.unwrap_or(key))
    }

    /// The record in a file, or `None` without one. A file that `parse` does not read is refused
    /// as a whole: the next change would otherwise drop what was left out.
    fn read<T>(
        &self,
        path: &Path,
        parse: impl Fn(&Value) -> Option<T>,
    ) -> Result<Option<T>, String> {
        let Some(value) = read_json(path)? else {
            return Ok(None);
        };
        parse(&value)
            .map(Some)
            .ok_or_else(|| format!("{}文件格式无效。", self.label))
    }

    /// The account's record, which can be the default one it takes over: the file is moved in one
    /// step, so no other account can have it as well, and when that fails nothing has changed. The
    /// caller holds the lock.
    pub(crate) fn load<T>(
        &self,
        root: &Path,
        key: &str,
        parse: impl Fn(&Value) -> Option<T>,
    ) -> Result<Option<T>, String> {
        let path = self.path(root, key);
        let own = self.read(&path, &parse)?;
        if own.is_some() || !self.takes_over(root, key) {
            return Ok(own);
        }
        let default = self.path(root, DEFAULT_KEY);
        let Some(left) = self.read(&default, &parse)? else {
            return Ok(None);
        };
        self.create_dir(&path)?;
        std::fs::rename(&default, &path)
            .map_err(|_| format!("无法把{}转到当前账号。", self.label))?;
        Ok(Some(left))
    }

    /// Replace the account's file. The caller holds the lock.
    pub(crate) fn save(&self, root: &Path, key: &str, file: &Value) -> Result<(), String> {
        let path = self.path(root, key);
        self.create_dir(&path)?;
        let bytes =
            serde_json::to_vec_pretty(file).map_err(|_| format!("{}编码失败。", self.label))?;
        write_atomic(&path, bytes).map_err(|_| format!("无法保存{}。", self.label))
    }
}
