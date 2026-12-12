use base64::{engine::general_purpose::STANDARD, Engine};
use bytes::Bytes;
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Pixels {
    width: u32,
    height: u32,
    rgb: String,
}

pub fn encode(pixels: Pixels) -> Option<Bytes> {
    if !(1..=192).contains(&pixels.width) || !(1..=192).contains(&pixels.height) { return None; }
    let size = (pixels.width * pixels.height * 3) as usize;
    if pixels.rgb.len() != 4 * size.div_ceil(3) { return None; }
    let rgb = STANDARD.decode(pixels.rgb).ok()?;
    if rgb.len() != size { return None; }
    let mut data = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut data, pixels.width, pixels.height);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_color(png::ColorType::Rgb);
        encoder.write_header().ok()?.write_image_data(&rgb).ok()?;
    }
    Some(data.into())
}

pub fn data_uri(preview: Option<&Bytes>) -> Option<String> {
    preview.map(|value| format!("data:image/png;base64,{}", STANDARD.encode(value)))
}
