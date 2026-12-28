//! Which records there are, in which file each is, and whose it is: `config/<folder>/CN/<uid>.json`, or
//! `config/<folder>/default.json` before any game account is known.
//!
//! A client asks for the record of an account, or of nobody in particular: then it gets that of the account in use, which is the
//! same one whatever record it asks for (`account_in_use`). So the pages show the things of one player, and not the wishes of one
//! beside the backpack of another. What becomes of a record that was made before any account was known is not the same for all
//! (`AccountFiles::taken_over`). Reading can move a file (`open`), and one record can say something of another one, so it needs the
//! lock like a change.
use std::collections::BTreeSet;
use std::fs::File;
use std::path::{Path, PathBuf};

use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};

use super::account_rules::{account_uid, accounts_in, active_key, parse_key, uid_files, DEFAULT_KEY};
use super::entries::{Entries, Form};
use super::lock::lock_file;
use maapetit_storage::{get_app_data_dir, read_json, write_atomic};

/// Read or change records off the async threads: waiting for a lock or the disk may take a while.
/// `work` gets the folder that `config` is in.
pub(crate) async fn with_data_dir<T: Send + 'static>(
    work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let root = get_app_data_dir()?;
    tokio::task::spawn_blocking(move || work(&root))
        .await
        .map_err(|error| error.to_string())?
}

/// The time a change is recorded with.
pub(crate) fn now() -> String {
    stamp(Utc::now())
}

/// A time as the records write it.
pub(crate) fn stamp(at: impl Into<DateTime<Utc>>) -> String {
    at.into().to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// Whether something was changed while a look was under way, from `since` until it is saved. The times are told in seconds: of a change in
/// the second in which the look began nobody knows whether it came before, and it counts as one that came after.
pub(crate) fn during(changed: &str, since: &str, until: &str) -> bool {
    since <= changed && changed <= until
}

/// As long as this is kept, nobody else writes the records it was taken for: not another client, not the agent.
/// Whatever writes them asks for it, so a change that forgot the lock, or let go of it, does not compile.
pub(crate) struct LockedFiles<'a> {
    pub root: &'a Path,
    lock: &'static str,
    _file: File,
}

/// One kind of record: where it is kept, and whose it is.
pub(crate) struct AccountFiles {
    folder: &'static str,
    /// The only file, of a record that all accounts have together. `None`: each account has one.
    for_all: Option<&'static str>,
    /// The folder whose `store.lock` guards them: their own, or that of the records they are changed together with.
    lock: &'static str,
    /// What the record is called in an error.
    label: &'static str,
    /// The error for a file that holds something else, or a format of a later version.
    pub invalid: &'static str,
    /// The first account with such a record takes over the one that was made before any account was known, as soon as its own is
    /// read or changed. As long as nobody can say whose that would be, none is guessed.
    ///
    /// Else it stays a record of its own, which can be opened and changed like that of an account.
    taken_over: bool,
    /// An account with a file here is known by that alone: it can be chosen, and when there are several, nobody can say who plays
    /// as long as none is active. The agent has a list of the same folders (`RECORDS` in `current_account.py`), and
    /// `tests/fixtures/account_choice.json` a case for each, which both are held to.
    makes_known: bool,
}

