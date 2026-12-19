// Audio properties of an ISO/QuickTime sound sample entry. Several encoders put
// compatibility values in the original 16-bit fields even for mono or 96 kHz.
import { AthError } from "@ath/kit/errors.ts";
import { type Box, child, u16, u32 } from "./bmff.ts";

type Audio = { channels?: number; sample_rate?: number };

// ISO 14496-1 descriptors have a variable-width length. Respect each enclosing
// bound, including encoders which always use four bytes to write the length.
function descriptor(input: Uint8Array, tag: number): Uint8Array | undefined {
  if (input[0] !== tag) return;
  let length = 0;
  for (let i = 1; i <= 4 && i < input.length; i++) {
    const octet = input[i]!;
    length = 128 * length + (octet & 127);
    if (!(octet & 128)) {
      if (i + 1 + length <= input.length) return input.subarray(i + 1, i + 1 + length);
      return;
    }
  }
}

function audioConfig(b: Uint8Array, entry: Box, offset: number): Uint8Array | undefined {
  let esds: Box | null;
  try {
    esds = child(b, entry, "esds", offset) ?? child(b, child(b, entry, "wave", offset), "esds");
  } catch (err) {
    // An unreadable optional descriptor need not hide the samples themselves.
    if (err instanceof AthError) return;
    throw err;
  }
  if (!esds) return;
  const es = descriptor(b.subarray(esds.body + 4, esds.end), 3);
  if (!es || es.length < 3) return;
  const flags = es[2]!;
  let start = 3;
  if (flags & 128) start += 2;
  if (flags & 64) {
    if (start >= es.length) return;
    start += 1 + es[start]!;
  }
  if (flags & 32) start += 2;
  const decoder = descriptor(es.subarray(start), 4);
  if (!decoder || decoder.length < 13 || ![0x40, 0x66, 0x67, 0x68].includes(decoder[0]!) || decoder[1]! >> 2 !== 5) return;
  return descriptor(decoder.subarray(13), 5);
}

const frequencies = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/** Read explicit AAC settings from the MPEG-4 AudioSpecificConfig. A reserved
 * layout or a program-config element does not by itself give a channel count. */
function aac(config: Uint8Array, fallback: Audio): Audio {
  let pos = 0;
  const bits = (count: number) => {
    if (pos + count > config.length * 8) return -1;
    let n = 0;
    for (let i = 0; i < count; i++, pos++) n = 2 * n + ((config[pos >> 3]! >> (7 - (pos & 7))) & 1);
    return n;
  };
  const frequency = () => {
    const index = bits(4);
    return index === 15 ? bits(24) : (frequencies[index] ?? 0);
  };
  const type = bits(5);
  if (![1, 2, 3, 4, 5, 29].includes(type)) return fallback;
  const rate = frequency();
  const layout = bits(4);
  if (rate <= 0 || layout < 0) return fallback;
  let output = rate;
  let sbr = type === 5 || type === 29;
  let stereo: boolean | undefined = type === 29 ? true : undefined;
  if (sbr) {
    output = frequency();
    if (output <= 0 || bits(5) <= 0) return fallback;
  } else if (layout > 0) {
    // Some AAC writers put the output rate in a sync extension following the
    // general audio configuration. Do not scan through an unknown program layout.
    bits(1);
    if (bits(1) === 1) bits(14);
    if (bits(1) === 0 && bits(11) === 0x2b7 && bits(5) === 5 && bits(1) === 1) {
      const extended = frequency();
      if (extended <= 0) return fallback;
      output = extended;
      sbr = true;
      if (bits(11) === 0x548) {
        const flag = bits(1);
        if (flag !== -1) stereo = flag === 1;
      }
    }
  }
  const result: Audio = { ...fallback, sample_rate: output };
  // A mono core with SBR can be delivered in stereo. Without an explicit PS
  // flag, preserve the presentation channel count declared by the container.
  if (layout === 1 && sbr) {
    if (stereo !== undefined) result.channels = stereo ? 2 : 1;
    else if (!result.channels) result.channels = 1;
  } else if (layout >= 1 && layout <= 7) result.channels = layout === 7 ? 8 : layout;
  return result;
}

export function audioEntry(b: Uint8Array, entry: Box): Audio {
  const off = entry.body;
  if (entry.type === "samr" || entry.type === "sawb") return { channels: 1, sample_rate: entry.type === "samr" ? 8000 : 16000 };
  if (entry.end - off < 28) return {};
  const v = u16(b, off + 8);
  const fields: Audio = {};
  if (v === 2) {
    // QuickTime SoundDescriptionV2 carries a big-endian Float64 and UInt32.
    if (entry.end - off < 64 || u32(b, off + 28) < 72) return {};
    const rate = new DataView(b.buffer, b.byteOffset + off + 32, 8).getFloat64(0);
    const channels = u32(b, off + 40);
    if (channels > 0 && channels <= 65535) fields.channels = channels;
    if (Number.isFinite(rate) && rate > 0 && rate <= 0x7fffffff) fields.sample_rate = rate;
    return fields;
  }
  const channels = u16(b, off + 16);
  const rate = u16(b, off + 24);
  if (channels) fields.channels = channels;
  if (rate) fields.sample_rate = rate;
  if (entry.type !== "mp4a" || v > 1) return fields;
  const config = audioConfig(b, entry, v === 1 ? 44 : 28);
  return config ? aac(config, fields) : fields;
}
