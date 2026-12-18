"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronRight, Settings2, Users, History, Sparkles, ShieldCheck, ArrowLeft, PanelsTopLeft, RefreshCw, Copy, UserPlus, ListChecks, Upload } from "lucide-react";
import { SalesDraft } from "@/components/AgencyInquiry";
import { ThemeToggle } from "@/components/ThemeToggle";
import { findExample } from "@/lib/showcase";
import { accountsPerPage, brandStyle, invitationQuizzes, isAccountReference, palettes, quizFragment, quizReturnSteps, type CampaignContent, type ClientInvitation, type Dashboard, type ManagedTracker, type Settings } from "@/lib/white-label";
import { parseTracker, trackerStart } from "@/lib/tracker-demo";
import { validPublicText } from "@/lib/quiz-template";
import { TemplateEditor } from "./TemplateEditor";
import { BrandTransfer } from "./BrandTransfer";
import { LogoEditor, LogoPreview, type LogoDraft } from "./LogoEditor";
import brand from "./logo-editor.module.css";
import s from "./operator.module.css";

const presets = {
  "Client portals": {color:"lagoon",assistant:"Fern",welcome:"What can we make for your clients?",instructions:"Design for client collaboration. Use clear navigation, readable status summaries and accessible forms. Use sample data until a real source is connected."},
  "Internal tools": {color:"sky",assistant:"Atlas",welcome:"What would make your work easier?",instructions:"Prioritize clear, compact tables, keyboard navigation, useful empty states and clear labels. Ask before connecting a data source."},
  "Creative studio": {color:"iris",assistant:"Indigo",welcome:"What will you create today?",instructions:"Use expressive headings, generous margins and accessible colors. Keep the first screen focused on a single action and respect reduced motion."},
} as const;

type Identity = { user?: {id: string; name: string}; demoAvailable: boolean; loginAvailable: boolean };
const credentialLabels: Record<string,string> = {
  unprovisioned: "Awaiting setup", provisioning: "Setting up", ready: "Ready",
  expired: "Expired", failed: "Setup needs support", recovery_required: "Recovery required",
};
const utc = new Intl.DateTimeFormat("en-US", {
  month:"short", day:"numeric", year:"numeric", hour:"2-digit", minute:"2-digit", hourCycle:"h23", timeZone:"UTC",
});

function CreatorLimit({label,count,limit}: {label:string; count:number; limit:number}) {
  return <div className={s.creatorLimit}>
    <dt>{label}</dt>
    <dd>{count} / {limit}</dd>
    <dd><progress aria-hidden="true" max={limit} value={Math.min(count,limit)}/></dd>
    {count>=limit && <dd className={s.atLimit}>{count>limit ? "Over limit" : "Limit reached"}</dd>}
  </div>;
}

// Every client uses the same address. Invitations never carry login or account details.
function workspaceAddress() {
  return typeof window === "undefined" ? "/workspace" : new URL("/workspace", window.location.origin).href;
}

function WorkspaceLink({onNotice}: {onNotice?:(message:string)=>void}) {
  const [feedback, setFeedback] = useState("");
  const notify = onNotice ?? setFeedback;
  const address = workspaceAddress();
  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      notify("Workspace link copied.");
    } catch {
      notify("Select the workspace address and copy it manually.");
    }
  }
  return <div className={s.workspaceLink}>
    <code>{address}</code>
    <button type="button" className={s.secondary} onClick={copyAddress}>
      <Copy size={15} aria-hidden="true"/>Copy workspace link
    </button>
    {!onNotice && <small role="status">{feedback}</small>}
  </div>;
}

type InvitationBrand = Pick<Settings,"name" | "support">;

const accessSteps = {
  paused: {
    owner: "New actions paused",
    client: "New actions are paused. Contact us before continuing. Signing in again won’t lift the pause.",
  },
  expired: {
    owner: "Client needs to renew access",
    client: "Renewal is free. On Renew workspace access, choose Verify your account if prompted, then Confirm renewal. Your apps and credits stay in the same workspace.",
  },
  interrupted: {
    owner: "Check interrupted renewal",
    client: "We need to check your last renewal. Contact us before trying again. Keep your original account.",
  },
};

function InvitationMessage({brand, quizzes, returning, disabled, pilotRole, restoredPilot, setupHeld, matchReference, accessStep}: {
  quizzes: Dashboard["templates"]; brand: InvitationBrand; returning: boolean; disabled: boolean; setupHeld?: boolean; matchReference: boolean;
  accessStep?: keyof typeof accessSteps;
  pilotRole?: ClientInvitation["pilotRole"]; restoredPilot?: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [feedback,setFeedback] = useState("");
  const [selected,setSelected] = useState("");
  const quiz = quizzes.find(q => quizFragment(q) === selected);
  const pilotStep = pilotRole === "pack_review" ? "Review pack prices in Credits & account. Wait for approval before buying."
    : pilotRole === "quiz_only" ? "This is a quiz-only account. There’s nothing to buy." + (returning ? " See Credits & account for your balance." : "")
    : undefined;
  const paidNotice = "AI builds use paid credits. Check with us before buying a pack.";
  const guidance = returning
    ? "Check Credits & account for your balance and purchases. If your work is missing, contact us before starting over."
    : "Setup is free. Your workspace starts with 0 credits. If we shared a template, open Your apps to try it. "+paidNotice;
  const quizStep = returning
    ? "Try a shared quiz for free."
    : "Setup is free. You start with 0 credits. Open Your apps to try a shared quiz for free." + (pilotRole === "pack_review" ? " AI builds use paid credits." : "");
  const withQuiz = [
    returning ? "" : "Setup is free. You start with 0 credits.",
    returning ? quizReturnSteps(quiz?.version ?? 1)
      : "In Your apps, choose “Try this quiz” to customize it for free. If it’s missing, ask us for a new link.",
    pilotRole === "pack_review" ? "AI builds use paid credits." : "",
    pilotStep ?? (returning ? "Check Credits & account before buying a pack." : paidNotice),
  ].filter(Boolean).join("\n");
  const message = (restoredPilot ? [
    "Review your account with "+brand.name+".",
    workspaceAddress(),
    "Choose Continue securely with the same verified account. If you see Check account, use it to confirm who is signed in.",
    "This copy comes from a backup. If your workspace is here, check Your apps and Credits & account. If anything is missing, share your account reference with us privately.",
    "You can’t create a new workspace here. Checkout stays closed after a restore. Don’t pay again.",
    "Need help? Contact "+brand.support,
  ] : setupHeld ? [
    "Let’s check your workspace setup with "+brand.name+".",
    workspaceAddress(),
    "Choose Continue securely and use the same verified account. Choose Check workspace status. If you still need help, share your account reference privately with us.",
    "Contact "+brand.support,
  ] : accessStep ? [
    "Workspace access at "+brand.name+".",
    workspaceAddress(),
    "Choose Continue securely with the same verified account.",
    accessSteps[accessStep].client,
    "Don’t buy credits to restore access. Need help? Contact "+brand.support,
  ] : [
    quiz && returning ? "Your quiz in "+brand.name+" · Version "+quiz.version :
    quiz ? "Here’s a free quiz to customize in "+brand.name+"." :
      returning ? "Welcome back to "+brand.name+"." : pilotStep ? "You’re invited to try "+brand.name+"." : "You’re invited to build apps with "+brand.name+".",
    workspaceAddress() + (quiz ? quizFragment(quiz) : ""),
    matchReference
      ? "Choose Continue securely with the invited account. Verify your email if asked. Choose Copy reference and share it with us privately. Once we confirm it matches, choose Create workspace."
      : returning
        ? "Choose Continue securely and use the same verified account as before. Open Your apps to find saved work or finish setup if prompted."
        : "Choose Continue securely. Use the account we invited and verify your email if asked. Then choose Create workspace.",
    "Already signed in? Check the email on the setup screen or choose Check account before continuing.",
    quiz ? withQuiz : returning && !matchReference && !quizzes.length
      ? "Check Your apps and Credits & account. If a purchase or build is missing, contact us before paying or trying again."
      : pilotStep ? quizStep+" "+pilotStep : guidance,
    "Need help? Contact "+brand.support,
  ]).join("\n\n");
  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      setFeedback("Message copied. Send it privately to the client.");
    } catch {
      field.current?.focus();
      field.current?.select();
      setFeedback("Copy the selected message manually, then send it privately.");
    }
  }
  return <details className={s.invitationMessage} onToggle={()=>setFeedback("")}>
    <summary>{setupHeld || accessStep ? "Preview support message" : returning ? "Preview return message" : "Preview invitation"}</summary>
    <div>
      {!!quizzes.length && <div className={s.invitationQuiz}>
        <label>Start with a quiz
          <select value={quiz ? selected : ""} disabled={disabled}
            onChange={event=>{setSelected(event.target.value); setFeedback("");}}>
            <option value="">Workspace only</option>
            {quizzes.map(q=><option key={q.id} value={quizFragment(q)}>{q.title} · v{q.version}</option>)}
          </select>
        </label>
        <small role="status">{quiz
          ? "The message links to version "+quiz.version+". If you update the quiz, copy a new message."
          : "Only quizzes already shared with this client appear here."}</small>
      </div>}
      <textarea ref={field} aria-label="Message to client" readOnly rows={9} value={message} />
      <div className={s.buttons}>
        <button className={s.secondary} type="button" disabled={disabled} onClick={copy}>
          <Copy size={15} aria-hidden="true"/>Copy message
        </button>
        <small role="status">{feedback}</small>
      </div>
    </div>
  </details>;
}

