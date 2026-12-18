import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, CalendarDays, Check, Copy, Dumbbell, ChevronRight, Download, Link2, ListChecks, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { copyQuizWording, parseQuizFile, QUIZ_FILE_LIMIT, QuizValidationError } from "@/lib/quiz-template";
import { brandStyle, quizFragment, quizReturnSteps, type CampaignContent, type Dashboard, type ManagedCampaign } from "@/lib/white-label";
import { appointmentQuiz, downloadQuiz, funnelQuiz, readOfflineQuizV1 } from "@/lib/quiz-starters";
import { MembershipReview, useMembershipReview } from "./MembershipReview";
import s from "./operator.module.css";

type Draft = { source?: ManagedCampaign; content: CampaignContent; recipients?: string[] | null; imported?: CampaignContent; copiedFrom?: string; followUp?: boolean; fileTitle?: string; audienceConfirmed?: boolean };
type Accounts = Pick<Dashboard, "members" | "total" | "invitations" | "revision">;
type Review = "needed" | "ready" | "changed" | "withdrawn" | "audience" | "full";
type Props = {
  report: Dashboard;
  quizGuide?: boolean;
  demoWorkspace?: ReactNode;
  initialQuiz?: CampaignContent;
  onTracker?: (title: string, steps: string[]) => void;
  busy: boolean;
  onDirty: (dirty: boolean) => void;
  onOpen: () => void;
  onBrowse: (index: number) => Promise<Accounts>;
  onReview: (minimumRevision: number) => Promise<Dashboard | undefined>;
  onChange: (change: object, message: string) => Promise<string | {stale:true} | undefined>;
};

function CopyQuizLink({ template, disabled, demo }: { template: ManagedCampaign; disabled: boolean; demo: boolean }) {
  const [feedback, setFeedback] = useState("");
  const [fallback, setFallback] = useState("");
  const [manualMessage, setManualMessage] = useState("");
  const manual = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (manualMessage) {
      manual.current?.focus();
      manual.current?.select();
    }
  }, [manualMessage]);
  async function copy(update = false) {
    const url = new URL("/workspace", window.location.origin);
    url.hash = quizFragment(template);
    const message = [
      "Here’s version "+template.version+" of our quiz. " + (demo
        ? "Local demo only. Open this link on the same computer in the client’s demo profile."
        : "Open this link in a new tab and use your invited account."),
      url.href,
      quizReturnSteps(template.version),
      demo ? "Builds, payments and publishing are simulated."
        : "Opening this link won’t spend credits or publish anything. Check with us before a paid edit.",
    ].join("\n\n");
    setFeedback("");
    setManualMessage("");
    setFallback("");
    try {
      await navigator.clipboard.writeText(update ? message : url.href);
      setFeedback(update ? (demo ? "Update message copied. Try it on this computer." : "Update message copied. Review it and send it privately to this audience.")
        : "Quiz link copied. Only clients in this audience can use it.");
    } catch {
      if (update) setManualMessage(message);
      else setFallback(url.href);
      setFeedback(update ? "Copy the selected message manually."
        : "Select the link below and copy it manually.");
    }
  }
  return <>
    <button type="button" className={s.fileAction} disabled={disabled} onClick={() => void copy()}
      aria-label={"Copy quiz link for " + template.title}>
      <Link2 size={15} aria-hidden="true"/>Copy quiz link
    </button>
    {template.version > 1 && <button type="button" className={s.fileAction} disabled={disabled}
      aria-label={"Copy update message for " + template.title} onClick={() => void copy(true)}>
      <Copy size={15} aria-hidden="true"/>Copy update message
    </button>}
    <div className={s.quizLink} role="status">
      {feedback && <small>{feedback}</small>}
      {manualMessage && <textarea ref={manual} readOnly rows={10} aria-label={"Update message for " + template.title}
        value={manualMessage} onFocus={event => event.currentTarget.select()} />}
      {fallback && <input readOnly type="url" aria-label={"Quiz link for " + template.title} value={fallback}
        onFocus={event => event.currentTarget.select()} />}
    </div>
  </>;
}

