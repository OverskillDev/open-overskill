"use client";
import { useEffect, useState } from "react";
import { ArrowUpRight, Check, ChevronRight, Settings2, Users, History, Sparkles, ArrowUp, ShieldCheck, ArrowLeft } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { findExample } from "@/lib/showcase";
import { palettes, type Dashboard, type Settings } from "@/lib/white-label";
import s from "./operator.module.css";

const presets = {
  "Client portals": {color:"lagoon",assistant:"Fern",welcome:"What can we make for your clients?",instructions:"Design for client collaboration. Use clear navigation, readable status summaries and accessible forms. Use sample data until a real source is connected."},
  "Internal tools": {color:"sky",assistant:"Atlas",welcome:"What would make your work easier?",instructions:"Prioritize clear, compact tables, keyboard navigation, useful empty states and clear labels. Ask before connecting a data source."},
  "Creative studio": {color:"iris",assistant:"Indigo",welcome:"What will you create today?",instructions:"Use expressive headings, generous margins and accessible colors. Keep the first screen focused on a single action and respect reduced motion."},
} as const;

type Identity = { user?: {id: string; name: string}; demoAvailable: boolean; loginAvailable: boolean };
async function request(path: string, id?: string, data?: object) {
  const response = await fetch(path, {
    method: data ? "POST" : "GET", cache: "no-store", redirect: "error",
    headers: { ...(id && {"X-Open-Overskill-Customer":id}), ...(data && {"Content-Type":"application/json"}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Unable to confirm access. Reload to check your session.");
  return body;
}

export function Admin({exampleId}: {exampleId?: string}) {
  const example = findExample(exampleId);
  const [identity, setIdentity] = useState<Identity>();
  const [report, setReport] = useState<Dashboard>();
  const [draft, setDraft] = useState<Settings>();
  const [tab, setTab] = useState("Builder");
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const dirty = JSON.stringify(draft) !== JSON.stringify(report?.settings);

  async function refresh(action?: object, targetPage = 0) {
    setBusy(true); setNotice(""); setError("");
    try {
      if (action && "persona" in action) await request("/api/customer/demo", undefined, action);
      const me: Identity = await request("/api/customer/me");
      setIdentity(me);
      if (!me.user || (identity?.user && me.user.id !== identity.user.id)) {
        setReport(undefined); setDraft(undefined);
        if (identity?.user) throw new Error("Account changed. Reload to continue.");
        return;
      }
      const change = action && !("persona" in action) ? {...action, revision:report?.revision} : undefined;
      const data: Dashboard = await request("/api/operator?page="+targetPage, me.user.id, change);
      setReport(data); setDraft(data.settings); setPage(targetPage);
      if (change) setNotice("Saved. Changes apply to new requests.");
    } catch (e) {
      setReport(undefined); setDraft(undefined);
      setError(e instanceof Error ? e.message : "Could not load the dashboard.");
    } finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);
  const edit = (update: Partial<Settings>) => setDraft(d => d && {...d, ...update});
  const active = report?.status === "active";
  return <main className={s.shell}>
    <header className={s.top}><a href="/white-label"><ArrowLeft size={15}/> White label</a><div><a href="/workspace">Open builder <ArrowUpRight size={15}/></a><ThemeToggle /></div></header>
    <div className={s.wrap}>
      <div className={s.kicker}>Operator console</div>
      <h1>Builder settings</h1>
      {identity?.user && <p>{identity.user.name} · {report?.plan === "demo" ? "Local demo · No payments or live changes" : report?.teamId ? "Operator workspace "+report.teamId+" · "+(report.plan || "Review plan") : "Administrator sign-in"}</p>}
      {error && <div role="alert" className={s.card}><p>{error}</p><a className={s.cta} href="/admin">Reload settings</a> <a href="/workspace">Switch account</a></div>}
      {busy && !report && <p role="status">Checking your access…</p>}
      {identity && !identity.user && !busy && <div className={s.card}><h2>Sign in to manage your builder</h2>
        <p>Use the administrator identity configured for this installation.</p>
        {identity.demoAvailable ? <button className={s.cta} onClick={() => void refresh({persona:"alice"})}>Explore as Alice <ChevronRight size={16}/></button> :
          identity.loginAvailable ? <a className={s.cta} href="/api/customer/login?return=admin">Sign in securely</a> : <a href="/white-label#setup">Connect identity first</a>}</div>}
      {report && !active && <section className={s.card}>
        <h2>{report.status === "approval_required" ? "Your plan qualifies. Activation is pending." : "Choose an eligible operator plan"}</h2>
        <p>Confirm program access with sales before buying for this purpose. Send the workspace number above. Never send an API key.</p>
        <a className={s.cta} href="mailto:sales@overskill.com?subject=White%20label%20activation">Request activation</a>
        {report.upgradeUrl && <a className={s.secondary} href={report.upgradeUrl}>Review Ultra</a>}
        <a href="/white-label">View requirements</a></section>}
      {active && draft && report && <>
        <nav className={s.tabs} aria-label="Administration">{[["Builder",Settings2],["Creators",Users],["Activity",History]].map(([label,Icon]) =>
          <button key={String(label)} disabled={busy} aria-pressed={tab===label} onClick={()=>{setTab(String(label)); setNotice("");}}><Icon size={16}/>{String(label)}</button>)}</nav>
        <div role="status" className={s.feedback}>{busy ? "Saving or refreshing…" : notice || (dirty ? "Save or discard your changes before managing access." : "")}</div>
        {tab === "Builder" ? <form className={s.grid} onSubmit={e=>{ e.preventDefault(); void refresh({action:"settings", settings:draft}); }}>
          <fieldset disabled={busy} className={s.card}>
            {example && report.plan === "demo" && <section className={s.example}>
              <div className={s.kicker}>Local walkthrough · {example.audience}</div>
              <h2>{example.title}</h2>
              <p>Load the sample brand into this form, then review and save. Your limits and help address stay the same.</p>
              <button type="button" className={s.secondary} onClick={()=>{
                const {name,mark,welcome,color,assistant,instructions} = example;
                edit({name,mark,welcome,color,assistant,instructions});
              }}>Load {example.name}</button>
              {report.settings.name === example.name && !dirty && <p>Open <a className={s.inline} href="/workspace">/workspace</a> in a private window. Continue as Bob and choose <strong>{example.title}</strong>. Try the edit, publish the demo and sign back in.</p>}
            </section>}
            <h2>Brand & experience</h2>
            <details className={s.presets}><summary>Start with a template</summary>
              <small>Choose a starting point for the headline, assistant, color and design instructions. Review the preview before saving.</small>
              <div className={s.buttons}>{Object.entries(presets).map(([label,values])=>
                <button type="button" key={label} className={s.secondary} onClick={()=>edit(values)}>{label}</button>)}</div>
            </details>
            <div className={s.row}><label>Builder name<input required maxLength={36} value={draft.name} onChange={e=>edit({name:e.target.value})}/></label>
            <label>Initials<input placeholder="OS" maxLength={3} value={draft.mark} onChange={e=>edit({mark:e.target.value})}/></label></div>
            <label>Sign-in headline<input required maxLength={80} value={draft.welcome} onChange={e=>edit({welcome:e.target.value})}/></label>
            <div className={s.colors} role="group" aria-label="Accent color">{Object.entries(palettes).map(([name,[hex]])=>
              <button key={name} type="button" aria-label={name} title={name} aria-pressed={draft.color===name} style={{backgroundColor:hex}} onClick={()=>edit({color:name as Settings["color"]})}>{draft.color===name && <Check size={18}/>}</button>)}</div>
            <label>Assistant name<input required maxLength={28} value={draft.assistant} onChange={e=>edit({assistant:e.target.value})}/></label>
            <label>Design instructions<input placeholder="Use clear headings and generous spacing." maxLength={500} value={draft.instructions} onChange={e=>edit({instructions:e.target.value})}/></label>
            <small>Sent with each new build and edit. Keep private data and credentials out.</small>
            <label>Support email<input required type="email" pattern="[a-zA-Z0-9._+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}" maxLength={160} value={draft.support} onChange={e=>edit({support:e.target.value})}/></label>
            <hr/><h2>Per-creator limits</h2>
            <div className={s.pair}><label>Saved apps<input required type="number" min="1" max="100" value={draft.appLimit || ""} onChange={e=>edit({appLimit:Number(e.target.value)})}/></label>
            <label>Builds per day<input required type="number" min="1" max="1000" value={draft.dailyLimit || ""} onChange={e=>edit({dailyLimit:Number(e.target.value)})}/></label></div>
            <small>Each build or edit counts once. The daily count resets at midnight UTC. Lowering limits keeps existing apps and credits.</small>
            <div className={s.buttons}><button className={s.cta} disabled={!dirty}>Save changes</button><button type="button" disabled={!dirty} onClick={()=>setDraft(report.settings)}>Discard</button></div>
          </fieldset>
          <aside className={s.side} data-brand={draft.color}>
            <div className={s.card}>
              <div className={s.kicker}>Live preview</div>
              <div className={s.preview}>
                <strong><b>{draft.mark || "‹/›"}</b>{draft.name}</strong>
                <h2>{draft.welcome}</h2>
                <div className={s.prompt}><Sparkles size={16}/> Ask {draft.assistant}<b><ArrowUp size={16}/></b></div>
                <small>Powered by Overskill</small>
              </div>
              <small>Sign-in and assistant preview. Open the builder after saving to see it in context.</small>
            </div>
            <div className={s.card}><h2><ShieldCheck size={18}/> Access & billing</h2><p>Creators fund their own workspaces. Limits control activity and never grant credits.</p>
              <ul className={s.checks}>
                <li>{report.plan==="demo" ? "Demo mode" : "Operator access confirmed"}</li>
                <li>{report.settings.name==="Open Overskill" ? "Choose a builder name" : "Brand saved"}</li>
                <li>{report.settings.support==="support@overskill.com" ? "Set your public help address" : "Help address saved"}</li>
                <li>Verify the creator journey before launch</li>
              </ul>
              <a className={s.inline} href="/white-label#setup">Setup and administration <ChevronRight size={15}/></a>
              {report.plan !== "demo" && <a className={s.inline} href="https://www.overskill.com/account/billing">Manage plan <ArrowUpRight size={15}/></a>}</div>
          </aside>
        </form> : tab === "Creators" ? <section className={s.card}>
          <h2>Creators · {report.total}</h2>
          <p>Pause new setup, purchases, builds and publishing. Open checkouts, existing apps and pending work are unaffected.</p>
          {report.members.map(member=><div key={member.id} className={s.member}><div><strong>{member.name}</strong><small>{member.id}</small><small>{member.paused ? "Paused" : member.state.replaceAll("_"," ")} · {member.apps} apps · {member.builds} builds today</small>
            {member.expiresAt && <small>Access expiry · {new Date(member.expiresAt).toLocaleString()}</small>}
            {member.recovery === "recover" && <button className={s.inline} disabled={busy || dirty} onClick={()=>void refresh({action:"lookup",target:member.id},page)}>Refresh workspace binding</button>}
            {member.recovery && <button disabled={busy || dirty} className={s.inline} onClick={()=>{
              if (member.recovery==="recover" && !window.confirm("Replace the lost credential for "+member.id+"? This revokes the previous key and keeps its expiry.")) return;
              void refresh({action:member.recovery,target:member.id},page);
            }}>{member.recovery === "lookup" ? member.state==="expired" ? "Check interrupted renewal" : "Locate existing workspace" : "Recover lost access"}</button>}</div>
            {member.id===identity?.user?.id ? <small>You</small> : <button disabled={dirty || busy} className={s.secondary} onClick={()=>void refresh({action:"access",target:member.id,paused:!member.paused},page)}>{member.paused ? "Resume" : "Pause"}</button>}</div>)}
          <div className={s.buttons}><button disabled={busy || dirty || !page} onClick={()=>void refresh(undefined,page-1)}>Previous</button><button disabled={busy || dirty || 25*(page+1)>=report.total} onClick={()=>void refresh(undefined,page+1)}>Next</button></div>
        </section> : <section className={s.card}><h2>Latest 10 changes</h2>{!report.history.length && <p>No changes yet.</p>}{report.history.map((item,i)=><div key={i} className={s.member}><strong>{item.action} {item.target}</strong><small>{new Date(item.at).toLocaleString()}</small></div>)}</section>}
      </>}
    </div>
  </main>;
}
