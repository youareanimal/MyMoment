//! Validate the pinned CommunityDragon portrait format before writing to the cache.
//! Only static, non-interlaced, 8-bit RGBA PNGs are served from this optional source.

use flate2::{Crc, Decompress, FlushDecompress, Status};

const MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";
// Source portraits are 2048 × 1860. Bound inflated scanlines independently
// without allocating a decoded bitmap or raising the existing transport cap.
const MAX_SCANLINES: usize = 16 * 1024 * 1024;

pub(super) fn valid(bytes: &[u8]) -> bool {
    bytes.len() <= super::MAX_IMAGE && validate(bytes).is_some()
}

fn validate(bytes: &[u8]) -> Option<()> {
    let (kind, header, mut rest) = chunk(bytes.strip_prefix(MAGIC)?)?;
    if kind != *b"IHDR" || header.len() != 13 || header[8..] != [8, 6, 0, 0, 0] {
        return None;
    }
    let width = u32::from_be_bytes(header[..4].try_into().ok()?) as usize;
    let height = u32::from_be_bytes(header[4..8].try_into().ok()?) as usize;
    let row = width.checked_mul(4)?.checked_add(1)?;
    let size = row.checked_mul(height)?;
    if width == 0 || height == 0 || width > 8192 || height > 8192 || size > MAX_SCANLINES {
        return None;
    }

    let mut inflater = Scanlines {
        stream: Decompress::new(true),
        row,
        size,
        done: false,
    };
    let mut saw_data = false;
    let mut past_data = false;
    let mut palette = false;
    loop {
        let (kind, payload, tail) = chunk(rest)?;
        rest = tail;
        match &kind {
            b"IDAT" if !past_data => {
                saw_data = true;
                inflater.feed(payload, FlushDecompress::None)?;
            }
            b"IEND" if payload.is_empty() && rest.is_empty() && saw_data => {
                inflater.feed(&[], FlushDecompress::Finish)?;
                return (inflater.done && inflater.stream.total_out() == size as u64).then_some(());
            }
            b"PLTE"
                if !palette
                    && !saw_data
                    && (3..=768).contains(&payload.len())
                    && payload.len() % 3 == 0 =>
            {
                palette = true;
            }
            // tRNS is not permitted with an explicit alpha channel. Animated
            // frames are outside the verified portrait format.
            b"tRNS" | b"acTL" | b"fcTL" | b"fdAT" => return None,
            _ if kind[0].is_ascii_uppercase() => return None,
            _ => past_data |= saw_data,
        }
    }
}

// An exact, complete PNG chunk with a checked length, reserved bit and CRC.
fn chunk(bytes: &[u8]) -> Option<([u8; 4], &[u8], &[u8])> {
    let length = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
    let kind: [u8; 4] = bytes.get(4..8)?.try_into().ok()?;
    if !kind.iter().all(u8::is_ascii_alphabetic) || !kind[2].is_ascii_uppercase() {
        return None;
    }
    let end = 8usize.checked_add(length)?;
    let next = end.checked_add(4)?;
    let expected = u32::from_be_bytes(bytes.get(end..next)?.try_into().ok()?);
    let mut crc = Crc::new();
    crc.update(bytes.get(4..end)?);
    if crc.sum() != expected {
        return None;
    }
    Some((kind, bytes.get(8..end)?, bytes.get(next..)?))
}

struct Scanlines {
    stream: Decompress,
    row: usize,
    size: usize,
    done: bool,
}