function ClientInvitations({invitations, report, loadedAt, disabled, onChange, onNotice, removalOnly, brand, restoredPilot}: {
  removalOnly?: boolean;
  restoredPilot?: boolean;
  report?: Dashboard; loadedAt?: Date;
  brand?: InvitationBrand;
  invitations: ClientInvitation[]; disabled: boolean;
  onChange: (change: {action:"invitation"; ref:string; active:boolean}, message:string)=>void;
  onNotice: (message:string)=>void;
}) {
  return <section className={s.invitations} aria-labelledby="invitation-heading">
    <h3 id="invitation-heading"><UserPlus size={17} aria-hidden="true"/>Client invitations</h3>
    {removalOnly
      ? <p>You can still remove access. New invitations and other changes require an active plan.</p>
      : <>
        {brand && <section className={s.invitationCheck} aria-label="Check client sign-in">
          <p>Open this link in a private window to check sign-in for <strong><bdi>{brand.name}</bdi></strong>.</p>
          <WorkspaceLink onNotice={onNotice}/>
          <p>Invitations and <a href="/help#setup-support" className={s.inviteLink} target="_blank" rel="noopener noreferrer">Client help<ArrowUpRight size={14} aria-hidden/></a> use <strong><bdi>{brand.support}</bdi></strong>.</p>
          {brand.support.toLowerCase() === "support@overskill.com" && <p>That’s the default inbox. To use your own, save your support email in Builder before inviting clients.</p>}
        </section>}
        <p>Invite a client to grant access. Preview their message and send it privately. Only their approved account can sign in. No email is sent automatically.</p>
        {!restoredPilot && invitations.some(i=>i.active && i.pilotRole && !i.memberId) &&
          <p>After the client signs in, choose <strong>Refresh creators</strong>. Check their account reference together before they create a workspace.</p>}
      </>}
    {invitations.map(slot=>{
      const {ref,label,active,memberId,previouslyInvited,pilotRole,setupHeld} = slot;
      const account = removalOnly ? undefined : memberId;
      const member = report?.members.find(m=>m.id===account);
      const accessStep = !active || removalOnly || restoredPilot || setupHeld ? undefined
        : member?.paused ? "paused"
        : member?.state === "expired" ? member.recovery === "lookup" ? "interrupted" : "expired"
        : undefined;
      const role = removalOnly || restoredPilot || setupHeld || accessStep || slot.quizShortcutHeld ? undefined : pilotRole;
      const matchReference = active && !!role && (!account || member?.state==="unprovisioned");
      const returning = previouslyInvited || !!account;
      const action = active ? "Remove access" : returning ? "Reinvite" : "Invite";
      const status = active ? (removalOnly || memberId ? "Sign-in allowed" : "Awaiting first sign-in") : (returning ? "Access removed" : "Not invited");
      return <article key={ref} className={s.invitationRow} aria-label={label} data-testid="invitation-row">
        <div className={s.invitationName}>
          <strong>{label}</strong>
          {accessStep && <div className={s.invitationStatus}>{accessSteps[accessStep].owner}</div>}
          {role && <div className={s.invitationStatus}>{role === "pack_review" ? "Pack review · approval required to buy" : "Quiz only · nothing to buy"}</div>}
          {account && !matchReference && <small id={"invited-"+account}>{account}</small>}
        </div>
        <span key={status} className={s.invitationStatus} data-active={active}>{status}</span>
        <button type="button" className={active ? s.secondary : s.cta} disabled={disabled}
          aria-label={active ? "Remove access for "+label : action+" "+label}
          aria-describedby={account ? "invited-"+account : undefined}
          onClick={()=>{
            const reference = account ? "\n\nAccount reference "+account : "";
            if (active && !window.confirm("Remove builder access for "+label+"?"+reference+"\n\nThis signs the client out and blocks new sign-ins. Apps, credits and published sites stay in place. Pending work and checkouts can still finish.")) return;
            onChange({action:"invitation",ref,active:!active}, active
              ? "Removed builder access for "+label+"."
              : label+" can sign in. Preview the message below and send it privately.");
          }}>{action}</button>
        {account && matchReference && <p className={s.referenceCheck}>
          Match this full reference privately with the client before they choose <strong>Create workspace</strong>.
          <small id={"invited-"+account}>{account}</small>
        </p>}
        {active && !removalOnly && brand && report && <InvitationMessage
          key={loadedAt?.getTime()} quizzes={invitationQuizzes(slot,report)} accessStep={accessStep}
          brand={brand} returning={!!account} disabled={disabled} pilotRole={role} restoredPilot={restoredPilot} setupHeld={setupHeld} matchReference={matchReference}/>}
      </article>;
    })}
  </section>;
}

class MissingClient extends Error {}
class InvalidTemplate extends Error {}
class StaleTemplate extends Error {}
class InvalidSettings extends Error {}
class StaleSettings extends Error {}
// A draft belongs only to this active installation. A first sign-in can
// advance its revision without changing the workspace or the plan.
function sameActiveBuilder(current: Dashboard, next: Dashboard) {
  return current.status === "active" && next.status === "active" &&
    current.teamId === next.teamId && current.plan === next.plan &&
    current.restoredPilot === next.restoredPilot && !!current.invitations === !!next.invitations &&
    Number.isSafeInteger(next.revision) && next.revision >= current.revision && Array.isArray(next.templates);
}

