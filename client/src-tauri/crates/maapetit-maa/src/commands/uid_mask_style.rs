//! How the desktop UID cover looks: a solid colour (black, white or one of the user's), or a
//! mosaic. The mosaic is made only from the colours just outside the cover, so it holds nothing
//! of the UID under it and nothing in a screenshot can bring the digits back.
#![cfg_attr(not(windows), allow(dead_code))]

pub(crate) type Rgb = [u8; 3];

/// The game window, as the Win32 controller in `interface.json` finds it. The cover looks for
/// it by these whenever no task holds the window, so it covers the UID all the time the game
/// is open.
pub(crate) const GAME_CLASS_REGEX: &str = "^(UnityWndClass|UnrealWindow)$";
pub(crate) const GAME_WINDOW_REGEX: &str = r"^\s*(Petit\s*Planet|星布谷地)\s*$";

pub(crate) const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];
/// The colour field's default (`TaskUidMaskColor`), used while it is left empty.
const CUSTOM_DEFAULT: Rgb = [0x80, 0x80, 0x80];
/// A mosaic tile is about a third of the cover's height: three rows over the UID.
const TILE_ROWS: i32 = 3;
/// Share of white laid over the mosaic, for a frosted-glass look.
const FROST: u32 = 18;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CoverStyle {
    Solid(Rgb),
    Mosaic,
}

impl Default for CoverStyle {
    fn default() -> Self {
        Self::Solid(BLACK)
    }
}

/// The style the settings ask for (`TaskUidMaskStyle`, with `TaskUidMaskColor` for a colour of
/// the user's, its default while left empty). Profiles from before the setting, or a colour
/// that does not parse, stay black.
pub(crate) fn cover_style(config: &serde_json::Value) -> CoverStyle {
    let values = &config["globalOptionValues"];
    match values["TaskUidMaskStyle"]["caseName"].as_str() {
        Some("white") => CoverStyle::Solid(WHITE),
        Some("mosaic") => CoverStyle::Mosaic,
        Some("custom") => CoverStyle::Solid(
            match values["TaskUidMaskColor"]["values"]["color"].as_str() {
                None => CUSTOM_DEFAULT,
                Some(text) if text.trim().is_empty() => CUSTOM_DEFAULT,
                Some(text) => parse_color(text).unwrap_or(BLACK),
            },
        ),
        _ => CoverStyle::Solid(BLACK),
    }
}

/// `#RRGGBB` or `#RGB`, the `#` optional, surrounding spaces ignored (the settings page checks
/// the same form before saving).
pub(crate) fn parse_color(text: &str) -> Option<Rgb> {
    let hex = text.trim();
    let hex = hex.strip_prefix('#').unwrap_or(hex);
    if !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let digit = |index: usize| u8::from_str_radix(&hex[index..=index], 16).ok();
    match hex.len() {
        3 => Some([digit(0)? * 17, digit(1)? * 17, digit(2)? * 17]),
        6 => {
            let pair = |index: usize| u8::from_str_radix(&hex[index..index + 2], 16).ok();
            Some([pair(0)?, pair(2)?, pair(4)?])
        }
        _ => None,
    }
}

/// Columns and rows of mosaic tiles for a cover `width` by `height` pixels: square-ish tiles,
/// `TILE_ROWS` of them down.
pub(crate) fn mosaic_grid(width: i32, height: i32) -> (usize, usize) {
    let tile = (height / TILE_ROWS).max(4);
    let columns = (width + tile / 2) / tile;
    (columns.max(1) as usize, TILE_ROWS as usize)
}

