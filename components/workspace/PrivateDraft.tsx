"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { ArrowUpRight, CircleAlert, Eye, Loader2, LockKeyhole, Monitor, RefreshCw, ShieldCheck, Smartphone } from "lucide-react";
import styles from "./workspace.module.css";

type Props = {
  customerId: string;
  appId: string;
  jobId: string;
  publication?: "open" | "closed" | "unknown";
  onReview: (review?:PublicationReview) => void;
  request: <T>(path: string, body?: unknown, signal?: AbortSignal, expectedCustomer?: string) => Promise<T>;
};

export type PublicationReview = {
  customerId:string; appId:string; jobId:string; reference:string;
  cutoff?:{submitBy:string; wall:number; monotonic:number};
};
type Served = {served:boolean; publication?:{submitBy:string; checkedAt:string}|null};
type View = "idle" | "opening" | "error" | "expired" | { origin: string; deadline: number; reviewRef?:string; checking?:boolean; confirmed?:PublicationReview };
const lifetime = 15 * 60_000;

// An owner's device may be in a different time zone or have the wrong
// clock. Start with the server's remaining interval, including travel time.
function cutoff(value:Served["publication"], wall:number, monotonic:number) {
  if (!value) return;
  const {submitBy,checkedAt} = value;
  const remaining = Date.parse(submitBy) - Date.parse(checkedAt);
  if (!Number.isFinite(remaining) || remaining > 7 * 86_400_000 ||
      new Date(submitBy).toISOString() !== submitBy || new Date(checkedAt).toISOString() !== checkedAt) return;
  return {submitBy, wall:wall+remaining, monotonic:monotonic+remaining};
}

export function remainingReviewTime(review:PublicationReview) {
  return review.cutoff ? Math.min(review.cutoff.wall-Date.now(),review.cutoff.monotonic-performance.now()) : 0;
}

// Only an app-specific origin under a separate sibling zone may run scripts
// with its own origin. Never use a URL supplied by the generated app.
function draftOrigin(value: unknown): string {
  if (typeof value !== "string") throw new Error();
  const target = new URL(value);
  const [builder, ...site] = window.location.hostname.split(".");
  const [app, zone, ...root] = target.hostname.split(".");
  if (window.location.protocol !== "https:" || target.origin !== value || target.protocol !== "https:" ||
      target.port !== window.location.port || target.origin === window.location.origin ||
      site.length < 2 || root.join(".") !== site.join(".") || builder === zone ||
      !/^d-[a-f0-9]{32}$/.test(app) || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(zone)) throw new Error();
  return target.origin;
}

async function handoff(origin: string, step: "prepare" | "exchange", value: unknown, signal: AbortSignal) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error();
  // A text body keeps this a simple CORS POST. Only the draft host receives
  // its own cookies. No workspace headers, credentials or URL parameters.
  const response = await fetch(origin + "/__draft/" + step, {
    method: "POST", body: value, mode: "cors", credentials: "include",
    cache: "no-store", redirect: "error", referrerPolicy: "strict-origin", signal,
  });
  if (response.status !== 204) throw new Error();
}