/// The table of all records. Nobody else can make an `AccountFiles`, so what goes through all of them (`RECORDS`) misses none.
macro_rules! files {
    ($($(#[$about:meta])* $record:ident: $files:expr,)+) => {
        $($(#[$about])* pub(crate) const $record: AccountFiles = $files;)+
        const RECORDS: &[&AccountFiles] = &[$(&$record,)+];
    };
}

// Where each is kept. What is in one is told in the module of its name.
files! {
    /// Its lock also guards the other two that cooking goes by.
    COOKING: AccountFiles {
        folder: "cuisine",
        for_all: None,
        lock: "cuisine",
        label: "料理记录",
        invalid: "料理记录格式无效。",
        taken_over: false,
        makes_known: true,
    },
    BACKPACK: AccountFiles {
        folder: "backpack",
        for_all: None,
        lock: "cuisine",
        label: "背包记录",
        invalid: "背包记录格式无效。",
        taken_over: false,
        makes_known: true,
    },
    INGREDIENT_GROUPS: AccountFiles {
        folder: "cuisine",
        for_all: Some("ingredient_groups.json"),
        lock: "cuisine",
        label: "食材组",
        invalid: "食材组文件格式无效。",
        taken_over: false,
        makes_known: false,
    },
    MARKS: AccountFiles {
        folder: "marks",
        for_all: None,
        lock: "marks",
        label: "收集标记",
        invalid: "收集标记文件格式无效。",
        taken_over: true,
        makes_known: true,
    },
    NEIGHBORS: AccountFiles {
        folder: "neighbors",
        for_all: None,
        lock: "neighbors",
        label: "友邻记录",
        invalid: "友邻记录文件格式无效。",
        taken_over: true,
        makes_known: true,
    },
    WISHLIST: AccountFiles {
        folder: "wishlist",
        for_all: None,
        lock: "wishlist",
        label: "愿望单",
        invalid: "愿望单文件格式无效。",
        taken_over: true,
        makes_known: false,
    },
}

/// What the tasks have noted of an account they saw in the game (`account_state`) makes it known as well.
const NOTED: &str = "accounts";

/// The folders that make an account known when it has a file there.
fn known_by() -> Vec<&'static str> {
    let records = RECORDS.iter().filter(|files| files.makes_known).map(|files| files.folder);
    records.chain([NOTED]).collect()
}

fn known_accounts(root: &Path) -> BTreeSet<String> {
    accounts_in(root, &known_by())
}

/// The account the player uses: the active one, or the only one there is. `None` before any is
/// known, and when several are and none is active.
pub(super) fn certain_key(root: &Path) -> Option<String> {
    active_key(root).or_else(|| {
        let mut known = known_accounts(root).into_iter();
        known.next().filter(|_| known.next().is_none())
    })
}

/// Whether the game may be another account's than the one that the client goes on with: there are several.
pub(super) fn several_known(root: &Path) -> bool {
    let mut known = known_accounts(root);
    known.extend(active_key(root));
    known.len() > 1
}

/// Whose things the pages show as long as the player has not picked an account: the active one. Where nobody can say who plays, the
/// first one with a cooking record or a backpack counts, for the agent goes on with that one as well (`default_account_key`).
///
/// An account that only other records know comes after those two made without one: no account takes them over, so they would seem
/// gone. The pages show it with them then, for what was taken over is asked for by the same name (`AccountFiles::changed_key`).
pub(super) fn account_in_use(root: &Path) -> String {
    let apart = || RECORDS.iter().copied().filter(|files| !files.taken_over && files.for_all.is_none());
    let folders: Vec<&str> = apart().map(|files| files.folder).chain([NOTED]).collect();
    let left = || apart().any(|files| files.path(root, DEFAULT_KEY).is_file());
    let first = || accounts_in(root, &folders).pop_first().or_else(|| known_accounts(root).pop_first().filter(|_| !left()));
    active_key(root).or_else(first).unwrap_or_else(|| DEFAULT_KEY.to_string())
}

/// Whose cooking record and backpack the pages show beside a record that this account has taken over: its own, but for those made
/// without an account that are shown with it (`account_in_use`).
pub(crate) fn shown_beside(root: &Path, key: &str) -> String {
    let in_use = account_in_use(root);
    let with_it = in_use == DEFAULT_KEY && certain_key(root).as_deref() == Some(key);
    if with_it { in_use } else { key.to_string() }
}

/// The accounts a client can switch between: the active one first, then the other known ones, then
/// what was recorded without an account, if there is such a record or nothing else. The selected one
/// is always listed; it may have no file yet.
fn listed_accounts(root: &Path, selected: &str, default_record: bool) -> Vec<Value> {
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

impl AccountFiles {
    pub(crate) fn dir(&self, root: &Path) -> PathBuf {
        root.join("config").join(self.folder)
    }

    /// The file of one account.
    pub(crate) fn path(&self, root: &Path, key: &str) -> PathBuf {
        let dir = self.dir(root);
        match (self.for_all, key.strip_prefix("CN:")) {
            (Some(file), _) => dir.join(file),
            (None, Some(uid)) => dir.join("CN").join(format!("{uid}.json")),
            (None, None) => dir.join("default.json"),
        }
    }

    fn create_dir(&self, path: &Path) -> Result<(), String> {
        let Some(dir) = path.parent() else {
            return Ok(());
        };
        std::fs::create_dir_all(dir).map_err(|_| format!("无法创建{}目录。", self.label))
    }

    /// Wait until nobody else writes these records, and keep it so until the result is dropped.
    pub(crate) fn lock<'a>(&self, root: &'a Path) -> Result<LockedFiles<'a>, String> {
        let path = root.join("config").join(self.lock).join("store.lock");
        self.create_dir(&path)?;
        Ok(LockedFiles { root, lock: self.lock, _file: lock_file(&path, self.label)? })
    }

    /// What the account's file holds, or `None` without one. A file of another form is refused as a whole, and stays as it is.
    fn stored(&self, root: &Path, key: &str, form: &Form) -> Result<Option<Entries>, String> {
        let Some(file) = read_json(&self.path(root, key))? else {
            return Ok(None);
        };
        Entries::read(form, &file).map(Some).ok_or_else(|| self.invalid.to_string())
    }

    /// A lock on other records says nothing of who else writes these.
    fn guarded_by(&self, locked: &LockedFiles) -> Result<(), String> {
        if locked.lock == self.lock {
            return Ok(());
        }
        Err(format!("{}没有保存：拿到的是「{}」的锁。", self.label, locked.lock))
    }

    /// Replace the account's file.
    pub(crate) fn save(&self, locked: &LockedFiles, key: &str, file: &Value) -> Result<(), String> {
        self.guarded_by(locked)?;
        let path = self.path(locked.root, key);
        self.create_dir(&path)?;
        let bytes =
            serde_json::to_vec_pretty(file).map_err(|_| format!("{}编码失败。", self.label))?;
        write_atomic(&path, bytes).map_err(|_| format!("无法保存{}。", self.label))
    }

    /// Something was recorded before any account was known: here, or in a record that is changed together with this one.
    fn made_without_account(&self, root: &Path) -> bool {
        self.together().any(|files| files.path(root, DEFAULT_KEY).is_file())
    }

    /// The records of an account that one lock guards: whoever opens one sees something of the others.
    fn together(&self) -> impl Iterator<Item = &'static AccountFiles> + '_ {
        RECORDS.iter().copied().filter(|files| files.lock == self.lock && files.for_all.is_none())
    }

    /// The account that the client shows this record for: the one it asks for, else the one in use.
    pub(crate) fn shown_for(&self, root: &Path, requested: Option<&str>) -> Result<String, String> {
        if let Some(key) = requested.map(str::trim).filter(|key| !key.is_empty()) {
            let key = parse_key(key)?;
            // Showing an account can give it the record made without one, and a request does not prove that there is such an
            // account: then only what is on the list can be asked for.
            let listed = || certain_key(root).as_ref() == Some(&key) || known_accounts(root).contains(&key);
            if !self.taken_over || key == DEFAULT_KEY || listed() {
                return Ok(key);
            }
        }
        Ok(account_in_use(root))
    }

    /// Whose file that is.
    pub(crate) fn shown_key(&self, root: &Path, requested: Option<&str>) -> Result<String, String> {
        self.changed_key(root, &self.shown_for(root, requested)?)
    }

    /// The accounts the client can ask for.
    pub(crate) fn accounts(&self, root: &Path, shown: &str) -> Vec<Value> {
        match self.for_all {
            Some(_) => Vec::new(),
            None => listed_accounts(root, shown, self.made_without_account(root)),
        }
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
        self.taken_over && key != DEFAULT_KEY && uid_files(&self.dir(root).join("CN")).is_empty() && nobody_else()
    }

    /// In whose file the record is that is shown or changed for `key`. Where the first account takes over the default record, one of
    /// that can be asked for after it did, or a change of it arrive when it is about to: it is in the file of that account.
    pub(crate) fn changed_key(&self, root: &Path, key: &str) -> Result<String, String> {
        let key = parse_key(key)?;
        if self.for_all.is_some() {
            return Ok(DEFAULT_KEY.to_string());
        }
        let left = self.path(root, DEFAULT_KEY).exists();
        let account = certain_key(root).filter(|account| {
            self.taken_over && key == DEFAULT_KEY && (!left || self.takes_over(root, account))
        });
        Ok(account.unwrap_or(key))
    }

    /// The record of one account, an empty one before anything was recorded. For whoever has the lock already.
    pub(crate) fn read(&self, root: &Path, key: &str, form: &Form) -> Result<Entries, String> {
        Ok(self.stored(root, key, form)?.unwrap_or_default())
    }

    /// The same for the account that a client asks about or changes: it can be the default one that the account takes over. The file is
    /// moved in one step, so no other account can have it as well, and when that fails nothing has changed.
    pub(crate) fn open(&self, locked: &LockedFiles, key: &str, form: &Form) -> Result<Entries, String> {
        let root = locked.root;
        let own = self.stored(root, key, form)?;
        if own.is_some() || !self.takes_over(root, key) {
            return Ok(own.unwrap_or_default());
        }
        let Some(left) = self.stored(root, DEFAULT_KEY, form)? else {
            return Ok(Entries::default());
        };
        self.guarded_by(locked)?;
        let path = self.path(root, key);
        self.create_dir(&path)?;
        std::fs::rename(self.path(root, DEFAULT_KEY), &path)
            .map_err(|_| format!("无法把{}转到当前账号。", self.label))?;
        Ok(left)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::entries::as_it_stands;
    use crate::make_temp_root;

    #[test]
    fn the_client_chooses_the_account_the_agent_does() {
        // `tests/test_account_choice.py` reads the same cases.
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../../tests/fixtures/account_choice.json"
        ))
        .unwrap();
        for folder in known_by() {
            // Without one the agent is not asked about a folder that only the client counts.
            let alone = json!([format!("{folder}/CN/100000001")]);
            assert!(cases.iter().any(|case| case["files"] == alone), "no case with only {folder}");
        }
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
            assert_eq!(account_in_use(&root), case["opened"], "{}", case["about"]);
            assert_eq!(certain_key(&root).as_deref(), certain, "{}", case["about"]);
            assert_eq!(several_known(&root), case["several"] == true, "{}", case["about"]);
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn a_record_is_saved_under_no_lock_but_its_own() {
        const BEDS: AccountFiles = AccountFiles { folder: "beds", for_all: None, lock: "garden", label: "花圃", invalid: "", taken_over: true, makes_known: false };
        const TOOLS: AccountFiles = AccountFiles { folder: "tools", label: "工具", ..BEDS };
        const KITCHEN: AccountFiles = AccountFiles { folder: "kitchen", lock: "kitchen", label: "厨房", ..BEDS };
        let root = make_temp_root("wrong-lock");
        let kitchen = KITCHEN.lock(&root).unwrap();
        assert_eq!(BEDS.save(&kitchen, DEFAULT_KEY, &json!({})).unwrap_err(), "花圃没有保存：拿到的是「kitchen」的锁。");
        assert!(!BEDS.path(&root, DEFAULT_KEY).exists());
        // Two kinds that are changed together have one between them.
        let garden = TOOLS.lock(&root).unwrap();
        assert_eq!(BEDS.save(&garden, DEFAULT_KEY, &json!({ "schema_version": 1 })), Ok(()));
        // To give an account the record that was made without one is a change as well.
        const PLOTS: Form = Form { version: 1, parts: &[], whole: false, from_earlier: |file| file, told: as_it_stands };
        let taken_over = |locked: &LockedFiles| {
            let read = BEDS.open(locked, "CN:1", &PLOTS).map(|_| ());
            (read.is_ok(), BEDS.path(&root, "CN:1").exists())
        };
        assert_eq!([taken_over(&kitchen), taken_over(&garden)], [(false, false), (true, true)]);
        std::fs::remove_dir_all(root).unwrap();
    }
}
