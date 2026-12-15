"use client";
import { useEffect, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { decodeProfile, encodeProfile, maxProfileBytes, type AgencyProfile } from "@/lib/agency-brand-profile";
import type { Settings } from "@/lib/white-label";
import s from "./operator.module.css";

const fields = [
  ["name", "Builder name"], ["mark", "Initials"], ["assistant", "Assistant"],
  ["welcome", "Sign-in headline"], ["color", "Color"],
] as const;

function value(brand: AgencyProfile, key: typeof fields[number][0]) {
  if (key === "color" && brand.customColor) return brand.customColor + " (" + brand.color + ")";
  return brand[key] || "Builder icon";
}

// A brand file never supplies installation settings or triggers a request.
// The parent discards this review when the saved revision or draft changes.
export function BrandTransfer({saved, disabled, onOpen, onPreview}: {
  saved: Settings; disabled: boolean; onOpen: () => void; onPreview: (brand: AgencyProfile) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<AgencyProfile>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => { if (pending) panel.current?.focus(); }, [pending]);

  function download() {
    setError(""); setMessage("");
    try {
      const contents = encodeProfile(saved);
      const url = URL.createObjectURL(new Blob([contents], {type:"application/json"}));
      const a = document.createElement("a");
      a.href = url; a.download = "builder-brand.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setMessage("Use builder-brand.json in the other builder’s Admin. Upload your logo there separately.");
    } catch {
      setError("Check the saved brand for unsupported text or private information before downloading.");
    }
  }

  async function read(input: File) {
    if (disabled || reading || pending) return;
    setReading(true); setError(""); setMessage("");
    try {
      if (input.size > maxProfileBytes) throw new Error();
      const next = decodeProfile(new TextDecoder("utf-8", {fatal:true}).decode(await input.arrayBuffer()));
      if (fields.every(([key]) => value(next,key) === value(saved,key))) {
        setMessage("This builder already uses that brand.");
      } else setPending(next);
    } catch {
      setError("Couldn’t read that brand. Choose a builder-brand.json file up to 4 KB with public brand details only.");
    } finally { setReading(false); }
  }

  return <details className={s.transfer} onToggle={e=>{if (e.currentTarget.open) onOpen();}}>
    <summary>Move a brand between builders</summary>
    <small>Take your saved name, initials, headline, assistant name and color to another builder. Your logo, support email, design instructions, limits and client work stay here.</small>
    {!pending && <div className={s.buttons}>
      <button type="button" className={s.secondary} onClick={download} disabled={disabled || reading}>
        <Download size={15} aria-hidden/>Download brand
      </button>
      <button ref={trigger} type="button" className={s.secondary} onClick={()=>file.current?.click()} disabled={disabled || reading}>
        <Upload size={15} aria-hidden/>Import brand
      </button>
      <input ref={file} type="file" style={{display:"none"}} aria-label="Brand file" accept=".json,application/json"
        disabled={disabled || reading} onChange={event=>{
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (selected) void read(selected);
        }}/>
    </div>}
    {disabled && <small>Save or discard your edits before moving a brand.</small>}
    {error && <small role="alert">{error}</small>}
    {(reading || message) && <small role="status">{reading ? "Reading brand…" : message}</small>}
    {pending && <div ref={panel} tabIndex={-1} role="region" aria-label="Review brand" className={s.brandReview}>
      <h3>Review brand</h3>
      <small>Only these fields will change in the preview.</small>
      <dl>{fields.map(([key,label])=>{
        const before=value(saved,key), after=value(pending,key);
        return before===after ? null : <div key={key}>
          <dt>{label}</dt>
          <dd><span><span className={s.sr}>Current </span><bdi>{before}</bdi></span>
            <span aria-hidden> → </span><strong><span className={s.sr}>Proposed </span><bdi>{after}</bdi></strong></dd>
        </div>;
      })}</dl>
      {saved.logo && <small>Your current logo will still appear in place of the initials.</small>}
      <small>Clients see changes only after you choose <strong>Save changes</strong>.</small>
      <div className={s.buttons}>
        <button type="button" className={s.cta} disabled={disabled} onClick={()=>onPreview(pending)}>Use in preview</button>
        <button type="button" className={s.secondary} onClick={()=>{
          setPending(undefined);
          requestAnimationFrame(()=>trigger.current?.focus());
        }}>Cancel import</button>
      </div>
    </div>}
  </details>;
}