async function request(path: string, id?: string, data?: object) {
  const response = await fetch(path, {
    method: data ? "POST" : "GET", cache: "no-store", redirect: "error",
    headers: { ...(id && {"X-Open-Overskill-Customer":id}), ...(data && {"Content-Type":"application/json"}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  const body = await response.json();
  if (response.status === 404 && body.code === "account_not_found" && data && "action" in data && data.action === "find_account") {
    throw new MissingClient("No client matches that reference in this builder.");
  }
  if (!response.ok && data && "action" in data && data.action === "settings") {
    // Only these explicit pre-write failures leave an editable form. Access
    // errors and uncertain responses must still clear the dashboard.
    if (response.status === 409 && body.code === "stale_settings") throw new StaleSettings();
    if (response.status === 400 && ["invalid_setting","invalid_settings","invalid_limit","invalid_brand","invalid_logo"].includes(body.code)) {
      const field = body.code === "invalid_setting" && fields.find(key=>body.error?.startsWith("Check "+key+"."));
      const message = field
        ? "Check "+settingLabels[field]+". Use plain text on one line and remove tabs or extra spaces."
        : body.error || "Review the builder settings.";
      throw new InvalidSettings(message+" Your changes are still in this tab.");
    }
  }
  if (!response.ok && data && "action" in data && (data.action === "tracker" || data.action === "withdraw_tracker")) {
    if (response.status === 409 && ["stale_settings","stale_tracker","stale_template"].includes(body.code)) throw new StaleTemplate();
    if (response.status === 400 || (response.status === 409 && body.code === "tracker_limit")) {
      throw new InvalidTemplate(body.error || "Check the tracker wording and selected clients.");
    }
  }
  if (!response.ok && data && "action" in data && (data.action === "template" || data.action === "extend_audience")) {
    if (response.status === 400 && body.code === "invalid_audience") {
      throw new InvalidTemplate("This quiz wasn’t published. Refresh accounts, check each reference and remove unavailable recipients. Your wording is still in this tab.");
    }
    if (response.status === 400) throw new InvalidTemplate(body.error || "Review the template fields.");
    // A known version conflict did not write anything. Preserve edits in this
    // tab only. An identity or access error must still clear the dashboard.
    if (response.status === 409 && ["stale_settings","stale_template"].includes(body.code)) throw new StaleTemplate();
    if (response.status === 409 && body.code === "template_limit") {
      throw new InvalidTemplate("This quiz wasn’t published. Download draft to keep your wording. Free a library slot before importing it.");
    }
  }
  if (!response.ok) throw new Error(body.error || "Unable to confirm access. Reload to check your session.");
  return body;
}

// A color preset and its optional hex override are a single choice. Logo
// uploads stay in memory separately from the server's saved image.
const settingLabels = {
  name:"Builder name", mark:"Initials", logo:"Agency logo", welcome:"Sign-in headline",
  color:"Brand color", assistant:"Assistant name", instructions:"Design instructions",
  support:"Support email", appLimit:"Saved apps", dailyLimit:"Builds per day",
} satisfies Record<Exclude<keyof Settings,"customColor">, string>;
type Setting = keyof typeof settingLabels;
const fields = Object.keys(settingLabels) as Setting[];
function settingValue(settings: Settings, key: Setting) {
  return key === "color" && settings.customColor ? settings.color+" · "+settings.customColor : settings[key];
}
function takeSavedValues(draft: Settings, saved: Settings, keys: Setting[]) {
  const next = {...draft};
  for (const key of keys) {
    Object.assign(next, {[key]:saved[key]});
    if (key === "color") next.customColor = saved.customColor;
  }
  return next;
}
type SaveReview = { message:string; changed?:Setting[]; conflicts?:Setting[] };

function ActivationDraft({teamId, pending}: {teamId: number; pending: boolean}) {
  const subject = pending ? "White label activation" : "White label eligibility";
  const message = pending
    ? `Please confirm activation and the approved number of creators for operator workspace ${teamId}. What steps remain before I invite clients?`
    : `Please confirm whether operator workspace ${teamId} qualifies for white label. Which plan and terms apply, and how many creators can I invite?`;
  return <SalesDraft subject={subject} message={message}/>;
}

type TrackerDraft = {source?: ManagedTracker; title:string; lines:string; recipients:string[]};
const sampleClient = "Sample Client";

function trackerWording(title:string, lines:string) {
  const steps = lines.replace(/\r\n/g,"\n").replace(/\n$/,"").split("\n").map(line=>line.replace(/^[-•] /,""));
  if (!validPublicText(title,47) || steps.some(step=>!validPublicText(step,90))) return null;
  return parseTracker([trackerStart,"Client: "+sampleClient,"Title: "+title,...steps.map(step=>"- "+step)].join("\n"));
}

function TrackerLibrary({report, operator, busy, initialDraft, onDirty, onOpen, onReview, onChange}:{
  initialDraft?: TrackerDraft;
  report:Dashboard; operator:string; busy:boolean;
  onDirty:(dirty:boolean)=>void; onOpen:()=>void;
  onReview:(revision:number)=>Promise<Dashboard|undefined>;
  onChange:(change:object,message:string)=>Promise<string|{stale:true}|undefined>;
}) {
  const [draft,setDraft] = useState<TrackerDraft | undefined>(initialDraft);
  const [withdraw,setWithdraw] = useState<ManagedTracker>();
  const [reading,setReading] = useState(false);
  const [error,setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const trackers = report.trackers ?? [];
  const full = trackers.length >= 12;
  const clients = report.members.filter(m=>m.id!==operator && !m.paused);
  const names = (ids:string[])=>ids.map(id=>report.members.find(m=>m.id===id)?.name ?? "Unavailable client").join(", ");
  const source = draft?.source;
  const opened = !!draft;
  useEffect(()=>{
    if (opened) title.current?.focus();
    else if (withdraw) confirm.current?.focus();
    else heading.current?.focus();
  },[opened,withdraw]);
  function open(next?:TrackerDraft, dirty=false) {
    onOpen(); setError(""); setWithdraw(undefined); setDraft(next); onDirty(dirty);
  }
  async function importFile(file:File) {
    onOpen(); setReading(true); setError("");
    try {
      if (!/\.tracker\.txt$/i.test(file.name) || file.size>4096) throw new Error();
      const text = new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer()).replace(/\r?\n$/,"");
      const parts = text.split(/\r?\n/);
      const parsed = parseTracker(text);
      if (parts[1]!=="Client: "+sampleClient || parsed?.client!==sampleClient ||
          !validPublicText(parts[2].slice(7),47) || parts.slice(3).some(line=>!validPublicText(line.slice(2),90))) throw new Error();
      open({title:parsed.title,lines:parsed.steps.join("\n"),recipients:[]},true);
    } catch {
      setError("Choose a .tracker.txt file with “Client: Sample Client”, a short title and 2–6 different steps. Leave out client details and links.");
    } finally { setReading(false); }
  }
  const stale = source && !trackers.some(t=>t.id===source.id && t.version===source.version);
  const wording = draft && trackerWording(draft.title,draft.lines);
  const titleKey = (s:string) => s.normalize().toLowerCase().replace(/\s+/gu," ");
  const duplicate = wording && trackers.some(t=>t.id!==source?.id && titleKey(t.title)===titleKey(wording.title));
  const validAudience = draft && draft.recipients.length>0 && draft.recipients.length<=2 &&
    draft.recipients.every(id=>clients.some(m=>m.id===id));
  const unchanged = draft && source && wording && source.title===wording.title && source.steps.join("\n")===wording.steps.join("\n") &&
    source.recipients.length===draft.recipients.length && source.recipients.every(id=>draft.recipients.includes(id));
  const canShare = !busy && !stale && !duplicate && !unchanged && validAudience && wording && (source || !full);
  async function save(change:object,message:string) {
    if (busy) return;
    setError("");
    const result = await onChange(change,message);
    if (typeof result==="string") setError(result);
    else if (result?.stale) {
      const latest = await onReview(report.revision);
      if (!latest) return;
      setWithdraw(undefined);
      setDraft(d=>d && {...d,recipients:[]});
      setError(draft ? "Nothing was shared. We refreshed the library. Check your wording and choose clients again."
        : "Nothing was withdrawn. Review the latest version before trying again.");
    }
  }
  return <section id="tracker-library" className={s.trackers} aria-label="Tracker library" aria-busy={busy || reading}>
    {!draft ? <div className={s.card}>
      <h2 tabIndex={-1} ref={heading}>Progress trackers</h2>
      <p>Give clients a checklist they can adapt under your brand. Each client adds their own business name and builds a separate demo app.</p>
      <div className={s.buttons}>
        <button type="button" className={s.cta} disabled={busy || reading || full || !!withdraw}
          onClick={()=>open({title:"",lines:"",recipients:[]})}>New tracker</button>
        <button type="button" className={s.secondary} disabled={busy || reading || full || !!withdraw}
          onClick={()=>picker.current?.click()}><Upload size={16} aria-hidden/>Import tracker</button>
        <input type="file" className={s.filePicker} id="tracker-file" aria-label="Import tracker file" ref={picker}
          accept=".txt,text/plain" disabled={busy || reading || full || !!withdraw} onChange={e=>{
            const file=e.currentTarget.files?.[0]; e.currentTarget.value="";
            if (file) void importFile(file);
          }}/>
      </div>
      <small>{full ? "Your library is full. Withdraw a tracker before adding another."
        : "Use a .tracker.txt file from the agency demo. Review the wording and choose clients before sharing."}</small>
      {error && <p role="alert" className={s.templateError}>{error}</p>}
      <h3 className={s.libraryHeading}>Shared trackers · {trackers.length} of 12</h3>
      {!trackers.length && <p>Start with something you repeat for clients, like a first visit or a project kickoff.</p>}
      {trackers.map(t=><article key={t.id} className={s.libraryEntry} aria-label={t.title}>
        <strong><bdi>{t.title}</bdi></strong>
        <small>Version {t.version} · {t.steps.length} steps · {names(t.recipients)}</small>
        {withdraw?.id===t.id ? <div className={s.saveReview}>
          <p>Withdraw this tracker from {names(t.recipients)}? They’ll lose the starting template. Apps they already built stay unchanged.</p>
          <div className={s.buttons}>
            <button type="button" className={s.secondary} ref={confirm} disabled={busy} onClick={()=>open()}>Cancel</button>
            <button type="button" disabled={busy} onClick={()=>void save({action:"withdraw_tracker",id:t.id,version:t.version},
              "Tracker withdrawn. Built apps are unchanged.")}>Confirm withdrawal</button>
          </div>
        </div> : <div className={s.buttons}>
          <button type="button" className={s.secondary} aria-label={"Edit "+t.title} disabled={busy || reading || !!withdraw}
            onClick={()=>open({source:t,title:t.title,lines:t.steps.join("\n"),recipients:t.recipients})}>Edit</button>
          <button type="button" aria-label={"Withdraw "+t.title} disabled={busy || reading || !!withdraw}
            onClick={()=>{onOpen();setError("");setWithdraw(t);}}>Withdraw</button>
        </div>}
      </article>)}
    </div> : <form id="tracker-editor" className={s.grid} onSubmit={e=>{
      e.preventDefault();
      if (!canShare || !wording) return;
      void save({action:"tracker",title:wording.title,steps:wording.steps,recipients:draft.recipients,
        ...(source && {id:source.id,version:source.version})},"Tracker shared with "+names(draft.recipients)+". Built apps are unchanged.");
    }}>
      <fieldset className={s.card} disabled={busy}>
        <h2>{source ? "Edit tracker" : "New tracker"}</h2>
        <p>Write once for any client. Use fictional examples and leave out names, contact details and links.</p>
        <label htmlFor="tracker-title">Tracker title</label>
        <input id="tracker-title" ref={title} autoComplete="off" placeholder="Your first visit" required aria-describedby="tracker-title-help"
          value={draft.title} onChange={e=>open({...draft,title:e.target.value},true)}/>
        <small id="tracker-title-help">Up to 47 characters. Choose a different title for each tracker.</small>
        <label htmlFor="tracker-steps">Steps</label>
        <textarea id="tracker-steps" rows={6} required aria-describedby="tracker-steps-help" value={draft.lines}
          placeholder={"Choose a time\nConfirm your visit\nSet a reminder"} onChange={e=>open({...draft,lines:e.target.value},true)}/>
        <small id="tracker-steps-help">Enter 2–6 different steps, one per line. Use up to 90 characters per step.</small>
        {duplicate && <p role="alert" className={s.templateError}>Another tracker has this title. Choose a different one.</p>}
        {!wording && (draft.title.length>47 || draft.lines) && <p role="status" className={s.templateError}>Check the title and each step. Use plain text and remove duplicate or empty lines.</p>}
      </fieldset>
      <div className={s.card}>
        <h2>Review and share</h2>
        {wording ? <div className={s.trackerPreview}>
          <small><bdi>{report.settings.name}</bdi> · Version {(source?.version ?? 0)+1}</small>
          <strong><bdi>{wording.title}</bdi></strong>
          <ol>{wording.steps.map(step=><li key={step}><bdi>{step}</bdi></li>)}</ol>
        </div> : <p>Your checklist will appear here when the wording is ready.</p>}
        <fieldset className={s.audience} disabled={busy || !!stale}>
          <legend>Who can use this tracker?</legend>
          <small>Choose one or two demo clients. Sharing adds the tracker to their library. It sends no messages.</small>
          {clients.length>0 ? <div className={s.accounts}>{clients.map(m=><label key={m.id}>
            <input type="checkbox" checked={draft.recipients.includes(m.id)}
              disabled={draft.recipients.length>=2 && !draft.recipients.includes(m.id)}
              onChange={e=>open({...draft,recipients:e.target.checked ? [...draft.recipients,m.id] : draft.recipients.filter(id=>id!==m.id)},true)}/>
            <span>{m.name}</span>
          </label>)}</div> : <p>Open the builder in a separate browser profile as Bob or Cara. Then refresh this list. Paused clients are unavailable.</p>}
          {draft.recipients.filter(id=>!clients.some(m=>m.id===id)).map(id=><button type="button" key={id} className={s.inline}
            onClick={()=>open({...draft,recipients:draft.recipients.filter(value=>value!==id)},true)}>Remove unavailable client</button>)}
          <button type="button" className={s.inline} onClick={()=>void onReview(report.revision)}><RefreshCw size={14} aria-hidden/>Refresh clients</button>
        </fieldset>
        {source && <p>Only selected clients will have this version. Apps already built stay unchanged.</p>}
        {stale ? <p role="alert" className={s.templateError}>This tracker changed or was withdrawn. Copy your wording before you cancel and reopen the library.</p>
          : error && <p role="alert" className={s.templateError}>{error}</p>}
        <div className={s.buttons}>
          <button type="submit" className={s.cta} disabled={!canShare}>{source ? "Share new version" : "Share tracker"}</button>
          <button type="button" className={s.secondary} disabled={busy} onClick={()=>open()}>Cancel</button>
        </div>
      </div>
    </form>}
  </section>;
}

export function Admin({exampleId, quizGuide = false, hosted = false}: {exampleId?: string; quizGuide?: boolean; hosted?: boolean}) {
  const example = findExample(exampleId);
  const [identity, setIdentity] = useState<Identity>();
  const [report, setReport] = useState<Dashboard>();
  const [draft, setDraft] = useState<Settings>();
  const builderName = useRef<HTMLInputElement>(null);
  // Undefined preserves the existing logo. Null explicitly clears it.
  const [logoChange, setLogoChange] = useState<LogoDraft | null>();
  const [decoding, setDecoding] = useState(false);
  const [logoReset, setLogoReset] = useState(0);
  const logo = logoChange === undefined ? draft?.logo : logoChange?.preview;
  const [tab, setTab] = useState("Builder");
  const [templateDirty, setTemplateDirty] = useState(false);
  const [preparedTracker, setPreparedTracker] = useState<TrackerDraft>();
  useEffect(()=>{
    if (!templateDirty || tab!=="Trackers") return;
    const leave = (e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener("beforeunload",leave);
    return ()=>window.removeEventListener("beforeunload",leave);
  },[templateDirty,tab]);
  // Kept only in this tab. The settings request must never contain quiz data.
  const [importedQuiz, setImportedQuiz] = useState<CampaignContent>();
  // A successful write resets the editor. Reviewing a newer revision must
  // keep it mounted so the agency can finish editing this exact template.
  const [templateReset, setTemplateReset] = useState(0);
  const [page, setPage] = useState(0);
  const referenceInput = useRef<HTMLInputElement>(null);
  const matchRow = useRef<HTMLElement>(null);
  // Editing or a failed search hides the last result and all its actions.
  const [filter, setFilter] = useState<string>();
  const [findError, setFindError] = useState("");
  function clearFinder() {
    setFilter(undefined); setFindError(""); setNotice("");
    if (referenceInput.current) referenceInput.current.value = "";
  }
  function findClient() {
    const target = referenceInput.current?.value.trim();
    setNotice(""); setFilter("");
    if (!isAccountReference(target)) {
      setFindError("Paste the full account reference from Credits & account.");
      referenceInput.current?.focus();
      return;
    }
    setFindError("");
    void refresh({action:"find_account",target},page,"");
  }
  useEffect(() => {
    if (findError) referenceInput.current?.focus();
    else if (filter && report?.matchPage !== undefined) {
      matchRow.current?.focus({preventScroll:true});
      matchRow.current?.scrollIntoView({block:"center", behavior:"instant"});
    }
  }, [filter, findError, report]);
  const [loadedAt, setLoadedAt] = useState<Date>();
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [review, setReview] = useState<SaveReview>();
  const reviewPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (review) reviewPanel.current?.focus();
  }, [review]);
  const conflicts = review?.conflicts ?? [];
  const nextStep = useRef<HTMLHeadingElement>(null);
  const [focusNextStep, setFocusNextStep] = useState(false);
  useEffect(() => {
    if (!focusNextStep) return;
    nextStep.current?.focus({preventScroll:true});
    nextStep.current?.parentElement?.scrollIntoView({block:"center", behavior:"instant"});
    setFocusNextStep(false);
  }, [focusNextStep]);
  const dirty = logoChange !== undefined || !!(draft && report?.settings && fields.some(key=>settingValue(draft,key)!==settingValue(report.settings,key)));
  const checkingActivation = busy && tab === "Builder" && !!report?.teamId && !dirty;
  const invalidColor = !!draft?.customColor && !/^#[0-9a-f]{6}$/i.test(draft.customColor);
  function reviewQuiz(quiz: CampaignContent) {
    if (dirty || busy || decoding || !report || report.templates.length >= 25) return;
    setImportedQuiz(quiz);
    setTemplateDirty(true);
    setNotice("");
    setTab("Templates");
  }

  async function refresh(action?: object, targetPage = 0, message = "Saved. Changes apply to new requests.") {
    setBusy(true); setNotice(""); setError(""); setReview(undefined);
    try {
      if (action && "persona" in action) await request("/api/customer/demo", undefined, action);
      const me: Identity = await request("/api/customer/me");
      setIdentity(me);
      if (!me.user || (identity?.user && me.user.id !== identity.user.id)) {
        setImportedQuiz(undefined);
        setReport(undefined); setDraft(undefined); setLogoChange(undefined);
        if (identity?.user) throw new Error("Account changed. Reload to continue.");
        return;
      }
      const change = action && !("persona" in action) ? {...action, revision:report?.revision} : undefined;
      const endpoint = "/api/operator?page="+targetPage;
      let data: Dashboard;
      try {
        data = await request(endpoint, me.user.id, change);
      } catch (error) {
        if (error instanceof InvalidSettings) { setReview({message:error.message}); return; }
        if (!(error instanceof StaleSettings) || !report || !draft) throw error;
        // First sign-in can bind a quiz invitation and advance the shared
        // revision, even when no builder setting changed. Never retry a write.
        const current: Identity = await request("/api/customer/me");
        if (current.user?.id !== me.user.id) throw new Error("Account changed. Reload to continue.");
        const latest: Dashboard = await request(endpoint, me.user.id);
        if (latest.status !== "active" || latest.teamId !== report.teamId ||
            latest.restoredPilot !== report.restoredPilot || !Number.isSafeInteger(latest.revision) || latest.revision <= report.revision) {
          throw new Error("Couldn’t confirm the latest builder settings. Reload to check access.");
        }
        const changed = fields.filter(key=>settingValue(report.settings,key)!==settingValue(latest.settings,key));
        const overlap = changed.filter(key=>key === "logo"
          ? logoChange !== undefined && (logoChange?.preview !== latest.settings.logo)
          : settingValue(draft,key)!==settingValue(report.settings,key) && settingValue(draft,key)!==settingValue(latest.settings,key));
        setReport(latest); setPage(targetPage); setLoadedAt(new Date());
        setDraft(takeSavedValues(draft,latest.settings,changed.filter(key=>key==="logo" || !overlap.includes(key))));
        if (changed.includes("logo") && !overlap.includes("logo")) setLogoChange(undefined);
        setReview({changed, conflicts:overlap, message: !changed.length
          ? "Your changes weren’t saved. We refreshed the client and template list. Review your edits and choose Save changes again."
          : overlap.length
            ? "Choose which values to use where both versions changed. Your other edits stay in this tab."
            : "We kept the newer settings alongside your edits. Review the form before saving."});
        return;
      }
      if (action && "action" in action && action.action === "find_account" && "target" in action) {
        const target = action.target;
        if (!isAccountReference(target) || !Number.isSafeInteger(data.matchPage) || !data.members?.some(m=>m.id===target)) {
          throw new Error("Couldn’t verify the matching account. Reload and find the client again.");
        }
        setFilter(target);
      }
      setReport(data); setDraft(data.settings); setPage(data.matchPage ?? targetPage);
      setLoadedAt(new Date());
      setLogoChange(undefined);
      setTemplateDirty(false);
      setPreparedTracker(undefined);
      setTemplateReset(value => value + 1);
      const savedBrand = action && "action" in action && action.action === "settings";
      const checkedActivation = !action && tab === "Builder" && !!report?.teamId && report.status === "active" && report.plan !== "demo";
      const keepQuiz = importedQuiz && report && (savedBrand || checkedActivation) && sameActiveBuilder(report,data);
      if (!keepQuiz) setImportedQuiz(undefined);
      if (keepQuiz || (savedBrand && (hosted || (quizGuide && data.plan === "demo")))) setFocusNextStep(true);
      if (checkedActivation && data.status === "active") {
        setNotice(importedQuiz && !keepQuiz
          ? "Builder access changed. Check the workspace and import your files again."
          : "Your builder is active.");
      }
      if (change || tab === "Creators") setNotice(message);
    } catch (e) {
      if (e instanceof MissingClient) { setFindError(e.message); return; }
      if (e instanceof StaleTemplate) return {stale:true} as const;
      if (e instanceof InvalidTemplate) return e.message;
      setImportedQuiz(undefined);
      setReport(undefined); setDraft(undefined); setLogoChange(undefined);
      setError(e instanceof Error ? e.message : "Could not load the dashboard.");
    } finally { setBusy(false); }
  }
  async function templatePage(index:number) {
    if (!identity?.user || !report) throw new Error("Sign in again to check your templates.");
    const latest: Dashboard = await request("/api/operator?page="+index, identity.user.id);
    if (!sameActiveBuilder(report,latest)) {
      throw new Error("Couldn’t confirm the same active builder. Reload to check access.");
    }
    return latest;
  }
  async function reviewTemplate(minimumRevision:number) {
    setBusy(true); setNotice(""); setReview(undefined);
    try {
      const me: Identity = await request("/api/customer/me");
      if (!me.user || me.user.id !== identity?.user?.id) throw new Error("Account changed. Reload to continue.");
      const latest = await templatePage(0);
      if (latest.revision < minimumRevision) throw new Error("Couldn’t confirm the latest templates. Reload to check access.");
      setIdentity(me); setReport(latest); setDraft(latest.settings); setPage(0); setLoadedAt(new Date());
      return latest;
    } catch (e) {
      setReport(undefined); setDraft(undefined); setLogoChange(undefined); setTemplateDirty(false);
      setError(e instanceof Error ? e.message : "Couldn’t confirm administrator access.");
    } finally { setBusy(false); }
  }
  useEffect(() => {
    // The quiz editor opens this view in a separate tab. Only route on
    // first load so changing a fragment can't replace an unsaved draft.
    const invitations = window.location.hash === "#creators";
    if (invitations) setTab("Creators");
    void refresh().then(() => { if (invitations) setFocusNextStep(true); });
  }, []);
  const edit = (update: Partial<Settings>) => {
    if (!conflicts.length) setReview(undefined);
    setNotice(""); setDraft(d => d && {...d, ...update});
  };
  function updateLogo(next: LogoDraft | null) {
    if (!conflicts.length) setReview(undefined);
    setNotice("");
    setLogoChange(next === null && !report?.settings.logo ? undefined : next);
  }
  const active = report?.status === "active";
  const demoTrackers = !hosted && report?.plan==="demo" && identity?.user;
  // A Billing link alone tells us neither whether someone paid nor why access is paused.
  const reviewBilling = report?.status === "contact_sales" && report.upgradeUrl === "https://www.overskill.com/account/billing";
  return <main className={s.shell}>
    <header className={s.top}><a href="/white-label"><ArrowLeft size={15}/> White label</a><div><a href="/workspace">{hosted ? "Account" : "Open builder"} <ArrowUpRight size={15}/></a><ThemeToggle /></div></header>
    <div className={s.wrap}>
      <div className={s.kicker}>Operator console</div>
      <h1>Builder settings</h1>
      {identity?.user && <p>{identity.user.name} · {report?.plan === "demo" ? "Local demo · No payments or live changes" : report?.teamId ? "Operator workspace "+report.teamId+" · "+(report.plan || "Review plan") : "Administrator sign-in"}</p>}
      {error && <div role="alert" className={s.card}><p>{error}</p><a className={s.cta} href="/admin">Reload settings</a> <a href="/workspace">Switch account</a></div>}
      {busy && !report && <p role="status">Checking your access…</p>}
      {identity && !identity.user && !busy && <div className={s.card}><h2>Sign in to manage your builder</h2>
        <p>{quizGuide && identity.demoAvailable
          ? "Alice runs this demo agency. Set the builder brand here, then share your quiz with Bob, a sample client. Keep your quiz tab open."
          : "Use the administrator identity configured for this installation."}</p>
        {identity.demoAvailable ? <button className={s.cta} onClick={() => void refresh({persona:"alice"})}>Explore as Alice <ChevronRight size={16}/></button> :
          identity.loginAvailable ? <a className={s.cta} href="/api/customer/login?return=admin">Sign in securely</a> : <a href="/white-label#setup">Connect identity first</a>}</div>}
      {report?.restoredPilot && <section id="restored-pilot" className={s.recoveryNotice} role="status">
        <h2>Restored pilot</h2>
        <p>New workspaces, purchases, app builds, edits and publishing stay closed on this copy. Reinviting a client lets them review saved work without restoring spending approval.</p>
        <p>Check the client list, pauses and outstanding payments with your support team before you reinvite anyone.</p>
        <a className={s.inline} href="/help#restored-pilot">Recovery help <ChevronRight size={15} aria-hidden="true"/></a>
      </section>}
      {report && !active && <section className={s.card} aria-busy={busy}>
        {report.restoredPilot ? <p>Client invitations need an active plan. You can still remove access while support checks the plan. A plan change won’t reopen purchases or builds on this copy.</p> : <>
          {reviewBilling ? <>
            <h2 aria-live="polite">Check this workspace’s billing</h2>
            <p>Sign in to Overskill as the administrator of workspace <strong>{report.teamId}</strong> and select it first. If you see a different or new workspace, stop and contact support.</p>
            <p>Check your subscription and pending payments. <strong>Don’t pay twice.</strong> If your plan ended, confirm the terms with Sales before restarting it in the same workspace. Once Billing confirms your plan, return to Admin and choose Check activation.</p>
          </> : <>
            <h2 aria-live="polite">{report.status === "unavailable" ? "We couldn’t verify your plan" : report.status === "approval_required" ? "Your plan qualifies. Activation is pending." : "Choose an eligible operator plan"}</h2>
            <p>{report.status === "unavailable" ? <>Check your connection and try again. If the problem persists, <a className={s.inline} href="mailto:support@overskill.com">contact support</a>. Avoid making another purchase.</> : report.status === "approval_required"
              ? "No additional purchase is needed. Request activation for this workspace, then check again after approval."
              : "Confirm eligibility with Sales first. Already subscribed or waiting for confirmation? Check Billing for this workspace. Don’t pay twice."}</p>
          </>}
          <p>Clients with current workspace access can review saved work and receipts. New builds, edits and purchases are paused. If client access expires, restore the agency plan first, then ask the client to verify their account and renew access.</p>
          {!busy && !reviewBilling && (report.status === "contact_sales" || report.status === "approval_required") && report.teamId &&
            <ActivationDraft teamId={report.teamId} pending={report.status === "approval_required"}/>}
          {!busy && !reviewBilling && report.status === "contact_sales" && (report.upgradeUrl
            ? <p>Sign in to Overskill as the administrator of workspace <strong>{report.teamId}</strong> and select it first. If a different or new workspace appears, stop and contact support. Before paying, confirm the amount, billing period and renewal terms. Return here to check activation.</p>
            : <p>No verified link is available. Ask Sales to confirm the purchase path for workspace {report.teamId} before paying.</p>)}
        </>}
        <div className={s.buttons}>
          {!report.restoredPilot && !busy && report.status === "contact_sales" && report.upgradeUrl && <a className={reviewBilling ? s.cta : s.secondary} href={report.upgradeUrl} target="_blank" rel="noopener noreferrer">{reviewBilling ? "Review billing" : "Review Ultra"} <ArrowUpRight size={15}/></a>}
          <button className={s.secondary} disabled={busy} onClick={() => void refresh()}><RefreshCw size={15}/>{busy ? "Checking…" : "Check activation"}</button>
          <a href="/white-label">View requirements</a>
        </div>
        {!report.restoredPilot && !busy && reviewBilling && report.teamId &&
          <details className={s.invitationMessage}>
            <summary>New to white label or unsure about your plan? Ask Sales</summary>
            <ActivationDraft teamId={report.teamId} pending={false}/>
          </details>}
        {notice && <p role="status">{notice}</p>}
        {!!report.invitations?.length && <ClientInvitations invitations={report.invitations} disabled={busy} removalOnly
          onChange={(change,message)=>void refresh(change,page,message)} onNotice={setNotice}/>}
      </section>}
      {active && draft && report && <>
        <nav className={s.tabs} aria-label="Administration">{[["Builder",Settings2],["Templates",PanelsTopLeft],...(demoTrackers ? [["Trackers",ListChecks]] : []),["Creators",Users],["Activity",History]].map(([label,Icon]) =>
          <button key={String(label)} disabled={busy || decoding || ((label==="Templates" || label==="Trackers") && dirty)} aria-pressed={tab===label} onClick={()=>{
            if (tab === label) return;
            if (importedQuiz && label === "Templates" && report.templates.length < 25) return reviewQuiz(importedQuiz);
            if ((templateDirty || importedQuiz) && !window.confirm(tab==="Trackers" ? "Discard your unsaved tracker changes?" : "Discard your unsaved template changes?")) return;
            setImportedQuiz(undefined);
            setPreparedTracker(undefined);
            setTemplateDirty(false); setTab(String(label)); clearFinder();
          }}><Icon size={16}/>{String(label)}</button>)}</nav>
        <div role="status" className={s.feedback}>{checkingActivation ? "Checking operator access…" : busy ? "Saving or refreshing…" : notice || (dirty ? "Save or discard your changes before managing templates or access." : "")}</div>
        {tab === "Builder" ? <form className={s.grid} onSubmit={e=>{
          e.preventDefault();
          if (busy || decoding || !dirty || invalidColor || conflicts.length) return;
          const {logo: _saved, ...settings} = draft;
          const logoPixels = logoChange === null ? null : logoChange?.pixels;
          void refresh({action:"settings", settings, logoPixels});
        }}>
          <fieldset disabled={busy || decoding} className={s.card}>
            {example && report.plan === "demo" && <section className={s.example}>
              <div className={s.kicker}>Local walkthrough · {example.audience}</div>
              <h2>{quizGuide ? "Share your quiz with a client" : example.title}</h2>
              <p>{quizGuide
                ? <>Keep your brand, or load the sample and choose <strong>Save changes</strong> to replace your brand, logo and design instructions.</>
                : "Load the sample brand into this form, then review and save. Your limits and help address stay the same."}</p>
              <button type="button" className={s.secondary} onClick={()=>{
                const {name,mark,welcome,color,assistant,instructions} = example;
                updateLogo(null); setLogoReset(value => value + 1);
                edit({name,mark,color,customColor:undefined,assistant,
                  welcome:quizGuide ? "What would you like to help visitors choose?" : welcome,
                  instructions:quizGuide ? "Design a short quiz with a clear result and next step for each answer. Use fictional examples and accessible controls." : instructions});
              }}>Load {example.name}</button>
              {quizGuide ? !dirty && <div className={s.quizNext}>
                <h3 tabIndex={-1} ref={nextStep}>{report.settings.name} · Set up your demo client</h3>
                <p>Open this link in a private window to try the client’s side.</p>
                <WorkspaceLink/>
                <p>Choose <strong>Continue as Bob</strong> and create a demo workspace. Find Bob’s account reference in <strong>Credits &amp; account</strong>.</p>
                <p>Back here as Alice, choose <strong>Import quiz</strong> in Templates and select your downloaded offline quiz.</p>
                <button type="button" className={s.cta} onClick={()=>{ setNotice(""); setTab("Templates"); }}>
                  Continue to Templates <ChevronRight size={16} aria-hidden/>
                </button>
              </div> : report.settings.name === example.name && !dirty && <p>Open <a className={s.inline} href="/workspace">/workspace</a> in a private window. Continue as Bob and choose <strong>{example.title}</strong>. Try the edit, publish the demo and sign back in.</p>}
            </section>}
            <h2>Brand & experience</h2>
            {!importedQuiz && <BrandTransfer key={report.revision + "-" + dirty} saved={report.settings} onOpen={()=>setNotice("")}
              allowPair={!quizGuide && report.templates.length < 25} onQuiz={reviewQuiz}
              disabled={dirty || !!conflicts.length} onPreview={(profile,quiz)=>{
                if (busy || decoding || dirty || conflicts.length) return;
                setImportedQuiz(quiz);
                edit({...profile, customColor:profile.customColor});
                setNotice("Brand loaded in preview. Review the form, then save or discard your changes.");
                requestAnimationFrame(()=>builderName.current?.focus());
              }}/>}
            {importedQuiz && <section className={s.quizNext} aria-labelledby="quiz-handoff">
              <h3 id="quiz-handoff" tabIndex={-1} ref={nextStep}>Private quiz · <bdi>{importedQuiz.title}</bdi></h3>
              {report.templates.length >= 25 ? <p>Your library is full. Make room in Templates and import the quiz again.</p>
                : dirty || decoding ? <p>Save your brand to continue. The quiz stays in this tab with no clients selected. Discard removes both previews.</p>
                : <>
                  <p>Review all {importedQuiz.choices.length} answers next. The quiz has no audience and hasn’t been shared.</p>
                  <button type="button" className={s.cta} onClick={()=>reviewQuiz(importedQuiz)}>
                    Review quiz <ChevronRight size={16} aria-hidden/>
                  </button>
                </>}
              {!dirty && <button type="button" className={s.inline} onClick={()=>{
                setImportedQuiz(undefined); setNotice("Quiz removed from this tab. Your saved settings are unchanged.");
                builderName.current?.focus();
              }}>Dismiss quiz</button>}
            </section>}
            <details className={s.presets}><summary>Start with a template</summary>
              <small>Choose a starting point for the headline, assistant, color and design instructions. Review the preview before saving.</small>
              <div className={s.buttons}>{Object.entries(presets).map(([label,values])=>
                <button type="button" key={label} className={s.secondary} onClick={()=>edit({...values,customColor:undefined})}>{label}</button>)}</div>
            </details>
            <div className={s.row}><label>Builder name<input ref={builderName} required maxLength={36} value={draft.name} onChange={e=>edit({name:e.target.value})}/></label>
            <label>Initials<input placeholder="OS" maxLength={3} value={draft.mark} onChange={e=>edit({mark:e.target.value})}/></label></div>
            {report.plan === "demo" && <small>New demo builds and edits use your saved builder name. A published demo keeps its previous name until the client publishes the updated app.</small>}
            <div data-brand={draft.color} style={brandStyle(draft)}>
              <LogoEditor key={report.revision + "-" + logoReset} logo={logo} initials={draft.mark}
                onChange={updateLogo} decoding={decoding} onDecoding={setDecoding}/>
            </div>
            <label>Sign-in headline<input required maxLength={80} value={draft.welcome} onChange={e=>edit({welcome:e.target.value})}/></label>
            <div className={brand.color}>
              <label htmlFor="brand-hex">Brand hex color</label>
              <div className={brand.colorRow}>
                <div className={brand.exact}>
                  <input id="brand-hex" type="text" maxLength={32} pattern="#[0-9a-fA-F]{6}" placeholder="#7252db"
                    spellCheck={false} autoCapitalize="none" autoComplete="off" aria-invalid={invalidColor}
                    aria-describedby={invalidColor ? "brand-color-error" : "brand-color-help"}
                    value={draft.customColor ?? ""} onChange={e=>edit({customColor:e.target.value || undefined})}/>
                  <input type="color" aria-label="Choose brand color"
                    value={!invalidColor && draft.customColor ? draft.customColor : palettes[draft.color][0]}
                    onChange={e=>edit({customColor:e.target.value})}/>
                </div>
                <div className={s.colors} role="group" aria-label="Accent color">
                  {Object.entries(palettes).map(([name,[hex]])=>{
                    const selected = !draft.customColor && draft.color===name;
                    return <button key={name} type="button" aria-label={name} title={name} aria-pressed={selected}
                      style={{backgroundColor:hex}} onClick={()=>edit({color:name as Settings["color"],customColor:undefined})}>
                      {selected && <Check size={18}/>}
                    </button>;
                  })}
                </div>
              </div>
              {invalidColor && <small id="brand-color-error" role="alert" className={brand.error}>Enter # and six hex digits, like #7252db, or clear the field to use a preset.</small>}
              <small id="brand-color-help">This color applies to your builder and help center. Campaigns start with the {draft.color} preset. Clients can choose their own.</small>
            </div>
            <label>Assistant name<input required maxLength={28} value={draft.assistant} onChange={e=>edit({assistant:e.target.value})}/></label>
            <label>Design instructions<input placeholder="Use clear headings and generous spacing." maxLength={500} value={draft.instructions} onChange={e=>edit({instructions:e.target.value})}/></label>
            <small>Use one line. Sent with each new build and edit. Keep private data and credentials out.</small>
            <label>Support email<input required type="email" pattern="[a-zA-Z0-9._+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}" maxLength={160} value={draft.support} onChange={e=>edit({support:e.target.value})}/></label>
            <hr/><h2>Per-creator limits</h2>
            <div className={s.pair}><label>Saved apps<input required type="number" min="1" max="100" value={draft.appLimit || ""} onChange={e=>edit({appLimit:Number(e.target.value)})}/></label>
            <label>Builds per day<input required type="number" min="1" max="1000" value={draft.dailyLimit || ""} onChange={e=>edit({dailyLimit:Number(e.target.value)})}/></label></div>
            <small>Each build or edit counts once. The daily count resets at midnight UTC. Lowering limits keeps existing apps and credits.</small>
            {review && <div id="builder-save-review" ref={reviewPanel} tabIndex={-1} role="alert" className={s.saveReview}>
              {!!review.changed?.length && <h3>Review newer settings</h3>}
              <p>{review.message}</p>
              {review.changed?.map(key=><div key={key} className={s.reviewField}>
                <strong>{settingLabels[key]}</strong>
                <span>Saved · {key !== "logo" ? settingValue(report.settings,key) || "None" : report.settings.logo
                  ? <img src={report.settings.logo} width={36} height={36} alt="Saved agency logo"/>
                  : "No logo"}</span>
                {conflicts.includes(key) && <span>Your edit · {key !== "logo" ? settingValue(draft,key) || "None" : logo
                  ? <img src={logo} width={36} height={36} alt="Unsaved agency logo"/>
                  : "No logo"}</span>}
              </div>)}
              {!!conflicts.length && <div className={s.buttons}>
                <button type="button" className={s.secondary} onClick={()=>setReview(undefined)}>Keep my edits</button>
                <button type="button" className={s.secondary} onClick={()=>{
                  setDraft(takeSavedValues(draft,report.settings,conflicts));
                  if (conflicts.includes("logo")) setLogoChange(undefined);
                  setReview(undefined);
                }}>Use saved values</button>
              </div>}
            </div>}
            <div className={s.buttons}><button className={s.cta} disabled={!dirty || invalidColor || !!conflicts.length}>Save changes</button><button type="button" disabled={!dirty && !review} onClick={()=>{
              setDraft(report.settings); setLogoChange(undefined); setLogoReset(value => value + 1); setNotice(""); setReview(undefined); setImportedQuiz(undefined);
            }}>Discard</button></div>
          </fieldset>
          <aside className={s.side} data-brand={draft.color} style={brandStyle(draft)}>
            <div className={s.card}>
              <div className={s.kicker}>Brand preview</div>
              <div className={s.preview}>
                <strong>{logo ? <LogoPreview src={logo}/> : <b>{draft.mark || "‹/›"}</b>}{draft.name}</strong>
                <h2>{draft.welcome}</h2>
                <div className={s.assistant}><Sparkles size={16} aria-hidden="true"/>Assistant · {draft.assistant || "Choose a name"}</div>
                <small>Powered by Overskill</small>
              </div>
              {importedQuiz ? <small>Saving the builder brand keeps the quiz private.</small>
                : !hosted ? <small>Save your changes, then choose Open builder to see your brand in the workspace.</small>
                : busy || decoding || dirty ? <small>Only you can see these edits until you save.</small>
                : <section className={s.quizNext} aria-labelledby="client-sign-in">
                  <h3 id="client-sign-in" tabIndex={-1} ref={nextStep}>Check client sign-in</h3>
                  <p>Copy the link and open it in a private window to see how clients sign in to <strong>{report.settings.name}</strong>. This window stays signed in as administrator.</p>
                  <WorkspaceLink/>
                  <p>{!report.invitations
                    ? "Ask your host to confirm the client’s account before sending the link privately."
                    : report.invitations.some(client=>client.active)
                      ? "Check invitations and paused accounts in Creators before sending the link privately."
                      : "Invite an approved client in Creators before sending the link privately."}</p>
                  <div className={s.handoffActions}>
                    {report.invitations && <button type="button" className={s.cta} onClick={()=>{
                      setNotice(""); setTab("Creators"); setFocusNextStep(true);
                    }}>Go to Creators <ChevronRight size={16} aria-hidden="true"/></button>}
                    <a className={s.inline} href="/help" target="_blank" rel="noopener noreferrer">Client help <ArrowUpRight size={15} aria-hidden="true"/></a>
                  </div>
                </section>}
            </div>
            <div className={s.card}><h2><ShieldCheck size={18}/> Access & billing</h2><p>Creators fund their own workspaces. Limits control activity and never grant credits.</p>
              <ul className={s.checks}>
                <li>{report.plan==="demo" ? "Demo mode" : "Operator access confirmed"}</li>
                <li>{report.settings.name==="Open Overskill" ? "Choose a builder name" : "Brand saved"}</li>
                <li>{report.settings.support==="support@overskill.com" ? "Set your public help address" : "Help address saved"}</li>
                <li>{report.restoredPilot ? "Check existing receipts with support. Keep checkout closed." : report.plan==="demo" ? "Verify the creator journey before launch" : "Check creator checkout separately. Ask an approved tester to verify pack availability in Credits & account."}</li>
              </ul>
              <a className={s.inline} href="/white-label#setup">Setup and administration <ChevronRight size={15}/></a>
              {report.plan !== "demo" && <>
                <p>Check Billing for renewal or cancellation dates. If the plan ends, clients can review saved work and receipts while their workspace access is current. Builds, changes and purchases pause until the plan is active again.</p>
                <div className={s.buttons}>
                  <a className={s.inline} href="https://www.overskill.com/account/billing" target="_blank" rel="noopener noreferrer">Manage plan <ArrowUpRight size={15}/></a>
                  <button type="button" className={s.secondary} disabled={busy || dirty || decoding} aria-busy={checkingActivation} onClick={() => void refresh()}><RefreshCw size={15} aria-hidden/> Check activation</button>
                </div>
              </>}</div>
          </aside>
        </form> : tab === "Trackers" && demoTrackers ? <TrackerLibrary key={templateReset} report={report} operator={demoTrackers.id} busy={busy}
          initialDraft={preparedTracker} onDirty={dirty=>{setTemplateDirty(dirty); if (!dirty) setPreparedTracker(undefined);}}
          onOpen={()=>setNotice("")} onReview={reviewTemplate}
          onChange={(change,message)=>refresh(change,0,message)}/> : tab === "Templates" ? <TemplateEditor key={templateReset} report={report} quizGuide={quizGuide && report.plan === "demo"}
          demoWorkspace={!hosted && identity?.demoAvailable && report.plan === "demo" && !quizGuide ? <WorkspaceLink/> : undefined}
          onTracker={demoTrackers ? (title,steps)=>{
            if (busy || dirty || (report.trackers?.length ?? 0) >= 12) return;
            // Unmount the monthly review. Only fixed wording crosses to the new tab.
            setPreparedTracker({title,lines:steps.join("\n"),recipients:[]});
            setTemplateDirty(true);
            setImportedQuiz(undefined);
            setNotice("Review the checklist and choose clients. Nothing has been shared.");
            setTab("Trackers");
          } : undefined}
          initialQuiz={importedQuiz} busy={busy} onDirty={dirty=>{setTemplateDirty(dirty); if (!dirty) setImportedQuiz(undefined);}} onOpen={()=>setNotice("")} onReview={reviewTemplate}
          onBrowse={async index=>{
            const latest = await templatePage(index);
            return { members:latest.members, total:latest.total, invitations:latest.invitations, revision:latest.revision };
          }}
          onChange={(change,message)=>refresh(change,page,message)} /> : tab === "Creators" ? <section className={s.card} aria-labelledby="creator-heading" aria-busy={busy}>
          <div className={s.creatorHeader}>
            <div><h2 id="creator-heading" tabIndex={-1} ref={nextStep}>Creator access & usage</h2>
              {loadedAt && <small>Loaded <time dateTime={loadedAt.toISOString()}>{utc.format(loadedAt)} UTC</time></small>}
            </div>
            <button className={s.secondary} disabled={busy || dirty}
              onClick={()=>void refresh(undefined,page,"Creator accounts refreshed.")}><RefreshCw size={15}/> Refresh creators</button>
          </div>
          {report.invitations && <ClientInvitations invitations={report.invitations} report={report} loadedAt={loadedAt} brand={report.settings} restoredPilot={report.restoredPilot} disabled={busy || dirty}
            onChange={(change,message)=>void refresh(change,page,message)} onNotice={setNotice}/>}
          <div className={s.creatorGuide}>
            <p>Build requests include edits and pending submissions. They reset at midnight UTC and count separately from credits. The saved app limit still allows edits. In supervised pilots, each edit needs separate approval.</p>
            <p>{report.restoredPilot ? "Confirm access with each client. Reinviting leaves existing pauses in place. New workspaces, checkout, builds, edits and publishing remain closed here." : report.invitations ? "Pause blocks new purchases, builds and publishing. Clients can still sign in to review their work. Remove access signs them out. Reinviting keeps any pause in place." : "Pausing blocks new setup, purchases, builds and publishing. Open checkouts and pending work can continue. Creators keep their apps and credits."}</p>
          </div>
          <form role="search" aria-label="Find a client" className={s.finder} onSubmit={event=>{
            event.preventDefault();
            if (!busy && !dirty) findClient();
          }}>
            <label htmlFor="account-reference">Account reference</label>
            <div>
              <input id="account-reference" ref={referenceInput} placeholder="Paste the full reference" autoComplete="off"
                autoCapitalize="none" spellCheck={false} disabled={busy || dirty} aria-invalid={!!findError} aria-describedby="reference-help"
                onChange={()=>{ setFilter(""); setNotice(""); setFindError(""); }}/>
              <button className={s.secondary} disabled={busy || dirty}>Find client</button>
              {filter !== undefined && <button type="button" className={s.inline} disabled={busy}
                onClick={()=>{ clearFinder(); referenceInput.current?.focus(); }}>Show all</button>}
            </div>
            <small id="reference-help" role={findError ? "alert" : "status"}>{findError ||
              (filter ? report.members.some(m=>m.id===filter) ? "One match. Confirm the client’s identity before changing access."
                : "The list changed. Choose Find client again."
              : "Ask the client to share their reference from Credits & account privately. Finding a client leaves access unchanged.")}</small>
          </form>
          {report.members.filter(member=>filter === undefined || member.id === filter).map(member=>{
            const self = member.id === identity?.user?.id;
            const client = report.invitations?.find(i=>i.memberId===member.id);
            const removed = report.invitations !== undefined && !client?.active;
            const name = report.invitations && !self ? client?.label ?? "Former client" : member.name;
            return <article key={member.id} className={s.creatorRow} data-testid={self ? "operator-row" : "creator-row"}
              ref={filter ? matchRow : undefined} tabIndex={filter ? -1 : undefined}
              aria-describedby={filter ? "reference-"+member.id : undefined} aria-labelledby={"member-"+member.id}>
              <div className={s.creatorName}>
                <h3 id={"member-"+member.id}>{name}</h3>
                {report.invitations && !self && <span>Profile · <bdi>{member.name}</bdi></span>}
                <small id={"reference-"+member.id}>{member.id}</small>
              </div>
              {self ? <span className={s.adminLabel}>Administrator · You</span> : <>
                <div className={s.creatorAccess}>
                  {removed ? <span className={s.removedStatus}>Sign-in removed{member.paused ? " · Paused" : ""}</span> :
                    <span className={s.accessStatus} data-paused={!!member.paused} key={member.paused}>Agency access · <span>{member.paused ? "Paused" : "Enabled"}</span></span>}
                  <small>Workspace · {credentialLabels[member.state] ?? "Check status"}</small>
                  {member.expiresAt && <small>Access expiry · <time dateTime={member.expiresAt}>{utc.format(new Date(member.expiresAt))} UTC</time></small>}
                </div>
                <dl className={s.creatorLimits}>
                  <CreatorLimit label="Saved apps" count={member.apps} limit={report.settings.appLimit}/>
                  <CreatorLimit label="Build requests today" count={member.builds} limit={report.settings.dailyLimit}/>
                </dl>
                {!removed && <button disabled={dirty || busy} className={s.secondary} aria-describedby={"member-"+member.id+" reference-"+member.id}
                  onClick={()=>void refresh({action:"access",target:member.id,paused:!member.paused},page,
                    member.paused ? "Resumed access for "+name+"." : "Paused new actions for "+name+".")}>
                  {member.paused ? "Resume" : "Pause"}
                </button>}
                {!removed && member.state === "failed" && <div className={s.recoveryActions}>
                  <span>Confirm the account reference privately with this client. Ask your host to review setup. Keep the original account and invitation in place.</span>
                </div>}
                {!removed && member.recovery && <div className={s.recoveryActions}>
                  <span>{member.recovery === "lookup"
                    ? "Match the full account reference with the client. This check only looks for their existing workspace."
                    : "Workspace found. Confirm the account reference with the client before replacing lost access."}</span>
                  {member.recovery === "recover" && <button className={s.inline} disabled={busy || dirty} onClick={()=>void refresh({action:"lookup",target:member.id},page,"Workspace verified again. Access is unchanged.")}>Refresh workspace binding</button>}
                  <button disabled={busy || dirty} className={s.inline} aria-describedby={"member-"+member.id+" reference-"+member.id} onClick={()=>{
                    if (member.recovery==="recover" && !window.confirm("Restore access for "+name+"?\n\nAccount reference "+member.id+"\n\nThis revokes the previous key, keeps its expiry and preserves the client’s workspace and credits.")) return;
                    void refresh({action:member.recovery,target:member.id},page,member.recovery==="lookup"
                      ? "Workspace located. Access is unchanged."
                      : "Access restored. Ask the client to choose Check workspace status.");
                  }}>{member.recovery === "lookup" ? member.state==="expired" ? "Check interrupted renewal" : "Locate existing workspace" : "Recover lost access"}</button>
                </div>}
              </>}
            </article>;
          })}
          {filter === undefined && <div className={s.creatorPages}>
            <small>Page {page+1} of {Math.max(1,Math.ceil(report.total/accountsPerPage))} · {report.total} {report.total===1 ? "account" : "accounts"} including you</small>
            {report.total>accountsPerPage && <div>
              <button className={s.secondary} disabled={busy || dirty || !page} onClick={()=>void refresh(undefined,page-1,"Loaded page "+page+".")}>Previous</button>
              <button className={s.secondary} disabled={busy || dirty || accountsPerPage*(page+1)>=report.total} onClick={()=>void refresh(undefined,page+1,"Loaded page "+(page+2)+".")}>Next</button>
            </div>}
          </div>}
        </section> : <section className={s.card}><h2>Latest 10 changes</h2>{!report.history.length && <p>No changes yet.</p>}{report.history.map((item,i)=><div key={i} className={s.member}><strong>{item.action} {item.target}</strong><small>{new Date(item.at).toLocaleString()}</small></div>)}</section>}
      </>}
    </div>
  </main>;
}
