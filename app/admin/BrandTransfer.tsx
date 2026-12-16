"use client";
import { useEffect, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { decodeProfile, encodeProfile, maxProfileBytes, validProfileText, type AgencyProfile } from "@/lib/agency-brand-profile";
import type { CampaignContent, Settings } from "@/lib/white-label";
import { parseQuizFile, QUIZ_FILE_LIMIT } from "@/lib/quiz-template";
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
export function BrandTransfer({saved, disabled, allowPair, onOpen, onPreview, onQuiz}: {
  saved: Settings; disabled: boolean; allowPair: boolean; onOpen: () => void;
  onPreview: (brand: AgencyProfile, quiz?: CampaignContent) => void;
  onQuiz: (quiz: CampaignContent) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const pair = useRef<HTMLInputElement>(null);
  const pairTrigger = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<{brand: AgencyProfile; quiz?: CampaignContent; same: boolean}>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => { if (pending) panel.current?.focus(); }, [pending]);

  function download() {
    setError(""); setMessage("");
    const problem = fields.find(([key]) => key !== "color" && !validProfileText(key, saved[key]));
    if (problem) {
      const label = problem[0] === "assistant" ? "Assistant name" : problem[1];
      setError(`Check ${label} before downloading. Use one line of public text without @, links or markup. Save your changes and try again.`);
      return;
    }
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

  async function read(inputs: File[], both = false) {
    if (disabled || reading || pending) return;
    setReading(true); setError(""); setMessage("");
    try {
      if (inputs.length !== (both ? 2 : 1) || (both && !allowPair) ||
          inputs.some(f=>!f.size || f.size > (both ? QUIZ_FILE_LIMIT : maxProfileBytes))) throw new Error();
      // The chooser may reorder files. Identify each by its format, then pass
      // the original bytes to both strict decoders before showing either file.
      let brand: AgencyProfile | undefined, quiz: CampaignContent | undefined;
      for (const input of inputs) {
        const bytes = new Uint8Array(await input.arrayBuffer());
        const text = new TextDecoder("utf-8", {fatal:true}).decode(bytes);
        if (both && JSON.parse(text)?.format === "open-overskill-quiz") quiz = parseQuizFile(bytes);
        else brand = decodeProfile(text);
      }
      if (!brand || (both && !quiz)) throw new Error();
      const next = brand;
      const same = fields.every(([key]) => value(next,key) === value(saved,key));
      if (same && !quiz) {
        setMessage("This builder already uses that brand.");
      } else setPending({brand,quiz,same});
    } catch {
      setError(both
        ? "Choose one brand JSON file up to 4 KB and one quiz JSON file up to 16 KB. Check both exports for private details. Neither file was loaded."
        : "Couldn’t read that brand. Choose a builder-brand.json file up to 4 KB with public brand details only.");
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
          if (selected) void read([selected]);
        }}/>
      {allowPair && <div className={s.pairReview}>
        <strong>Did your agent send two files?</strong>
        <small>Select builder-brand.json and the .quiz.json file together. Review your brand first. The quiz stays private until you choose an audience and publish it.</small>
        <button type="button" className={s.secondary} ref={pairTrigger} disabled={disabled || reading} onClick={()=>pair.current?.click()}>
          <Upload size={15} aria-hidden/>Import both files
        </button>
        <input type="file" multiple ref={pair} style={{display:"none"}} accept=".json,application/json" aria-label="Brand and quiz files"
          disabled={disabled || reading} onChange={event=>{
            const inputs = Array.from(event.currentTarget.files || []);
            event.currentTarget.value = "";
            if (inputs.length) void read(inputs,true);
          }}/>
      </div>}
    </div>}
    {disabled && <small>Save or discard your edits before moving a brand.</small>}
    {error && <small role="alert">{error}</small>}
    {(reading || message) && <small role="status">{reading ? "Reading brand…" : message}</small>}
    {pending && <div ref={panel} tabIndex={-1} role="region" aria-label="Review brand" className={s.brandReview}>
      <h3>Review brand</h3>
      <small>{pending.same ? "This builder already uses that brand." : "Only these fields will change in the preview."}</small>
      <dl>{fields.map(([key,label])=>{
        const before=value(saved,key), after=value(pending.brand,key);
        return before===after ? null : <div key={key}>
          <dt>{label}</dt>
          <dd><span><span className={s.sr}>Current </span><bdi>{before}</bdi></span>
            <span aria-hidden> → </span><strong><span className={s.sr}>Proposed </span><bdi>{after}</bdi></strong></dd>
        </div>;
      })}</dl>
      {saved.logo && <small>Your current logo will still appear in place of the initials.</small>}
      {pending.quiz && <div className={s.pairReview}>
        <div className={s.kicker}>Private quiz · {pending.quiz.choices.length} answers</div>
        <strong><bdi>{pending.quiz.title}</bdi></strong>
        <div><bdi>{pending.quiz.question}</bdi></div>
        <small>{pending.same ? "Review the answers next." : "Save your brand to review the answers next."} No clients selected.</small>
      </div>}
      {!pending.same && <small>Clients see changes only after you choose <strong>Save changes</strong>.</small>}
      <div className={s.buttons}>
        {pending.same && pending.quiz
          ? <button type="button" className={s.cta} disabled={disabled} onClick={()=>pending.quiz && onQuiz(pending.quiz)}>Review quiz</button>
          : <button type="button" className={s.cta} disabled={disabled} onClick={()=>onPreview(pending.brand,pending.quiz)}>Use in preview</button>}
        <button type="button" className={s.secondary} onClick={()=>{
          setPending(undefined);
          requestAnimationFrame(()=>(pending.quiz ? pairTrigger : trigger).current?.focus());
        }}>Cancel import</button>
      </div>
    </div>}
  </details>;
}
