//! Apply the shared small UID mask to native MaaFramework error screenshots.
use std::io::Cursor;

use image::{DynamicImage, ImageFormat, Rgba};
use serde::Deserialize;

mod geometry;

#[derive(Deserialize)]
struct Policy {
    reference_size: [u32; 2],
    uid_roi: [u32; 4],
    /// The desktop cover: only the UID text, its top clear of the key hints just above it.
    cover_roi: [u32; 4],
}

fn policy() -> Result<&'static Policy, String> {
    static POLICY: std::sync::LazyLock<Result<Policy, String>> = std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!(
            "../../../../../resource/data/diagnostic_images.json"
        ))
        .map_err(|error| error.to_string())
    });
    POLICY.as_ref().map_err(Clone::clone)
}

/// Physical client pixels of the UID in diagnostic redaction.
pub fn uid_mask_bounds(width: u32, height: u32) -> Result<[u32; 4], String> {
    let policy = policy()?;
    Ok(geometry::uid_bounds(
        width,
        height,
        policy.reference_size,
        policy.uid_roi,
    ))
}

/// Physical client pixels the desktop cover takes: the UID text, smaller than the redaction
/// box so its top edge stays clear of the key hints above it.
pub fn uid_cover_bounds(width: u32, height: u32) -> Result<[u32; 4], String> {
    let policy = policy()?;
    Ok(geometry::uid_bounds(
        width,
        height,
        policy.reference_size,
        policy.cover_roi,
    ))
}

pub fn sanitize_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut image = image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .map_err(|error| error.to_string())?
        .to_rgba8();
    let (width, height) = image.dimensions();
    // The native path has no full-frame flag. Skip images outside game frame bounds.
    if !geometry::is_game_frame(width, height) {
        return Ok(bytes.to_vec());
    }
    let [left, top, right, bottom] = uid_mask_bounds(width, height)?;
    for py in top..bottom {
        for px in left..right {
            image.put_pixel(px, py, Rgba([0, 0, 0, 255]));
        }
    }
    let mut encoded = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(image)
        .write_to(&mut encoded, ImageFormat::Png)
        .map_err(|error| error.to_string())?;
    Ok(encoded.into_inner())
}

#[cfg(test)]
mod cover_tests {
    use super::*;

    #[test]
    fn the_desktop_cover_holds_the_uid_text_inside_the_redaction_box() {
        // At 720p the UID reads at about x 1144..1245, y 702..718; the key hints end above 700.
        assert_eq!(uid_cover_bounds(1280, 720).unwrap(), [1140, 701, 1258, 720]);
        for (width, height) in [(1280, 720), (1920, 1080), (1920, 1200), (2560, 1440)] {
            let [left, top, right, bottom] = uid_cover_bounds(width, height).unwrap();
            let [mask_left, mask_top, mask_right, mask_bottom] =
                uid_mask_bounds(width, height).unwrap();
            assert!(left >= mask_left && right <= mask_right && bottom <= mask_bottom);
            assert!(
                top > mask_top,
                "{width}x{height}: the cover's top stays below the box's"
            );
        }
    }
}
