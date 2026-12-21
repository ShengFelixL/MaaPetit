//! Tasks merged into another one. Saved flows follow when the file is read, so the desktop,
//! browsers (which only see declared options) and scheduled runs all work with current names.
use serde_json::{json, Map, Value};

const OLD_AUTO_COOK: &str = "auto_cook_next";

pub(crate) fn migrate(config: &mut Value) {
    for scope in ["instances", "recentlyClosed"] {
        let flows = config.get_mut(scope).and_then(Value::as_array_mut);
        for flow in flows.into_iter().flatten() {
            let tasks = flow.get_mut("tasks").and_then(Value::as_array_mut);
            for task in tasks.into_iter().flatten().filter_map(Value::as_object_mut) {
                merge_auto_cook(task);
            }
        }
    }
}

/// The experimental refactored Auto-Cooking became Auto-Cooking itself. Its options keep their
/// values under the published prefix; its own portion count (0 meant no limit) is now one way to
/// set the cooking limit. Shared flows are read by the client, which does the same
/// (`client/src/utils/autoCookMigration.ts`).
fn merge_auto_cook(task: &mut Map<String, Value>) {
    if task.get("taskName").and_then(Value::as_str) != Some(OLD_AUTO_COOK) {
        return;
    }
    task.insert("taskName".into(), json!("auto_cook"));
    let Some(options) = task.get_mut("optionValues").and_then(Value::as_object_mut) else {
        return;
    };
    let mut renamed: Map<String, Value> = std::mem::take(options)
        .into_iter()
        .map(|(key, value)| match key.strip_prefix("AutoCookNext_") {
            Some(name) => (format!("AutoCook_{name}"), value),
            None => (key, value),
        })
        .collect();
    let portions = &renamed
        .get("AutoCook_SelectedPortions")
        .map_or(Value::Null, |option| option["values"]["portions"].clone());
    if portions
        .as_str()
        .and_then(|text| text.trim().parse::<u32>().ok())
        .is_some_and(|count| count > 0)
    {
        renamed.insert(
            "AutoCook_MaxRounds".into(),
            json!({"type": "select", "caseName": "portions"}),
        );
    } else {
        renamed.remove("AutoCook_SelectedPortions");
    }
    *options = renamed;
}

#[cfg(test)]
mod tests {
    use crate::AppConfigState;
    use serde_json::{json, Value};

    fn select(case: &str) -> Value {
        json!({"type": "select", "caseName": case})
    }

    #[test]
    fn a_saved_flow_of_the_experimental_task_keeps_its_settings_everywhere() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..");
        let data = std::env::temp_dir().join(format!("maapetit-renamed-{}", std::process::id()));
        let file = data.join("config/mxu-MaaPetit.json");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let plan = r#"[{"recipe":"时鱼汤","portions":8}]"#;
        let old = json!({"version": "1.0", "settings": {}, "instances": [{"id": "i", "name": "做菜", "tasks": [
            {"id": "plan", "taskName": "auto_cook_next", "customName": "晚饭", "enabled": true, "optionValues": {
                "AutoCookNext_Scope": select("plan"),
                "AutoCookNext_Plan": {"type": "input", "values": {"plan": plan}},
                "AutoCookNext_MaxQuality": select("purple"),
                "AutoCookNext_SelectedPortions": {"type": "input", "values": {"portions": "0"}}}},
            {"id": "seven", "taskName": "auto_cook_next", "enabled": true, "optionValues": {
                "AutoCookNext_SelectedPortions": {"type": "input", "values": {"portions": "7"}}}},
            {"id": "rounds", "taskName": "auto_cook", "enabled": true, "optionValues": {
                "AutoCook_MaxRounds": select("custom"),
                "AutoCook_CustomRounds": {"type": "input", "values": {"rounds": "37"}}}}]}],
            "recentlyClosed": [{"id": "c", "name": "旧的", "tasks": [{"id": "x", "taskName": "auto_cook_next"}]}]});
        std::fs::write(&file, old.to_string()).unwrap();

        let store = AppConfigState::acquire(&root, &data).unwrap();
        let saved = store.snapshot().value.clone();
        let tasks = &saved["instances"][0]["tasks"];
        assert_eq!(tasks[0]["taskName"], "auto_cook");
        assert_eq!(tasks[0]["customName"], "晚饭");
        assert_eq!(
            tasks[0]["optionValues"],
            json!({"AutoCook_Scope": select("plan"), "AutoCook_MaxQuality": select("purple"),
                "AutoCook_Plan": {"type": "input", "values": {"plan": plan}}})
        );
        assert_eq!(tasks[1]["optionValues"]["AutoCook_MaxRounds"], select("portions"));
        assert_eq!(
            tasks[1]["optionValues"]["AutoCook_SelectedPortions"]["values"]["portions"],
            "7"
        );
        assert_eq!(tasks[2], old["instances"][0]["tasks"][2]); // the published task stays as saved
        assert_eq!(saved["recentlyClosed"][0]["tasks"][0]["taskName"], "auto_cook");
        // A browser sees declared options only: the plan must be there under its new name.
        let view = store.web_config();
        let seen = &view["config"]["instances"][0]["tasks"][0];
        assert_eq!(seen["optionValues"]["AutoCook_Scope"]["caseName"], "plan");
        assert_eq!(seen["optionValues"]["AutoCook_Plan"]["values"]["plan"], plan);
        drop(store);
        // Written back, so the next start reads the current names.
        let written = std::fs::read_to_string(&file).unwrap();
        assert!(!written.contains("auto_cook_next") && !written.contains("AutoCookNext_"));
        std::fs::remove_dir_all(data).unwrap();
    }
}
