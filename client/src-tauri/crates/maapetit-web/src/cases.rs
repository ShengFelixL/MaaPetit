//! What the pages ask the host for, and what it answers: one case for each task and each record
//! (`tests/fixtures/{tasks,records}`), asked of the real routes on an empty data folder.
//!
//! The client plays its pages against the same cases (`taskCases.test.ts`, `recordCases.test.ts`),
//! and the agent writes the same reports (`tests/test_task_cases.py`). Where the host is right and
//! a case is not, change the case: their tests then name what has to follow there.
use axum::body::{to_bytes, Body};
use maapetit_account::AccountRecord;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use tower::ServiceExt;

use super::*;

/// The desktop answers the same questions by command. It needs a window to run, so it is read.
const REGISTERED: &str = include_str!("../../../src/commands/mod.rs");
const COMMANDS: &str = include_str!("../../../src/commands/core_bridge.rs");
const EMITTED: &str = include_str!("../../../src/lib.rs");

fn cases(folder: &str) -> Vec<(String, Value)> {
    let fixtures = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../../tests/fixtures");
    let files = fs::read_dir(Path::new(fixtures).join(folder)).unwrap();
    let read = |path: &Path| {
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        let case = serde_json::from_str(&fs::read_to_string(path).unwrap());
        (name, case.unwrap())
    };
    files.map(|file| read(&file.unwrap().path())).collect()
}

fn host() -> WebState {
    let missing = Path::new("missing");
    WebState {
        restart: Arc::default(),
        sessions: Arc::default(),
        actual_port: DEFAULT_PORT,
        allow_lan_access: false,
        app_config: Arc::new(AppConfigState::open(missing, missing)),
        maa_state: Arc::default(),
        events: Arc::new(EventBus::new(16)),
        aggregator: Arc::new(AggregatorState::new(None).unwrap()),
    }
}

/// The desktop has this command, and a parameter for every argument the pages send with it.
fn check_command(command: &str, args: &Value) {
    let listed = REGISTERED.contains(&format!("core_bridge::{command},"));
    let start = COMMANDS.find(&format!("fn {command}(")).filter(|_| listed);
    let declared = &COMMANDS[start.unwrap_or_else(|| panic!("no command {command}"))..];
    let parameters = &declared[..declared.find("->").unwrap()];
    for name in args.as_object().unwrap().keys() {
        let mut parameter = String::new();
        for letter in name.chars() {
            if letter.is_uppercase() {
                parameter.push('_');
            }
            parameter.extend(letter.to_lowercase());
        }
        let mut words = parameters.split(|letter: char| letter != '_' && !letter.is_alphanumeric());
        assert!(
            words.any(|word| word == parameter),
            "{command} does not take {name}"
        );
    }
}

/// What a page in a browser gets.
async fn ask(host: &WebState, request: &str, args: &Value) -> Value {
    let (method, path) = request.split_once(' ').unwrap();
    let sent = if method == "POST" {
        args.to_string()
    } else {
        String::new()
    };
    let asked = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json")
        .body(Body::from(sent))
        .unwrap();
    let answer = business_routes()
        .with_state(host.clone())
        .oneshot(asked)
        .await
        .unwrap();
    let status = answer.status();
    let body = to_bytes(answer.into_body(), usize::MAX).await.unwrap();
    assert_eq!(
        status,
        StatusCode::OK,
        "{request}: {}",
        String::from_utf8_lossy(&body)
    );
    serde_json::from_slice(&body).unwrap()
}

/// Without the moments at which something was written, which are others every time.
fn timeless(value: &Value) -> Value {
    match value {
        Value::String(text) if text.len() == 20 && text.ends_with('Z') => json!("now"),
        Value::Array(items) => items.iter().map(timeless).collect(),
        Value::Object(fields) => fields
            .iter()
            .map(|(name, field)| (name.clone(), timeless(field)))
            .collect(),
        other => other.clone(),
    }
}