export function PrivateDraft({ customerId, appId, jobId, request, onReview, publication }: Props) {
  const [view, setView] = useState<View>("idle");
  const [mobile, setMobile] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const action = useRef<HTMLButtonElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const keyboard = useRef(false);
  const preview = typeof view === "object" ? view : null;

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => () => onReview(), [onReview]);
  useEffect(() => { onReview(preview?.confirmed); }, [onReview, preview]);
  useEffect(() => {
    if (!keyboard.current || view === "opening") return;
    keyboard.current = false;
    if (document.activeElement === document.body) (link.current || action.current)?.focus();
  }, [view]);
  useEffect(() => {
    if (!preview) return;
    const retire = () => setView("expired");
    const check = () => { if (Date.now() >= preview.deadline) retire(); };
    const timer = setTimeout(retire, Math.max(0, preview.deadline - Date.now()));
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [preview]);

  // An iframe can also report a load for an error page. The builder can
  // ask its own server what was served without trusting cross-origin content.
  useEffect(() => {
    if (!preview?.reviewRef || !preview.checking) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    let active = true;
    const path = "/api/workspace/apps/" + encodeURIComponent(appId) + "/preview";
    const reference=preview.reviewRef, wall=Date.now(), monotonic=performance.now();
    request<Served>(path, {step:"served", jobId, reviewRef:reference}, controller.signal, customerId)
      .then(result => {
        if (result.served !== true) throw new Error();
        const confirmed={customerId,appId,jobId,reference,cutoff:cutoff(result.publication,wall,monotonic)};
        if (active) setView(current => current === preview ? {...preview, checking:false, confirmed} : current);
      })
      .catch(() => {
        if (active) setView(current => current === preview ? "error" : current);
      });
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [preview, request, customerId, appId, jobId]);

  async function open(event: MouseEvent<HTMLButtonElement>) {
    if (pending.current) return;
    keyboard.current = event.detail === 0;
    const controller = new AbortController();
    const {signal} = controller;
    pending.current = controller;
    const timeout = setTimeout(() => controller.abort(), 30_000);
    setView("opening");
    const path = "/api/workspace/apps/" + encodeURIComponent(appId) + "/preview";
    try {
      const begin = await request<{origin: string; challenge: string}>(path, {step:"begin", jobId}, signal, customerId);
      const origin = draftOrigin(begin.origin);
      await handoff(origin, "prepare", begin.challenge, signal);
      const finish = await request<{origin: string; ticket: string; reviewRef?:string}>(path, {step:"finish", jobId, challenge:begin.challenge}, signal, customerId);
      if (finish.origin !== origin) throw new Error();
      const deadline = Date.now() + lifetime;
      await handoff(origin, "exchange", finish.ticket, signal);
      if (!signal.aborted) setView({origin, deadline, reviewRef:finish.reviewRef});
    } catch {
      // No service response or handoff value belongs in a customer-facing error.
      setView("error");
    } finally {
      clearTimeout(timeout);
      pending.current = null;
    }
  }

  const opening = view === "opening";
  const failed = view === "error";
  const expired = view === "expired";
  return <section className={"studio-preview " + styles.privateDraft} aria-label="Private draft" aria-busy={opening}>
    <div className="studio-preview-toolbar">
      <span><LockKeyhole size={15} aria-hidden="true"/>Private draft</span>
      {preview && <>
        <div className="device-switch">
          <button type="button" aria-label="Desktop preview" aria-pressed={!mobile} onClick={() => setMobile(false)}><Monitor size={16}/></button>
          <button type="button" aria-label="Mobile preview" aria-pressed={mobile} onClick={() => setMobile(true)}><Smartphone size={16}/></button>
        </div>
        <a ref={link} href={preview.origin+"/"} target="_blank" rel="noopener noreferrer" aria-label="Open preview in new tab">
          <ArrowUpRight size={18} aria-hidden="true"/>
        </a>
      </>}
    </div>
    <div className={"preview-stage" + (mobile ? " mobile-preview" : "")}>
      {preview ? <iframe title="App preview" src={preview.origin+"/"} sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer" onLoad={() => {
          if (preview.reviewRef && !preview.checking && !preview.confirmed)
            setView(current => current === preview ? {...preview, checking:true} : current);
        }} onError={() => setView("error")} /> :
        <div className={styles.draftPrompt}>
          <div className={styles.draftMark} aria-hidden="true">
            {failed ? <CircleAlert size={23}/> : <ShieldCheck size={23}/>}
          </div>
          <div role="status" aria-atomic="true">
            <h2>{failed ? "Couldn’t open the draft" : expired ? "Preview session ended" : "Review your draft"}</h2>
            <p>{failed ? "Try again or refresh the app to check your access. Your saved build stays the same." :
              "Open this draft in your browser for 15 minutes. Previewing won’t publish it or spend build credits."}</p>
          </div>
          <button type="button" ref={action} className={styles.primaryButton} disabled={opening} onClick={open}>
            {opening ? <Loader2 className={styles.spinner} aria-hidden="true" size={16}/> : failed ?
              <RefreshCw size={16} aria-hidden="true"/> : <Eye size={16} aria-hidden="true"/>}
            {opening ? "Opening draft…" : failed ? "Try preview again" : "View private draft"}
          </button>
        </div>}
    </div>
    {preview && <div className={styles.draftFooter}>
      <span role="status">{preview.reviewRef && !preview.confirmed ? "Checking that your approved draft opened…" :
        publication==="closed" ? "Publishing closed for this version. Your draft is saved. Ask your agency for a new review." :
        publication==="unknown" ? "Publishing deadline unavailable. Reload once, then ask your agency for help if it’s still missing." :
        publication==="open" ? "You can view this draft for up to 15 minutes. Reloading won’t extend the publishing deadline." :
        "Private for up to 15 minutes. If the draft is blank, reload to check access."}</span>
      {publication==="open" && <a href="#publication-review" onClick={event=>{
        const section=document.getElementById("publication-review");
        if (!section) return;
        event.preventDefault();
        section.focus({preventScroll:true});
        section.scrollIntoView({block:"center",behavior:"instant"});
      }}>See publishing deadline ↑</a>}
      <button type="button" onClick={open}><RefreshCw size={14} aria-hidden="true"/>Reload preview</button>
    </div>}
  </section>;
}