/// Tile colours, row by row, from the colours sampled just above the cover (one per column)
/// and just left of it (one per row). A tile near the top edge takes the colour above it, one
/// near the left edge the colour beside it, and the rest blend the two by distance; each tile
/// is nudged a little so the blocks show, and the whole is frosted with a little white.
pub(crate) fn mosaic_tiles(top: &[Rgb], left: &[Rgb], columns: usize, rows: usize) -> Vec<Rgb> {
    let mut tiles = Vec::with_capacity(columns * rows);
    for row in 0..rows {
        for column in 0..columns {
            let above = top.get(column).or(top.last()).copied().unwrap_or(BLACK);
            let beside = left.get(row).or(left.last()).copied().unwrap_or(above);
            // Distances to the two edges, in half tiles from the tile centre.
            let to_left = 2 * column as u32 + 1;
            let to_top = 2 * row as u32 + 1;
            let nudge = [-8i32, 5, -3, 9, -6, 2, 7, -4][(column * 3 + row * 5) % 8];
            let mut tile = BLACK;
            for channel in 0..3 {
                let blend = (u32::from(above[channel]) * to_left
                    + u32::from(beside[channel]) * to_top)
                    / (to_left + to_top);
                let frosted = (blend * (100 - FROST) + 255 * FROST) / 100;
                tile[channel] = (frosted as i32 + nudge).clamp(0, 255) as u8;
            }
            tiles.push(tile);
        }
    }
    tiles
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_game_window_is_found_as_the_controller_finds_it() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../../interface.json");
        let interface: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let win32 = interface["controller"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|controller| controller.get("win32"))
            .unwrap();
        assert_eq!(win32["class_regex"], GAME_CLASS_REGEX);
        assert_eq!(win32["window_regex"], GAME_WINDOW_REGEX);
    }

    #[test]
    fn colours_parse_in_the_forms_the_settings_accept() {
        assert_eq!(parse_color("#1A2b3C"), Some([0x1a, 0x2b, 0x3c]));
        assert_eq!(parse_color("  fff "), Some(WHITE));
        assert_eq!(parse_color("#0f8"), Some([0, 0xff, 0x88]));
        for bad in ["", "#", "#12", "#12345", "#1234567", "red", "#ggg", "＃fff"] {
            assert_eq!(parse_color(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_style_follows_the_settings_and_stays_black_otherwise() {
        let style = |value: serde_json::Value| cover_style(&json!({ "globalOptionValues": value }));
        assert_eq!(cover_style(&json!({})), CoverStyle::Solid(BLACK));
        assert_eq!(
            style(json!({"TaskUidMaskStyle": {"type": "select", "caseName": "white"}})),
            CoverStyle::Solid(WHITE)
        );
        assert_eq!(
            style(json!({"TaskUidMaskStyle": {"type": "select", "caseName": "mosaic"}})),
            CoverStyle::Mosaic
        );
        let custom = |color: &str| {
            style(json!({
                "TaskUidMaskStyle": {"type": "select", "caseName": "custom"},
                "TaskUidMaskColor": {"type": "input", "values": {"color": color}}
            }))
        };
        assert_eq!(custom("#336699"), CoverStyle::Solid([0x33, 0x66, 0x99]));
        assert_eq!(custom("not a colour"), CoverStyle::Solid(BLACK));
        assert_eq!(custom("  "), CoverStyle::Solid(CUSTOM_DEFAULT)); // left empty: the field's default
                                                                     // A colour typed but not chosen does nothing.
        assert_eq!(
            style(json!({"TaskUidMaskColor": {"type": "input", "values": {"color": "#fff"}}})),
            CoverStyle::Solid(BLACK)
        );
    }

    #[test]
    fn the_mosaic_comes_only_from_the_edge_colours() {
        assert_eq!(mosaic_grid(210, 30), (21, 3));
        assert_eq!(mosaic_grid(8, 6), (2, 3)); // tiles never shrink below 4 pixels
        let (columns, rows) = (4, 3);
        let top = vec![[200, 0, 0]; columns];
        let left = vec![[0, 0, 200]; rows];
        let tiles = mosaic_tiles(&top, &left, columns, rows);
        assert_eq!(tiles.len(), columns * rows);
        // Far right on the top row: mostly the colour above; low on the left: mostly beside.
        let top_right = tiles[columns - 1];
        let bottom_left = tiles[(rows - 1) * columns];
        assert!(top_right[0] > 150 && top_right[2] < 100, "{top_right:?}");
        assert!(
            bottom_left[2] > 150 && bottom_left[0] < 100,
            "{bottom_left:?}"
        );
        // The same edges give the same tiles: nothing else goes in.
        assert_eq!(mosaic_tiles(&top, &left, columns, rows), tiles);
        // Missing samples fall back to the last one, never to a panic.
        assert_eq!(
            mosaic_tiles(&top[..1], &[], columns, rows).len(),
            columns * rows
        );
    }
}