/// Of a long table (`some_of` has its name) a case shows some entries: the answer without the others.
fn shortened(answer: Value, case: &Value, long: &Value) -> Value {
    let Value::Object(fields) = answer else {
        return answer;
    };
    let is_long = |name: &str| long.as_array().is_some_and(|names| names.contains(&json!(name)));
    let kept = fields.into_iter().map(|(name, field)| {
        let shown = &case[&name];
        let field = match field {
            Value::Object(mut entries) if is_long(&name) => {
                entries.retain(|entry, _| shown.get(entry).is_some());
                Value::Object(entries)
            }
            field => shortened(field, shown, long),
        };
        (name, field)
    });
    Value::Object(kept.collect())
}

/// Ask for everything, one after the other, and compare what comes back, what every client is told
/// and what is stored. `found` is a file that the agent left there in between.
async fn play(home: &Path, name: &str, exchanges: &Value) {
    let host = host();
    for exchange in exchanges.as_array().into_iter().flatten() {
        if let Some(found) = exchange.get("found") {
            write(home, found[0].as_str().unwrap(), &found[1].to_string());
        }
        let mut events = host.events.subscribe();
        for question in exchange["asked"].as_array().unwrap() {
            let (command, request) = (question[0].as_str().unwrap(), question[1].as_str().unwrap());
            check_command(command, &question[2]);
            let answer = ask(&host, request, &question[2]).await;
            let answer = shortened(answer, &exchange["answers"], &exchange["some_of"]);
            assert_eq!(
                timeless(&answer),
                timeless(&exchange["answers"]),
                "{name}: {request}"
            );
        }
        if let Some(tells) = exchange.get("tells") {
            let told: Vec<Value> = std::iter::from_fn(|| events.try_recv().ok())
                .map(|event| serde_json::to_value(event.to_ws_event()).unwrap()["type"].take())
                .collect();
            assert_eq!(&json!(told), tells, "{name}");
            for event in told {
                assert!(
                    EMITTED.contains(&format!("emit({event},")),
                    "the desktop has no {event}"
                );
            }
        }
        if let Some(stored) = exchange.get("stored") {
            let file = fs::read_to_string(home.join(stored[0].as_str().unwrap())).unwrap();
            let content = serde_json::from_str(&file).unwrap();
            assert_eq!(timeless(&content), timeless(&stored[1]), "{name}");
        }
    }
}

fn write(home: &Path, path: &str, content: &str) {
    fs::create_dir_all(home.join(path).parent().unwrap()).unwrap();
    fs::write(home.join(path), content).unwrap();
}

#[tokio::test]
async fn the_pages_get_what_they_are_written_for() {
    let folder = tempfile::tempdir().unwrap();
    let home = folder.path();
    maapetit_storage::set_runtime_dirs(None, Some(home.into()));
    // Nothing is recorded yet. The player is signed in.
    let start = || {
        let _ = fs::remove_dir_all(home.join("config"));
        write(
            home,
            "config/accounts/index.json",
            r#"{ "active_game_account": "CN:500000001" }"#,
        );
    };
    for (name, case) in cases("tasks") {
        for run in case["runs"].as_array().into_iter().flatten() {
            start();
            write(
                home,
                &format!("cache/{}", case["file"].as_str().unwrap()),
                &run["report"].to_string(),
            );
            // The task has ended. The page hears of it once the host has seen to what it found.
            maapetit_account::keep_scan_report(run["report"]["session"].as_str().unwrap(), false);
            let mut report = run["report"].clone();
            if let Some(kept) = run.get("kept") {
                report["kept"] = kept.clone();
            }
            let report = json!([{ "asked": [case["read"]], "answers": report }]);
            play(home, &name, &report).await;
            play(home, &name, &run["host"]).await;
        }
    }
    let records = cases("records");
    for (name, exchanges) in &records {
        start();
        play(home, name, exchanges).await;
    }
    for record in AccountRecord::ALL.iter().map(|record| record.name()) {
        let case = records.iter().find(|(name, _)| name == record);
        let (_, exchanges) = case.unwrap_or_else(|| panic!("tests/fixtures/records has no {record}.json"));
        // A release keeps this file as one that players have from then on (`scripts/saved_files.py`).
        let stored = exchanges.as_array().unwrap().iter().any(|exchange| exchange.get("stored").is_some());
        assert!(stored, "{record}.json does not say what is `stored` in the end");
    }
}