impl Scanlines {
    fn feed(&mut self, mut input: &[u8], flush: FlushDecompress) -> Option<()> {
        let mut output = [0; 8192];
        loop {
            if self.done {
                return input.is_empty().then_some(());
            }
            if input.is_empty() && flush == FlushDecompress::None {
                return Some(());
            }
            let before_in = self.stream.total_in();
            let before_out = self.stream.total_out();
            let status = self.stream.decompress(input, &mut output, flush).ok()?;
            let consumed = (self.stream.total_in() - before_in) as usize;
            let produced = (self.stream.total_out() - before_out) as usize;
            if self.stream.total_out() > self.size as u64 {
                return None;
            }
            let first_filter = (self.row - before_out as usize % self.row) % self.row;
            if (first_filter..produced)
                .step_by(self.row)
                .any(|index| output[index] > 4)
            {
                return None;
            }
            input = input.get(consumed..)?;
            self.done = status == Status::StreamEnd;
            if !self.done && consumed == 0 && produced == 0 {
                return None; // Incomplete or corrupt zlib stream.
            }
        }
    }
}

#[cfg(test)]
pub(super) const FIXTURE_RGBA: &str =
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c631054322e0700018c00de7e64130e0000000049454e44ae426082";

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::ZlibEncoder, Compression};
    use std::io::Write;

    fn add_chunk(dst: &mut Vec<u8>, kind: &[u8; 4], body: &[u8]) {
        dst.extend((body.len() as u32).to_be_bytes());
        dst.extend(kind);
        dst.extend(body);
        let mut crc = Crc::new();
        crc.update(kind);
        crc.update(body);
        dst.extend(crc.sum().to_be_bytes());
    }

    fn png(data: &[u8], width: u32, split: bool) -> Vec<u8> {
        let mut out = MAGIC.to_vec();
        let mut header = width.to_be_bytes().to_vec();
        header.extend(1u32.to_be_bytes());
        header.extend([8, 6, 0, 0, 0]);
        add_chunk(&mut out, b"IHDR", &header);
        match split {
            true => data
                .chunks(1)
                .for_each(|byte| add_chunk(&mut out, b"IDAT", byte)),
            false => add_chunk(&mut out, b"IDAT", data),
        }
        add_chunk(&mut out, b"IEND", &[]);
        out
    }

    fn compress(bytes: &[u8]) -> Vec<u8> {
        let mut z = ZlibEncoder::new(Vec::new(), Compression::default());
        z.write_all(bytes).unwrap();
        z.finish().unwrap()
    }

    #[test]
    fn accepts_a_decodable_rgba_and_idat_split_across_chunks() {
        assert!(valid(&hex::decode(FIXTURE_RGBA).unwrap()));
        assert!(valid(&png(&compress(&[0, 1, 2, 3, 4]), 1, true)));
        let mut raw = vec![0; 2048 * 4 + 1];
        raw[0] = 4;
        assert!(valid(&png(&compress(&raw), 2048, false)));
    }

    #[test]
    fn rejects_corrupt_images_even_when_the_png_magic_and_ihdr_look_valid() {
        let correct = hex::decode(FIXTURE_RGBA).unwrap();
        for n in 0..correct.len() {
            assert!(
                !valid(&correct[..n]),
                "accepted a truncated prefix of {n} bytes"
            );
        }
        let mut bad_crc = correct.clone();
        bad_crc[43] ^= 1;
        assert!(!valid(&bad_crc));
        let mut trailing = correct;
        trailing.push(0);
        assert!(!valid(&trailing));
        assert!(!valid(&png(&[], 1, false)));
        assert!(!valid(&png(&[1, 2, 3, 4, 5], 1, false))); // Correct PNG CRC, invalid zlib.
        assert!(!valid(&png(&compress(&[5, 1, 2, 3, 4]), 1, false))); // Invalid filter.
        assert!(!valid(&png(&compress(&[0, 1, 2, 3]), 1, false))); // Missing alpha byte.
        assert!(!valid(&png(&compress(&[0, 1, 2, 3, 4, 5]), 1, false))); // Inflates past bounds.
        let zipped = compress(&[0, 1, 2, 3, 4]);
        assert!(!valid(&png(&zipped[..zipped.len() - 1], 1, false)));
        assert!(!valid(&png(&zipped, 0, false)));
    }
}