function UpdateFromFile({template, disabled, onFile}: {
  template: ManagedCampaign; disabled: boolean; onFile: (file: File) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className={s.fileAction} disabled={disabled}
      aria-label={"Update from file for "+template.title} onClick={()=>picker.current?.click()}>
      <Upload size={15} aria-hidden/>Update from file
    </button>
    <input ref={picker} type="file" hidden className={s.filePicker} accept=".json,application/json"
      aria-label={"Quiz JSON update for "+template.title}
      onChange={e=>{
        const file=e.currentTarget.files?.[0];
        e.currentTarget.value="";
        if (file) onFile(file);
      }}/>
  </>;
}

// Compare the text that will actually be published. Answers have no stable
// identifiers, so a reorder must show the new wording at each affected position.
function wordingChanges(original: CampaignContent, latest: CampaignContent) {
  const changes: { field:string; before?:string; after?:string }[] = [];
  function compare(field:string, before?:string, next?:string) {
    const after = next?.trim();
    if (before !== after) changes.push({field,before,after});
  }
  compare("Template name",original.title,latest.title);
  compare("Headline",original.headline,latest.headline);
  compare("Question",original.question,latest.question);
  for (let i=0; i<Math.max(original.choices.length,latest.choices.length); i++) {
    compare("Answer "+(i+1),original.choices[i]?.label,latest.choices[i]?.label);
    compare("Result "+(i+1),original.choices[i]?.result,latest.choices[i]?.result);
  }
  compare("Button text",original.cta,latest.cta);
  return changes;
}

type Audience = ManagedCampaign["recipients"];

function sameAudience(a: Audience, b: Audience) {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every(id => b.includes(id));
}

function AudienceReview({ before, after, people }: {
  before?:Audience; after:Audience; people:{id:string; name:string}[];
}) {
  // A roster can represent a single page. Compare the full selections by ID,
  // but only repeat labels already visible in the current account picker.
  const names = new Map(people.map(person=>[person.id,person.name]));
  function group(label:string, ids:string[]) {
    const visible = ids.map(id=>names.get(id)).filter(Boolean);
    const others = ids.length-visible.length;
    return <div>
      <dt>{label} · {ids.length}</dt>
      <dd>{visible.map((name,index)=><bdi key={index}>{name}</bdi>)}
        {others>0 && <span>{others} {others===1 ? "account" : "accounts"} outside this list</span>}
      </dd>
    </div>;
  }
  if (before === undefined) return after === null
    ? <div className={s.audienceScope}><strong>All active creators</strong> including future clients.</div>
    : <dl className={s.audienceChanges}>{group("Selected",after)}</dl>;
  if (after === null) return <div className={s.audienceScope}>
    <strong>{before === null ? "Still shared with all active creators." : "Expands to all active creators."}</strong>{" "}
    Future clients get access too.
  </div>;
  if (before === null) return <>
    <div className={s.audienceScope}><strong>Changes from all active creators to selected clients.</strong>{" "}
      Everyone else loses access to this template. Future clients need to be selected.</div>
    <dl className={s.audienceChanges}>{group("Selected",after)}</dl>
  </>;
  return <dl className={s.audienceChanges}>
    {group("Added",after.filter(id=>!before.includes(id)))}
    {group("Kept",before.filter(id=>after.includes(id)))}
    {group("Removed",before.filter(id=>!after.includes(id)))}
  </dl>;
}

const example: CampaignContent = {
  title: "Project fit quiz",
  headline: "Find your next marketing move",
  question: "What would you like to achieve first?",
  choices: [
    { label: "Get more leads", result: "Start with a landing page that offers a useful guide in exchange for an email address." },
    { label: "Book more calls", result: "Give interested visitors a short path from your offer to an open time on your calendar." },
    { label: "Bring customers back", result: "Invite past customers to a preview of your next offer with a personal follow-up." },
  ],
  cta: "Book a strategy call",
};

const gymTrial: CampaignContent = {
  title: "Gym trial",
  headline: "Plan your first gym visit",
  question: "How would you like to get started?",
  choices: [
    { label: "Try a class", result: "Join the Saturday beginner class at 10 am. Arrive ten minutes early to meet your coach." },
    { label: "Take a tour", result: "Take a short tour and see the training spaces before choosing a class." },
    { label: "Meet a coach", result: "Bring one fitness goal to a short introduction with a coach." },
  ],
  cta: "Check visit times",
};

const starters = [
  {
    icon: Dumbbell,
    description: "Offer a beginner class, a tour or time with a coach.",
    content: gymTrial,
  },
  {
    icon: CalendarDays,
    description: "Help a new lead choose a visit before they book.",
    content: appointmentQuiz,
  },
  {
    icon: ListChecks,
    description: "Guide a prospect to the right part of your offer.",
    content: funnelQuiz,
  },
];

function QuizPreview({ content }: { content: CampaignContent }) {
  const [selected, select] = useState<number>();
  const answer = selected === undefined ? undefined : content.choices[selected];
  return <aside className={s.side} aria-label="Visitor preview">
    <div className={s.card}>
      <div className={s.kicker}>Visitor preview · {content.title || "Untitled"}</div>
      <div className={s.quiz}>
        <h2>{content.headline || "Your headline"}</h2>
        <p>{content.question || "Ask a question"}</p>
        {content.choices.map(({label}, index) =>
          <button type="button" key={index} aria-pressed={index === selected} onClick={()=>select(index)}>
            {label || "Answer "+(index+1)}
            {index === selected ? <Check size={16}/> : <ChevronRight size={16}/>}
          </button>)}
        <div aria-live="polite">{answer && <div key={selected} className={s.outcome}>
          <p>{answer.result || "Your recommendation"}</p>
          <span>{content.cta || "Button text"} <ArrowRight size={15}/></span>
        </div>}</div>
      </div>
      <small>Choose an answer to see its result. Each creator adds their own business name, colors and booking or funnel link.</small>
    </div>
  </aside>;
}

function titleKey(name: string) {
  return name.trim().normalize().toLowerCase().replace(/\s+/gu," ");
}

function editorContent(report: Dashboard, initial: CampaignContent, source?: ManagedCampaign) {
  const { title:original, headline, choices, question, cta } = source || initial;
  let title = original;
  if (!source) {
    const names = new Set(report.templates.map(t => titleKey(t.title)));
    for (let n = 1; names.has(titleKey(title)); n++) {
      const label = n === 1 ? "Copy of " : "Copy " + n + " of ";
      title = label + original.slice(0,56-label.length).replace(/[\uD800-\uDBFF]$/u,"").trimEnd();
    }
  }
  return {title, headline, choices, question, cta};
}

export function TemplateEditor({ report, quizGuide, demoWorkspace, initialQuiz, onTracker, busy, onChange, onDirty, onOpen, onBrowse, onReview }: Props) {
  const [draft, setDraft] = useState<Draft | undefined>(()=>initialQuiz
    ? {content:editorContent(report,initialQuiz), imported:initialQuiz, recipients:undefined}
    : undefined);
  const [preview, showPreview] = useState(report.templates[0]);
  const membership = useMembershipReview();
  const canAddQuiz = report.templates.length < 25;
  // A monthly recommendation belongs to one client. Shared templates
  // still use the regular editor, with the full audience impact review.
  const revisions = report.templates.flatMap(template => {
    if (template.recipients?.length !== 1) return [];
    const [id] = template.recipients;
    const slot = report.invitations?.find(s => s.active && (s.memberId ?? s.pendingRecipient) === id);
    if (report.invitations && !slot) return [];
    const client = slot?.label ?? report.members.find(m => m.id === id)?.name ?? id;
    return [{ id: template.id, title: template.title, version: template.version, client }];
  });
  const showReview = canAddQuiz || !!onTracker || revisions.length > 0;
  const reviewing = showReview && membership.open;
  const [error, setError] = useState("");
  const [accounts, setAccounts] = useState<Accounts & {page:number}>({
    members:report.members, total:report.total, invitations:report.invitations, revision:report.revision, page:0,
  });
  const [rosterError, setRosterError] = useState("");
  const [review, setReview] = useState<Review>();
  const reviewPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (review) reviewPanel.current?.focus();
  }, [review]);
  const [loading, setLoading] = useState(false);
  const [reading, setReading] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  const [fileErrorFor, setFileErrorFor] = useState<string>();
  const inFlight = useRef<File | null>(null);
  useEffect(() => () => { inFlight.current = null; }, []);
  async function browse(page: number) {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const latest = await onBrowse(page);
      if (latest.revision !== report.revision) setReview("needed");
      setAccounts({ ...latest, page });
      setRosterError("");
    } catch (e) {
      if (report.invitations) setRosterError("Couldn’t confirm the client list. Refresh accounts before publishing or download your draft to keep its wording.");
      else setError(e instanceof Error ? e.message : "Unable to load creator accounts.");
    }
    finally { setLoading(false); }
  }
  const titleInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const editing = !!draft;
  useEffect(() => {
    heading.current?.focus({preventScroll:true});
    heading.current?.scrollIntoView({block:"nearest", behavior:"instant"});
  }, [editing]);

  function open(source?: ManagedCampaign, initial = example, origin?: "import" | "review" | "update" | "copy") {
    membership.clear();
    membership.setOpen(false);
    setError("");
    // A cancelled edit can leave the roster newer than the library.
    if (accounts.revision !== report.revision) setReview("needed");
    const needsAudience = origin === "copy" || origin === "import" || origin === "review" || (!source && !!report.invitations);
    const content = source && (origin === "review" || origin === "update")
      ? { ...initial, title: source.title }
      : editorContent(report,initial,source);
    setDraft({ source, content, recipients:needsAudience ? undefined : source?.recipients ?? null,
      imported:origin === "import" ? initial : undefined, followUp:origin === "review",
      copiedFrom:origin === "copy" ? initial.title : undefined,
      fileTitle:origin === "update" ? initial.title : undefined });
    if (source?.recipients) void browse(0);
    if (origin) onDirty(true);
    onOpen();
  }
  function copyTemplate(template: ManagedCampaign) {
    if (!canAddQuiz || busy || reading) return;
    try {
      // No source binding. Publishing this draft must always create a new template.
      open(undefined, copyQuizWording(template), "copy");
    } catch (e) {
      setFileErrorFor(template.id);
      setError(e instanceof QuizValidationError ? e.message : "Couldn’t copy this quiz. Check its wording and try again.");
    }
  }
  async function importQuiz(file: File, target?: ManagedCampaign) {
    if (inFlight.current || busy || (!target && !canAddQuiz)) return;
    setFileErrorFor(target?.id);
    setError("");
    if (file.size > QUIZ_FILE_LIMIT) {
      setError("Choose a quiz file of 16 KB or less.");
      return;
    }
    inFlight.current = file;
    setReading(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (inFlight.current !== file) return;
      const offline = bytes[0] === 0x3c; // Our offline download starts with <!doctype html>.
      // Read text locally. The file never becomes a page, an attachment or a template permission.
      const content = offline && !target ? readOfflineQuizV1(bytes) : parseQuizFile(bytes);
      open(target, content, target ? "update" : "import");
    } catch (e) {
      if (inFlight.current === file) setError(e instanceof QuizValidationError ? e.message : "Couldn’t open this file. Try downloading a fresh copy from Templates.");
    } finally {
      if (inFlight.current === file) { inFlight.current = null; setReading(false); }
    }
  }
  function close() {
    setError(""); setReview(undefined); setRosterError(""); setDraft(undefined); onDirty(false);
  }

  if (!draft) return <section className={s.grid} data-brand={report.settings.color} style={brandStyle(report.settings)}>
    <div className={s.card}>
      <h2 tabIndex={-1} ref={heading}>Campaign templates</h2>
      {quizGuide ? <p>{report.templates.length === 0
        ? <>Choose <strong>Import quiz</strong> and select the file you saved with <strong>Download offline quiz</strong>. Check the headline before sharing it with Bob.</>
        : <>Only clients in a template’s audience can use it. In the client window, choose <strong>Your apps → Refresh templates</strong>. Find the quiz under <strong>Campaign templates</strong>. Publishing a template doesn’t put an app online.</>}
      </p> : <p>Create a quiz once. Each client adds their own brand and booking or funnel link.</p>}
      <div className={s.buttons+" "+s.fileButtons}>
        <button type="button" disabled={busy || reading || report.templates.length>=25} className={s.cta} onClick={()=>open()}><Plus size={16}/> New template</button>
        <button type="button" className={s.secondary} disabled={busy || reading || report.templates.length>=25}
          onClick={()=>filePicker.current?.click()} aria-describedby="import-hint">
          <Upload size={16}/>{reading ? "Checking file…" : "Import quiz"}
        </button>
        <input ref={filePicker} type="file" hidden className={s.filePicker}
          accept=".html,text/html,.json,application/json"
          aria-label="Offline quiz or quiz JSON file"
          onChange={e=>{
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void importQuiz(file);
          }}/>
      </div>
      <small id="import-hint">Use the original offline quiz (.html) or quiz data (.json), up to 16 KB. Only the wording carries over.</small>
      {error && !fileErrorFor && <p role="alert" className={s.templateError}>{error}</p>}
      {report.templates.length>=25 && <small>Library full. Withdraw one of your 25 templates before adding another.</small>}
      {report.templates.length>0 && <h3 className={s.libraryHeading}>Your library · {report.templates.length}</h3>}
      {report.templates.length > 0 && <small>Choose Make a copy to tailor a quiz for another client. Update from file revises the original. A quiz link opens one version after sign-in and grants no access.</small>}
      {report.templates.map(template => <article key={template.id} className={s.libraryEntry}>
        <strong><bdi>{template.title}</bdi></strong>
        <small className={s.libraryQuestion}><bdi>{template.question}</bdi></small>
        <small>Version {template.version} · {template.recipients ? template.recipients.length+" selected" : "All active creators"}</small>
        <div className={s.buttons}>
          <button type="button" className={s.secondary} disabled={busy || reading} aria-label={"Edit "+template.title}
            onClick={()=>open(template)}><Pencil size={14}/> Edit</button>
          <button type="button" className={s.fileAction} disabled={!canAddQuiz || busy || reading}
            aria-label={"Make a copy of "+template.title} onClick={()=>copyTemplate(template)}>
            <Copy size={15} aria-hidden="true"/>Make a copy
          </button>
          {report.templates.length>1 && <button type="button" aria-label={"Preview "+template.title} aria-pressed={!reviewing && template.id===preview?.id}
            onClick={()=>{ membership.setOpen(false); showPreview(template); }}>Preview</button>}
          <button type="button" className={s.fileAction} disabled={busy || reading} aria-label={"Download "+template.title}
            onClick={()=>{
              setError("");
              setFileErrorFor(undefined);
              try { downloadQuiz(template); }
              catch (e) { setError(e instanceof QuizValidationError ? e.message : "Couldn’t prepare this quiz. Check its fields and try again."); }
            }}><Download size={15}/>Download</button>
          <UpdateFromFile template={template} disabled={busy || reading} onFile={file=>void importQuiz(file,template)}/>
          <button type="button" disabled={busy || reading} aria-label={"Withdraw "+template.title} onClick={()=>{
            if (window.confirm("Withdraw “"+template.title+"” from the library? Clients will lose access to saved quizzes they haven’t built. Apps they already built stay available."))
              void onChange({action:"withdraw",id:template.id,version:template.version},"Template withdrawn. Built apps are unchanged.");
          }}>Withdraw</button>
          <CopyQuizLink key={template.version} template={template} demo={report.plan === "demo"} disabled={busy || reading} />
        </div>
        {error && fileErrorFor===template.id && <p role="alert" className={s.templateError}>{error}</p>}
      </article>)}
      {report.templates.length < 25 && <>
        <h3 className={s.libraryHeading}>Create a new template from an example</h3>
        {starters.map(({icon:Icon, content, description}) => <button key={content.title} type="button" disabled={busy || reading}
          className={s.starter} aria-label={"Customize "+content.title} onClick={()=>open(undefined,content)}>
          <Icon size={19}/><span><strong>Example · {content.title}</strong><small>{description}</small></span><ChevronRight size={16}/>
        </button>)}
      </>}
      {showReview && <MembershipReview state={membership} disabled={busy || reading}
        revisions={revisions} onRevise={(id, content) => {
          const source = report.templates.find(template => template.id === id);
          if (source && revisions.some(item => item.id === id)) open(source, content, "review");
        }}
        onPrepare={canAddQuiz ? content=>open(undefined, content, "review") : undefined}
        onTracker={onTracker} trackersFull={(report.trackers?.length ?? 0) >= 12}/>}
    </div>
    {reviewing
      ? membership.quiz && <QuizPreview key={"suggestion-"+membership.quiz.title} content={membership.quiz}/>
      : <QuizPreview key={preview?.id} content={preview ?? example}/>}
  </section>;

  const { source, content, recipients } = draft;
  const revising = draft.followUp && !!source;
  const fileUpdate = !!source && draft.fileTitle !== undefined;
  const recipient = revising ? source.recipients?.[0] : undefined;
  async function checkLatest(refreshInvitations = false) {
    if (!draft || busy || loading) return;
    // A new quiz with no selections can refresh its invitations in one
    // step. Existing templates and selections still need explicit review.
    if (refreshInvitations ? !canRefreshInvitations : review !== "needed") return;
    const latest = await onReview(Math.max(report.revision+(refreshInvitations ? 0 : 1),accounts.revision));
    if (!latest) return;
    const updated = source && latest.templates.find(item=>item.id === source.id);
    setAccounts({members:latest.members,total:latest.total,invitations:latest.invitations,revision:latest.revision,page:0});
    showPreview(updated ?? latest.templates[0]);
    setError(""); setRosterError("");
    if (source && !updated) { setReview("withdrawn"); return; }
    // Never carry a confirmation across a reassignment or wider audience.
    if ((fileUpdate && updated && !sameAudience(source.recipients, updated.recipients)) ||
        (revising && (updated?.recipients?.length !== 1 || updated.recipients[0] !== recipient))) {
      setReview("audience"); return;
    }
    // A first sign-in or another owner's share can change the audience alone.
    // Reload the current version and require a fresh selection in both cases.
    if (source && updated && (source.version !== updated.version || wordingChanges(source,updated).length > 0)) { setReview("changed"); return; }
    if (!source && latest.templates.length >= 25) { setReview("full"); return; }
    setDraft({...draft,source:updated,audienceConfirmed:false,
      recipients:fileUpdate ? updated?.recipients : refreshInvitations ? [] : undefined});
    onDirty(true);
    setReview(refreshInvitations ? undefined : "ready");
  }
  const update = (next: Partial<Draft>) => {
    setError("");
    setDraft({...draft,...next,...(fileUpdate && next.content && {audienceConfirmed:false})});
    onDirty(true);
  };
  const edit = (next: Partial<CampaignContent>) => update({content:{...content,...next}});
  function choose(id: string) {
    if (recipients) update({recipients:recipients.includes(id) ? recipients.filter(r=>r!==id) : [...recipients,id]});
  }
  // A hosted roster spans every page. An untrusted profile name or a visible
  // member row alone never makes someone a new recipient.
  const roster = accounts.invitations;
  const eligible = roster?.flatMap(slot=>{
    const id = slot.memberId ?? slot.pendingRecipient;
    return slot.active && id ? [{id,name:slot.label}] : [];
  }) ?? accounts.members;
  const missing = (recipients || []).filter(id=>!eligible.some(m=>m.id===id));
  const people = roster ? eligible : [...eligible, ...missing.map(id=>({id,name:"Selected account"}))];
  const unavailable = roster ? missing : [];
  const client = eligible.find(person => person.id === recipient);
  const copying = draft.copiedFrom !== undefined;
  const needsAudience = (copying && (recipients === undefined || recipients?.length === 0)) ||
    (fileUpdate && (!draft.audienceConfirmed || recipients === undefined ||
    !sameAudience(source.recipients,recipients))) || (revising && (!recipient || !!rosterError || (roster && !client) ||
    recipients?.length !== 1 || recipients[0] !== recipient)) || (review === "ready" && recipients === undefined) ||
    ((review === "ready" || !!roster) && recipients?.length === 0);
  const blocked = !!review && review !== "ready";
  const canRefreshInvitations = !source && !!roster && recipients?.length === 0 && !blocked;
  const conflict = blocked ? "" : recipients && rosterError ? rosterError
    : unavailable.length ? fileUpdate ? "A client is unavailable. Cancel and check the audience in Edit before updating from a file."
      : "Remove unavailable recipients before publishing. Built apps stay unchanged." : "";
  const version = (source?.version ?? 0)+1;
  const original = draft.imported;
  const matchingTitle = (name:string) => report.templates.find(t=>titleKey(t.title) === titleKey(name));
  const duplicateCopyName = copying && !!matchingTitle(content.title);
  const match = original && matchingTitle(original.title);
  const differs = match && original && wordingChanges(match,{...original,title:match.title}).length > 0;
  const suggestion = content.headline.trim();
  const nameHint = !suggestion ? "Enter a headline first."
    : suggestion.length > 56 ? "The headline is longer than 56 characters. Enter a shorter template name."
    : original && matchingTitle(suggestion) ? "That headline is already a template name."
    : suggestion === content.title.trim() ? "The template name matches the headline." : "";
  const reviewImport = (original || copying) && !blocked && !conflict && !loading && recipients !== undefined &&
    recipients?.length !== 0 && content.title.trim() && content.question.trim() && !matchingTitle(content.title);
  const showImpact = source && !blocked && !conflict && recipients !== undefined && recipients?.length !== 0;
  const keptAudience = recipients === null || (recipients && source?.recipients?.every(id=>recipients.includes(id)));
  const changes = source ? wordingChanges(source,content) : [];
  const keepVersion = source && keptAudience && !changes.length;
  const extending = keepVersion && source.recipients !== null &&
    (recipients === null || (recipients && recipients.length > source.recipients.length));
  const unchanged = keepVersion && !extending;
  return <form className={s.grid} data-brand={report.settings.color} style={brandStyle(report.settings)} onSubmit={async event=>{
    event.preventDefault();
    if (busy || loading || blocked || needsAudience || conflict || unchanged || duplicateCopyName) return;
    if (new Set(content.choices.map(c=>c.label.trim().toLowerCase())).size !== content.choices.length) {
      setError("Give each answer a different label."); return;
    }
    if (recipients === undefined) { setError("Choose who can use this quiz before publishing."); return; }
    if (recipients && !recipients.length) { setError("Choose at least one creator."); return; }
    const problem = source && extending
      ? await onChange({action:"extend_audience", id:source.id, version:source.version, recipients},
          "Version "+source.version+" shared. Clients can resume their saved quizzes.")
      : await onChange({
          action:"template", content, recipients,
          ...(source && {id:source.id, version:source.version}),
        },"Version "+version+" published. Built apps are unchanged.");
    if (typeof problem === "string") setError(problem);
    else if (problem?.stale) { setError(""); setReview("needed"); }
  }}>
    <fieldset className={s.card} disabled={busy}>
      <h2 tabIndex={-1} ref={heading}>{copying ? "New template copy" : fileUpdate ? "Review file update · v"+source.version : source ? "Edit template · v"+source.version : draft.imported ? "Review imported quiz" : "New campaign template"}</h2>
      {copying && <p className={s.importStatus}>You copied the wording from “<bdi>{draft.copiedFrom}</bdi>”. Check for client names and choose a new audience. Publishing starts version 1 with its own link. The original and its clients’ work stay unchanged.</p>}
      {fileUpdate && <p className={s.importStatus}>Review the wording from “<bdi>{draft.fileTitle}</bdi>” for <strong><bdi>{source.title}</bdi></strong>. The library name and audience stay the same. Check each change below before publishing.</p>}
      {revising ? <p className={s.importStatus}>Review the suggested wording for <bdi>{source.title}</bdi>. We kept the template name and cleared the counts. Confirm the original client to compare versions.</p>
        : draft.followUp && <p className={s.importStatus}>This draft contains only the suggested wording. The review counts have been cleared. Check the visitor preview, then choose who can use the quiz.</p>}
      {draft.imported && <p className={s.importStatus}>Only the quiz wording came over. Your saved brand stays the same. Review each answer for private information and choose an audience. Publishing adds a new template and leaves existing copies alone.
        {quizGuide && <> Match the headline to the quiz in your other tab. For this demo, choose <strong>Selected creators</strong>. Match Bob’s account reference and check only his name. If he just signed in, choose <strong>Refresh accounts</strong>.</>}
      </p>}
      <small>Use plain text you can share. Leave out private data, credentials, email addresses, links and code.</small>
      {match && <div className={s.nameNote}>
        <strong>A template already uses this name.</strong>{" "}
        “<bdi>{match.title}</bdi>” {differs ? "has different wording." : "has the same wording."} Check the new name below.
      </div>}
      <label>Template name<input ref={titleInput} readOnly={fileUpdate} autoComplete="off" required maxLength={56} value={content.title} onChange={e=>edit({title:e.target.value})}
        aria-invalid={duplicateCopyName || undefined} aria-describedby={duplicateCopyName ? "copy-name-error" : undefined}/></label>
      {duplicateCopyName && <small id="copy-name-error" role="alert" className={s.templateError}>That name is already in your library. Give this copy a different name.</small>}
      <label>Headline<input required maxLength={92} value={content.headline} onChange={e=>edit({headline:e.target.value})}/></label>
      {original && <div className={s.nameAction}>
        <button type="button" className={s.inline} disabled={!!nameHint}
          onClick={()=>{ edit({title:suggestion}); titleInput.current?.focus(); }}>
          Use headline as name
        </button>
        <small role="status">{nameHint}</small>
      </div>}
      <label>Question<input required maxLength={130} value={content.question} onChange={e=>edit({question:e.target.value})}/></label>
      {content.choices.map(({label,result},index)=>{
        const change = (patch: Partial<typeof content.choices[number]>)=>edit({choices:content.choices.map((choice,i)=>i===index ? {...choice,...patch} : choice)});
        return <div key={index} className={s.quizRow}>
          <label>Answer {index+1}<input required maxLength={50} value={label} onChange={e=>change({label:e.target.value})}/></label>
          {content.choices.length>2 && <button type="button" aria-label={"Remove answer "+(index+1)} onClick={()=>{
            edit({choices:content.choices.filter((_,i)=>i!==index)});
          }}><Trash2 size={15}/></button>}
          <label>Result {index+1}<textarea required maxLength={200} rows={3} value={result}
            onChange={e=>change({result:e.target.value.replace(/[\r\n]+/g," ")})}/></label>
        </div>;
      })}
      {content.choices.length<5 && <button type="button" className={s.inline}
        onClick={()=>edit({choices:[...content.choices,{label:"",result:""}]})}><Plus size={15}/> Add answer</button>}
      <label>Button text<input required maxLength={42} value={content.cta} onChange={e=>edit({cta:e.target.value})}/></label>
      <hr/>
      {review && (blocked || needsAudience) && <div key={review} ref={reviewPanel} tabIndex={-1}
        className={s.saveReview} aria-busy={busy} role={blocked ? "alert" : "status"}>
        {review === "needed" ? <>
          <p>Your edits aren’t published yet. The client list, templates or settings changed. Review them here without losing your edits. If you need to leave, choose Download draft before reloading.</p>
          <div className={s.buttons}>
            <button type="button" className={s.secondary} disabled={loading || busy} onClick={()=>void checkLatest()}>
              {busy ? "Checking…" : source ? "Review latest template" : "Review latest settings"}
            </button>
          </div>
        </> : review === "ready" ? <>
          {fileUpdate ? <p>Version {source.version} and its audience are unchanged. Review your edits and confirm the audience again.</p> : <>
          <h3>Choose the audience again</h3>
          <p>{source ? "Version "+source.version+" is still current. " : ""}We kept your wording and cleared the audience. Check who should get this quiz before you publish.</p></>}
        </> : review === "audience" ? <>
          <h3>The audience changed</h3>
          <p>{fileUpdate ? "This file was reviewed for a different audience." : "This quiz no longer has the same single recipient."} Nothing was published. Choose Download draft to keep your wording, then Cancel and check the client list.</p>
        </> : <>
          <h3>{review === "full" ? "Your library is full" : review === "changed" ? "This template changed" : "This template was withdrawn"}</h3>
          <p>Download draft to keep your wording, then choose Cancel to see the latest library. {review === "changed"
            ? "Open the newer version to compare before editing."
            : "To start a separate quiz, import the draft when a slot is available."}</p>
        </>}
      </div>}
      {!blocked && revising && <fieldset className={s.audience}>
        <legend>Confirm the original client</legend>
        {!recipient || (roster && !client) ? <p role="alert">This client is no longer available. Download your draft and check the client list before starting again.</p>
          : <div className={s.accounts}>
            <label>
              <input type="checkbox" aria-label="Keep this client" aria-describedby="revision-client" disabled={loading || !!rosterError}
                checked={recipients?.[0] === recipient}
                onChange={event => update({recipients:event.currentTarget.checked ? [recipient] : undefined})}/>
              <span>Keep this client
                <span id="revision-client">
                  <small><bdi>{client?.name ?? "Selected account"}</bdi>{roster && accounts.members.find(m=>m.id===recipient)?.paused ? " · Paused" : ""}</small>
                  <small>{recipient.startsWith("pending_") ? "Awaiting first sign-in" : recipient}</small>
                </span>
              </span>
            </label>
          </div>}
        {rosterError && <><p role="alert">{rosterError}</p>
          <button type="button" className={s.inline} disabled={loading} onClick={()=>void browse(0)}>Refresh accounts</button></>}
      </fieldset>}
      {!blocked && !revising && !fileUpdate && <fieldset className={s.audience}>
        <legend>Who can use this template?</legend>
        <small>Only active creators with a workspace can make a copy. All active creators includes future clients.</small>
        {demoWorkspace && !roster && !source && !copying && <details className={s.sampleGuide+" "+s.demoClients}>
          <summary>Set up two demo clients</summary>
          <div>
            <p>Keep this tab open as Alice, the agency owner. Both clients use your builder. Each gets a private copy of this template.</p>
            {demoWorkspace}
            <ol>
              <li>On this computer, open the link in two other browser profiles. Use a separate profile for each client.</li>
              <li>Choose <strong>Continue as Bob</strong> in one and <strong>Continue as Cara</strong> in the other. In each, choose <strong>Create demo workspace</strong> if needed. Find the account reference in <strong>Credits &amp; account</strong>.</li>
              <li>Back here, choose <strong>Selected creators</strong>, then <strong>Refresh accounts</strong>. Match both references and check only Bob and Cara.</li>
            </ol>
            <p>Review both names before you choose <strong>Publish template</strong>. That adds it to their libraries. Each client can then edit and publish a separate demo app.</p>
          </div>
        </details>}
        <label><input name="audience" type="radio" checked={recipients === null} onChange={()=>update({recipients:null})}/>All active creators</label>
        <label><input name="audience" type="radio" checked={!!recipients} onChange={()=>{update({recipients:[]}); void browse(0);}}/>Selected creators</label>
        {recipients && <>
          {roster ? !!people.length && <small>Check each business against your invitation list. For returning clients, also match the account reference. Paused clients can use the quiz once access resumes.</small> :
            <small>{recipients.length} of 100 selected. Match each account reference before publishing.</small>}
          {roster && !loading && !rosterError && (roster.some(slot=>!slot.active)
            ? <div className={s.emptyRoster}>
              <strong>{people.length ? "Missing a client?" : "Invite a client to your builder"}</strong>
              <p>Keep this quiz open. Invite your client in Creators, then come back and choose <strong>Refresh accounts</strong> to select them.</p>
              <a className={s.inviteLink} href="/admin#creators" target="_blank" rel="noopener noreferrer">
                Open Creators in a new tab <ArrowUpRight size={16} aria-hidden="true"/>
              </a>
            </div>
            : !people.length && <p className={s.emptyRoster}>Ask your host to confirm the approved client list, then refresh accounts here.</p>)}
          {!!people.length && <div className={s.accounts}>
            {people.map(({id,name})=><label key={id}>
              <input type="checkbox" checked={recipients.includes(id)} disabled={loading || (recipients.length>=100 && !recipients.includes(id))} onChange={()=>choose(id)}/>
              <span>{name}{roster && !!accounts.members.find(m=>m.id===id)?.paused && " · Paused"}<small>{id.startsWith("pending_") ? "Awaiting first sign-in" : id}</small></span>
            </label>)}
          </div>}
          {people.some(person=>person.id.startsWith("pending_")) && <small>
            You can assign this quiz before the client signs in. Only the invited account can use it after setup. If you revoke that invitation first, select the new invitation again.
          </small>}
          {unavailable.map(id=><div key={id} data-testid="unavailable-recipient" className={s.unavailableRecipient}>
            <span id={"recipient-"+id}>{roster?.find(slot=>slot.memberId===id)?.label ?? "Previous selection"} · Unavailable<small>{id.startsWith("pending_") ? "Invitation ended before sign-in" : id}</small></span>
            <button type="button" disabled={loading} aria-describedby={"recipient-"+id} onClick={()=>choose(id)}>Remove recipient</button>
          </div>)}
          <div className={s.buttons+" "+s.accountActions}>
            {!roster && accounts.page>0 && <button type="button" disabled={loading} onClick={()=>void browse(accounts.page-1)}>Previous</button>}
            <button type="button" className={s.inline} disabled={loading} onClick={()=>void (canRefreshInvitations ? checkLatest(true) : browse(accounts.page))}>{loading ? "Loading…" : "Refresh accounts"}</button>
            {!roster && (accounts.page+1)*25<accounts.total && <button type="button" disabled={loading} onClick={()=>void browse(accounts.page+1)}>Next</button>}
          </div>
        </>}
      </fieldset>}
      {reviewImport && <section id="import-review" className={s.changeReview} aria-labelledby="import-review-title">
        <h3 id="import-review-title">Ready to share</h3>
        <div className={s.reviewCopy}><strong><bdi>{content.title}</bdi></strong>
          <div><bdi>{content.question}</bdi></div>
        </div>
        <AudienceReview after={recipients} people={eligible}/>
      </section>}
      {source && showImpact && recipients !== undefined && !unchanged &&
        <section id="template-review" className={s.changeReview} aria-labelledby="template-review-title">
          <h3 id="template-review-title">{extending ? "Sharing version "+source.version : "Version "+source.version+" to version "+version}</h3>
          {changes.length ? <dl className={s.wordingChanges}>
            {changes.map(({field,before,after})=><div key={field}>
              <dt>{field}</dt>
              <dd><small>Published</small>{before === undefined ? <em>New field</em> : <bdi>{before}</bdi>}</dd>
              <dd><small>Proposed</small>{after === undefined ? <em>Removed</em> : after ? <bdi>{after}</bdi> : <em>Empty</em>}</dd>
            </div>)}
          </dl> : <div className={s.audienceScope}>Quiz wording stays the same.</div>}
          <h4>Who can use the template</h4>
          <AudienceReview before={source.recipients} after={recipients} people={eligible}/>
        </section>}
      {source && showImpact &&
        <div id="template-impact" role="status">
          {extending ? <p className={s.importStatus} key="share">
            <strong>Keep version {source.version}.</strong> Existing clients can resume their saved quizzes. New clients get only the template.
          </p> : unchanged ? <p className={s.importStatus} key="current">
            {fileUpdate ? "The wording already matches this template. Edit a field or cancel to keep the current version."
              : revising ? "This follow-up already matches this template. Edit the wording or cancel to keep the current version."
              : source.recipients ? "To keep saved quizzes available, leave the wording and current clients in place when you add a client." : "All active creators can already use this version, including future clients."}
          </p> : <p className={s.importStatus} key="replace">
            <strong>Built apps stay unchanged.</strong> Clients who keep access can review version {version} before replacing a saved quiz. They choose which custom buttons to reuse for each answer.
            {!keptAudience && " Removed clients can no longer resume this quiz."} Send a new quiz link after publishing.
          </p>}
        </div>}
      {fileUpdate && showImpact && !unchanged && <fieldset className={s.audience}>
        <legend>Confirm this update</legend>
        <div className={s.accounts}><label>
          <input type="checkbox" disabled={loading} aria-label="Keep current audience"
            checked={!!draft.audienceConfirmed} onChange={e=>update({audienceConfirmed:e.currentTarget.checked})}/>
          <span>Keep current audience<small>{source.recipients
            ? source.recipients.length+" selected. Use Edit separately to change who gets this quiz."
            : "All active creators, including future clients."}</small></span>
        </label></div>
      </fieldset>}
      {fileUpdate && !blocked && rosterError && <button className={s.inline} type="button" disabled={loading}
        onClick={()=>void browse(0)}>Refresh accounts</button>}
      {(conflict || error) && <p role="alert" className={s.templateError}>{[conflict,error].filter(Boolean).join(" ")}</p>}
      <div className={s.buttons}>
        <button className={s.cta} disabled={loading || blocked || needsAudience || !!conflict || !!unchanged || duplicateCopyName ||
          (draft.followUp && (recipients === undefined || recipients?.length === 0))}
          aria-details={reviewImport ? "import-review" : showImpact && !unchanged ? "template-review" : undefined}
          aria-describedby={showImpact ? "template-impact" : undefined}>
          {source ? extending ? "Share version "+source.version : "Publish version "+version : "Publish template"}
        </button>
        <button className={s.downloadDraft} type="button" onClick={()=>{
          try { downloadQuiz(content); }
          catch (e) { setError(e instanceof QuizValidationError ? e.message : "Couldn’t download the draft. Review your quiz and try again."); }
        }}><Download size={15}/>Download draft</button>
        <button type="button" disabled={loading} onClick={close}>Cancel</button>
      </div>
    </fieldset>
    <QuizPreview key={content.choices.length} content={content}/>
  </form>;
}
