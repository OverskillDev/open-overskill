// Server only. The authenticated settings endpoint receives a fixed-size
// raster. It never opens files, parses uploaded image formats or fetches URLs.
import { crc32, deflateSync } from "node:zlib";
import { PilotError } from "./pilot-security";

const side = 128;
const stride = 4 * side;
const pixelBytes = stride * side;
export const logoPixelLength = 4 * Math.ceil(pixelBytes / 3);
const prefix = "data:image/png;base64,";

function uint32(n: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(n);
  return bytes;
}
function chunk(name: string, payload: Buffer) {
  const data = Buffer.concat([Buffer.from(name, "ascii"), payload]);
  return Buffer.concat([uint32(payload.length), data, uint32(crc32(data))]);
}

// PNG with 8-bit RGBA, one compressed stream and no ancillary chunks.
const start = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  chunk("IHDR", Buffer.concat([uint32(side), uint32(side), Buffer.from([8, 6, 0, 0, 0])])),
]);
const end = chunk("IEND", Buffer.alloc(0));
export function encodeLogo(value: unknown): string {
  const invalid = new PilotError(400, "invalid_logo", "Choose a visible PNG or JPEG logo and try again.");
  if (typeof value !== "string" || value.length !== logoPixelLength) throw invalid;
  const pixels = Buffer.from(value, "base64");
  if (pixels.length !== pixelBytes || pixels.toString("base64") !== value) throw invalid;
  let visible = false;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3]) visible = true;
    else pixels.fill(0, offset, offset + 3);
  }
  if (!visible) throw invalid;

  // Leave a zero filter byte at the beginning of each row.
  const rows = Buffer.alloc((stride + 1) * side);
  for (let y = 0; y < side; y++) pixels.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return prefix + Buffer.concat([start, chunk("IDAT", deflateSync(rows)), end]).toString("base64");
}

// Restored settings are never used as arbitrary image or navigation URLs.
// Suppress a broken or foreign mark and retain the configured initials.
export function savedLogo(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 90_000 || !value.startsWith(prefix)) return;
  const encoded = value.slice(prefix.length);
  const file = Buffer.from(encoded, "base64");
  const crcOffset = file.length - end.length - 4;
  if (file.toString("base64") !== encoded || crcOffset <= start.length + 8 ||
      !file.subarray(0, start.length).equals(start) || !file.subarray(-end.length).equals(end) ||
      file.readUInt32BE(start.length) !== crcOffset - start.length - 8 ||
      file.toString("latin1", start.length + 4, start.length + 8) !== "IDAT" ||
      file.readUInt32BE(crcOffset) !== crc32(file.subarray(start.length + 4, crcOffset))) return;
  return value;
}
