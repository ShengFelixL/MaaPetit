//! Account HTTP endpoints.
use super::*;
use maapetit_account::{ScanReport, ScanReportError};

pub(super) async fn get_account_state() -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_account_state()
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct RedeemCodesQuery {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
    #[serde(rename = "forceRefresh")]
    force_refresh: Option<bool>,
}

#[derive(serde::Deserialize)]
pub(super) struct RedeemCodeStatusPayload {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
    code: String,
    redeemed: bool,
}

pub(super) async fn get_redeem_codes_state(
    Query(query): Query<RedeemCodesQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_redeem_codes_state(
        &maapetit_platform::build_user_agent(),
        query.account_key,
        query.force_refresh,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn set_redeem_code_status(
    State(state): State<WebState>,
    Json(payload): Json<RedeemCodeStatusPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::set_redeem_code_status(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::RedeemCodesChanged);
        },
        payload.account_key,
        payload.code,
        payload.redeemed,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(serde::Deserialize)]
pub(super) struct CuisineRecordQuery {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
}

#[derive(serde::Deserialize)]
pub(super) struct CuisineRecordPayload {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
    patch: serde_json::Value,
}

pub(super) async fn get_cuisine_record(
    Query(query): Query<CuisineRecordQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_cuisine_record(query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn update_cuisine_record(
    State(state): State<WebState>,
    Json(payload): Json<CuisineRecordPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::update_cuisine_record(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::CuisineRecordChanged);
        },
        payload.account_key,
        payload.patch,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub(super) async fn get_backpack(
    Query(query): Query<CuisineRecordQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_backpack(query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct BackpackScanPayload {
    #[serde(rename = "accountKey")]
    account_key: String,
    sections: serde_json::Map<String, serde_json::Value>,
    ingredients: Option<serde_json::Value>,
}

#[derive(serde::Deserialize)]
pub(super) struct BackpackEditPayload {
    #[serde(rename = "accountKey")]
    account_key: String,
    changes: serde_json::Map<String, serde_json::Value>,
}

pub(super) async fn edit_backpack(
    State(state): State<WebState>,
    Json(payload): Json<BackpackEditPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::edit_backpack(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::CuisineRecordChanged);
        },
        payload.account_key,
        payload.changes,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub(super) async fn save_backpack_scan(
    State(state): State<WebState>,
    Json(payload): Json<BackpackScanPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::save_backpack_scan(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::CuisineRecordChanged);
        },
        payload.account_key,
        payload.sections,
        payload.ingredients,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(serde::Deserialize)]
pub(super) struct IngredientGroupsPayload {
    groups: serde_json::Map<String, serde_json::Value>,
}

pub(super) async fn get_ingredient_groups()
-> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_ingredient_groups()
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn update_ingredient_groups(
    State(state): State<WebState>,
    Json(payload): Json<IngredientGroupsPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::update_ingredient_groups(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::CuisineRecordChanged);
        },
        payload.groups,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(serde::Deserialize)]
pub(super) struct AccountRecordQuery {
    record: maapetit_account::AccountRecord,
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
}

pub(super) async fn get_account_record(
    Query(query): Query<AccountRecordQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_account_record(query.record, query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct AccountRecordChanges {
    record: maapetit_account::AccountRecord,
    #[serde(rename = "accountKey")]
    account_key: String,
    changes: serde_json::Map<String, serde_json::Value>,
}

pub(super) async fn update_account_record(
    State(state): State<WebState>,
    Json(payload): Json<AccountRecordChanges>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::update_account_record(
        |backpack_changed| {
            state
                .events
                .emit(maapetit_maa::CoreEvent::AccountRecordChanged);
            if backpack_changed {
                state
                    .events
                    .emit(maapetit_maa::CoreEvent::CuisineRecordChanged);
            }
        },
        payload.record,
        payload.account_key,
        payload.changes,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(serde::Deserialize)]
pub(super) struct WishlistPayload {
    #[serde(rename = "accountKey")]
    account_key: String,
    changes: serde_json::Map<String, serde_json::Value>,
}

pub(super) async fn get_wishlist()
-> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_wishlist()
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn update_wishlist(
    State(state): State<WebState>,
    Json(payload): Json<WishlistPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::update_wishlist(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::WishlistChanged);
        },
        payload.account_key,
        payload.changes,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[derive(serde::Deserialize)]
pub(super) struct FishingStatsQuery {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
}

pub(super) async fn get_fertilizer_timer(
    State(state): State<WebState>,
) -> Result<Json<Option<maapetit_app::fertilizer::TimerView>>, (StatusCode, String)> {
    maapetit_app::fertilizer::get(&state.app_config)
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct ClearTimer {
    id: String,
}

pub(super) async fn clear_fertilizer_timer(
    State(state): State<WebState>,
    Json(request): Json<ClearTimer>,
) -> Result<Json<()>, (StatusCode, String)> {
    maapetit_app::fertilizer::clear(&state.app_config, &state.events, &request.id)
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

pub(super) async fn get_fishing_stats(
    Query(query): Query<FishingStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_fishing_stats(query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct FlickReset {
    mode: String,
    confirmed: bool,
}

pub(super) async fn reset_flick_calibration(
    State(state): State<WebState>,
    Json(request): Json<FlickReset>,
) -> Result<Json<usize>, (StatusCode, String)> {
    maapetit_maa::reset_flick_calibration(&state.maa_state, &request.mode, request.confirmed)
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub(super) async fn reset_cast_aim_calibration(
    State(state): State<WebState>,
    Json(request): Json<FlickReset>,
) -> Result<Json<usize>, (StatusCode, String)> {
    maapetit_maa::reset_cast_aim_calibration(&state.maa_state, &request.mode, request.confirmed)
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub(super) async fn clear_fishing_stats(
    State(state): State<WebState>,
    Query(query): Query<FishingStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::clear_fishing_stats(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::FishingStatsChanged);
        },
        query.account_key,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct HarvestStatsQuery {
    #[serde(rename = "accountKey")]
    account_key: Option<String>,
    kind: Option<String>,
}

pub(super) async fn get_harvest_stats(
    Query(query): Query<HarvestStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::get_harvest_stats(query.account_key)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct ScanReportQuery {
    report: ScanReport,
    session: String,
}

#[derive(serde::Deserialize)]
pub(super) struct ScanSessionQuery {
    session: String,
}

type ScanReportResponse = Result<Json<Option<serde_json::Value>>, (StatusCode, String)>;

fn scan_report_error(error: ScanReportError) -> (StatusCode, String) {
    let status = match error {
        ScanReportError::InvalidSession => StatusCode::BAD_REQUEST,
        ScanReportError::Io(_) | ScanReportError::InvalidData(_) => {
            StatusCode::INTERNAL_SERVER_ERROR
        }
    };
    (status, error.to_string())
}

async fn scan_report(report: ScanReport, session: String) -> ScanReportResponse {
    maapetit_account::read_scan_report(report, session)
        .await
        .map(Json)
        .map_err(scan_report_error)
}

pub(super) async fn read_scan_report(Query(query): Query<ScanReportQuery>) -> ScanReportResponse {
    scan_report(query.report, query.session).await
}

// 早先发布过的名字，读的是同一份报告；新的报告不再另起

pub(super) async fn read_album_sync(Query(query): Query<ScanSessionQuery>) -> ScanReportResponse {
    scan_report(ScanReport::AlbumSync, query.session).await
}

pub(super) async fn read_bag_scan(Query(query): Query<ScanSessionQuery>) -> ScanReportResponse {
    scan_report(ScanReport::BagScan, query.session).await
}

pub(super) async fn clear_harvest_stats(
    State(state): State<WebState>,
    Query(query): Query<HarvestStatsQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::clear_harvest_stats(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::HarvestStatsChanged);
        },
        query.account_key,
        query.kind,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

#[derive(serde::Deserialize)]
pub(super) struct DeleteStatsAccountPayload {
    #[serde(rename = "accountKey")]
    account_key: String,
}

pub(super) async fn delete_stats_account(
    State(state): State<WebState>,
    Json(payload): Json<DeleteStatsAccountPayload>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    maapetit_account::delete_stats_account(
        || {
            state
                .events
                .emit(maapetit_maa::CoreEvent::FishingStatsChanged);
            state
                .events
                .emit(maapetit_maa::CoreEvent::HarvestStatsChanged);
        },
        payload.account_key,
    )
    .await
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_scan_report_is_asked_for_by_name_and_nothing_else_can_be() {
        let asked = |query: &str| {
            let uri = format!("/scan-report?{query}").parse().unwrap();
            Query::<ScanReportQuery>::try_from_uri(&uri)
        };
        for report in ["album-sync", "bag-scan", "craft-queue", "neighbor-scan"] {
            // No scan has this session, so it is refused before a file is read.
            let query = asked(&format!("report={report}&session=none")).unwrap();
            let refused = (StatusCode::BAD_REQUEST, "扫描会话无效".to_string());
            assert_eq!(read_scan_report(query).await.unwrap_err(), refused);
        }
        for query in [
            "report=config&session=none",
            "report=..%2Falbum-sync&session=none",
            "session=none",
        ] {
            assert!(asked(query).is_err(), "{query}");
        }
    }

    #[test]
    fn the_record_of_an_account_is_asked_for_by_name() {
        let asked = |query: &str| {
            let uri = format!("/account-record?{query}").parse().unwrap();
            Query::<AccountRecordQuery>::try_from_uri(&uri).map(|query| query.0.account_key)
        };
        assert_eq!(asked("record=neighbors").unwrap(), None);
        let first = "CN:100000001".to_string();
        assert_eq!(asked("record=neighbors&accountKey=CN%3A100000001").unwrap(), Some(first));
        for query in ["record=cuisine", "record=..%2Fneighbors", "accountKey=default"] {
            assert!(asked(query).is_err(), "{query}");
        }
    }
}
