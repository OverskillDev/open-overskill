import { useId, useRef, useState } from "react";
import { Upload } from "lucide-react";
import styles from "./logo-editor.module.css";

export type LogoDraft = { preview: string; pixels: string };
const size = 128;
const invalid = "Choose a valid PNG or JPEG image.";
class ImageProblem extends Error {}

// Inspect the raster header before asking the browser to allocate a bitmap.
// Accept ordinary PNG, baseline, extended sequential and progressive JPEG.
function dimensions(file: File, data: DataView): [number, number] {
  if (file.type === "image/png" && data.byteLength >= 33 &&
      data.getUint32(0) === 0x89504e47 && data.getUint32(4) === 0x0d0a1a0a &&
      data.getUint32(8) === 13 && data.getUint32(12) === 0x49484452) {
    return [data.getUint32(16), data.getUint32(20)];
  }
  if (file.type === "image/jpeg" && data.byteLength > 4 && data.getUint16(0) === 0xffd8) {
    let offset = 2;
    while (offset < data.byteLength && data.getUint8(offset) === 0xff) {
      while (offset < data.byteLength && data.getUint8(offset) === 0xff) offset++;
      if (offset + 3 > data.byteLength) break;
      const marker = data.getUint8(offset++);
      const length = data.getUint16(offset);
      if (marker === 0xda || marker === 0xd9 || length < 2 || offset + length > data.byteLength) break;
      if (marker >= 0xc0 && marker <= 0xc2 && length >= 8) {
        return [data.getUint16(offset + 5), data.getUint16(offset + 3)];
      }
      offset += length;
    }
  }
  throw new ImageProblem(invalid);
}

async function prepareLogo(file: File): Promise<LogoDraft> {
  if (file.size > 2 * 1024 * 1024) throw new ImageProblem("Choose a PNG or JPEG up to 2 MB.");
  const [width, height] = dimensions(file, new DataView(await file.arrayBuffer()));
  if (!width || !height || width > 4096 || height > 4096 || width * height > 16_000_000) {
    throw new ImageProblem("Use at most 4,096 pixels per side and 16 megapixels total.");
  }
  const image = await createImageBitmap(file);
  try {
    // EXIF orientation can swap width and height. Center the complete mark
    // on a transparent square, keeping file metadata and source bytes local.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context || image.width * image.height !== width * height) throw new ImageProblem(invalid);
    const scale = size / Math.max(image.width, image.height);
    const w = Math.max(1, Math.round(image.width * scale));
    const h = Math.max(1, Math.round(image.height * scale));
    context.imageSmoothingQuality = "high";
    context.drawImage(image, Math.floor((size - w) / 2), Math.floor((size - h) / 2), w, h);
    const rgba = context.getImageData(0, 0, size, size).data;
    if (!rgba.some((value, index) => index % 4 === 3 && value > 0)) {
      throw new ImageProblem("This image is fully transparent. Choose a visible logo.");
    }
    let bytes = "";
    for (let i = 0; i < rgba.length; i += 4096) bytes += String.fromCharCode(...rgba.subarray(i, i + 4096));
    return {preview: canvas.toDataURL("image/png"), pixels: btoa(bytes)};
  } finally { image.close(); }
}

export function LogoPreview({src}: {src: string}) {
  return <img className={styles.preview} src={src} width={32} height={32} alt="Agency logo preview" />;
}

type Props = {
  logo?: string; initials: string; decoding: boolean;
  onDecoding: (active: boolean) => void;
  onChange: (change: LogoDraft | null) => void;
};

export function LogoEditor({logo, initials, decoding, onDecoding, onChange}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState("");
  const id = useId();

  async function read(file: File) {
    if (decoding) return;
    setError("");
    onDecoding(true);
    try {
      const next = await prepareLogo(file);
      if (input.current) onChange(next);
    } catch (problem) {
      setError(problem instanceof ImageProblem ? problem.message : invalid);
    } finally {
      onDecoding(false);
    }
  }

  return <div className={styles.editor}>
    <span className={styles.title}>Agency logo</span>
    <div className={styles.controls}>
      <span className={styles.tile} aria-hidden="true">
        {logo ? <img src={logo} width={48} height={48} alt="" /> : <b>{initials || "‹/›"}</b>}
      </span>
      <input type="file" ref={input} aria-label="Agency logo" aria-describedby={id} tabIndex={-1}
        accept="image/png,image/jpeg" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void read(file);
        }} />
      <div className={styles.actions}>
        <button type="button" ref={choose} className={styles.choose} aria-describedby={id}
          onClick={() => input.current?.click()}>
          <Upload size={15} aria-hidden="true" />{logo ? "Replace logo" : "Upload logo"}
        </button>
        {logo && <button type="button" className={styles.remove} onClick={() => {
          setError(""); onChange(null); choose.current?.focus();
        }}>Remove logo</button>}
      </div>
    </div>
    <small id={id}>PNG or JPEG up to 2 MB. A square logo works best. Save to show it on your sign-in page, workspace and help center. This logo doesn’t set the icon for a client app saved to a phone. That icon may show Overskill.</small>
    {decoding && <small role="status">Preparing logo…</small>}
    {error && <small className={styles.error} role="alert">{error}</small>}
  </div>;
}
