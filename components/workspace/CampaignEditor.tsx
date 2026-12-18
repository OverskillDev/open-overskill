import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowRight, Check, ChevronDown, ChevronRight, CircleAlert, Loader2, PanelsTopLeft, RefreshCw } from "lucide-react";
import type { WorkspaceFundingState } from "@/lib/credit-account";
import { compareQuizAddress, validButtonText, validCampaignLink, type AddressResult } from "@/lib/quiz-template";
import { appointmentQuiz } from "@/lib/quiz-starters";
import { isExampleAddress, isPracticeAddress, sameQuizOutput, palettes, practiceButton, practiceDestination, practiceDestinations, sampleButtonConflict, sampleButtons, type Brand, type CampaignCopy, type CampaignTemplate } from "@/lib/white-label";
import styles from "./workspace.module.css";

export type CampaignInput = Pick<CampaignCopy, "id" | "version" | "business" | "color" | "destination" | "question" | "routes"> & {cta?: string};
type Routes = NonNullable<CampaignCopy["routes"]>;
type Color = Brand["color"];
export type QuizComparison = { original: CampaignInput; attempted: CampaignInput };

export const generationCostNotice = "Builds and edits use workspace credits. The final cost can exceed the estimated hold and leave a negative balance.";

// This example has no template ID, audience, destination or save action.
function WaitingQuizExample() {
  const [answer, setAnswer] = useState<number>();
  return <section className={styles.waitingQuiz} aria-labelledby="waiting-quiz-heading">
    <h3 id="waiting-quiz-heading">Sample quiz</h3>
    <p>Try this read-only example for a first appointment. Your answer isn’t saved or sent.</p>
    <fieldset>
      <legend>{appointmentQuiz.question}</legend>
      {appointmentQuiz.choices.map(({label}, index) => <label key={label}>
        <input type="radio" name="waiting-quiz-answer" checked={answer === index} onChange={() => setAnswer(index)} />
        {label}
      </label>)}
    </fieldset>
    <div role="status" aria-atomic="true">
      {answer === undefined ? "Choose an answer to see a recommendation." : appointmentQuiz.choices[answer].result}
    </div>
    <p>When your agency shares your quiz, choose <strong>Refresh templates</strong> above.</p>
  </section>;
}

export function CampaignLibrary({ templates, disabled, onSelect, refresh, demo, quizOnly, showWaitingExample }: {
  showWaitingExample?: boolean;
  quizOnly?: boolean;
  demo: boolean;
  templates: CampaignTemplate[]; disabled: boolean; onSelect: (template: CampaignTemplate) => void; refresh: React.ReactNode;
}) {
  return <section className={styles.campaignLibrary} aria-labelledby="campaign-library-heading">
    <div className={styles.sectionHeading}>
      <div className={templates.length ? undefined : styles.visuallyHidden}>
        <h2 id="campaign-library-heading" tabIndex={-1}>Campaign templates</h2>
        <p>{demo || quizOnly ? "Start a new quiz from a template your agency shared." : "Try a quiz and its links here for free. Building a live app uses credits."}</p>
      </div>
      {refresh}
    </div>
    {showWaitingExample && quizOnly && !disabled && !templates.length && <WaitingQuizExample />}
    <div className={styles.templateList}>
      {templates.map(item => <button key={item.id} type="button" aria-label={`Use ${item.title}`}
        aria-describedby={"quiz-summary-"+item.id} aria-haspopup="dialog" disabled={disabled} onClick={() => onSelect(item)}>
        <PanelsTopLeft size={20} aria-hidden="true" />
        <span><strong><bdi>{item.title}</bdi></strong>
          <span id={"quiz-summary-"+item.id}>
            {item.headline !== item.title && <small><bdi>{item.headline}</bdi></small>}
            <small>Version {item.version} · <bdi>{item.question}</bdi></small>
          </span>
        </span>
        <span>Use template <ArrowRight size={14} aria-hidden="true" /></span>
      </button>)}
    </div>
  </section>;
}

type Version = "preview" | "published";
type Checks = Partial<Record<number, AddressResult>>;
function outcome(result?: AddressResult) {
  if (!result) return "Unchecked";
  if (result === "match") return "Address matches";
  if (result === "practice") return "Practice only";
  return result === "invalid" ? "Check format" : "Check address";
}

// Manual observations are local to one published revision and answer. Like
// address comparisons, they never become app data or authorize a request.
const deliveryNotes = {
  page: "Right page only",
  lead: "Client saw test lead",
  booking: "Client saw test booking",
  issue: "Needs follow-up",
} as const;
type DeliveryNote = keyof typeof deliveryNotes;
type DeliveryNotes = Partial<Record<number, DeliveryNote>>;

// Only fixed labels and numbers leave the checklist. In particular, don't
// include pasted addresses, template wording, account names or release IDs.
function agencyNote(demo: boolean, version: number, count: number, checks: Checks, notes: DeliveryNotes) {
  const answers = Array.from({length: count}, (_, i) => {
    const result = checks[i];
    const note = notes[i];
    const manual = demo ? "" : note === "issue" ? deliveryNotes.issue :
      result === "match" ? note ? deliveryNotes[note] : "Still to check" : "";
    return [`Answer ${i + 1}`, outcome(result), manual].filter(Boolean).join(" · ");
  });
  const action = demo ? "Simulation. No live lead or booking was tested."
    : Object.values(notes).includes("issue") ? "Hold traffic. Please review the flagged answers with me."
    : answers.some((_, i) => checks[i] !== "match") ? "Hold traffic until we check every address."
    : "Please confirm any forms and bookings separately before sending traffic.";
  return [
    `${demo ? "Published demo" : "Published app"} · Template version ${version}`,
    "Manual report in saved answer order.",
    ...answers,
    action,
  ].join("\n");
}

function AgencyNote({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  async function copy() {
    const current = field.current;
    if (!current) return;
    try {
      await navigator.clipboard.writeText(text);
      if (current === field.current) setMessage("Copied. Paste it into a private message to your agency outside the builder.");
    } catch {
      if (current !== field.current) return;
      current.focus();
      current.select();
      setMessage("Copy the selected text manually.");
    }
  }
  function toggle() {
    setMessage("");
    setOpen(!open);
    if (open) trigger.current?.focus();
  }
  return <>
    <button ref={trigger} type="button" className={styles.routeToggle} aria-expanded={open}
      aria-controls="agency-note" onClick={toggle}>
      Review agency note <ChevronDown size={16} aria-hidden="true" />
    </button>
    <div className={styles.routePanel} inert={!open} id="agency-note">
      <div>
        {open && <section aria-label="Agency note" className={styles.agencyNote}>
          <p id="note-instructions">Nothing is sent automatically. Email your agency privately and confirm the app and version together. The note omits names and links.</p>
          <textarea ref={field} readOnly aria-label="Note for your agency" aria-describedby="note-instructions"
            value={text} rows={8} />
          <div>
            <button type="button" className={styles.primaryButton} onClick={copy}>Copy note</button>
            <button type="button" className={styles.secondaryButton} onClick={toggle}>Close note</button>
          </div>
          <p role="status">{message}</p>
        </section>}
      </div>
    </div>
  </>;
}

// The input lives only in this form. Changing answer or version or closing the
// panel discards it. Only the last outcome for each answer survives a collapse.
function ButtonAddressCheck({ copy, demo, version, checks, record, notes, note }: {
  copy: CampaignCopy; demo: boolean; version: Version; checks: Checks;
  record: (choice: number, result: AddressResult) => void;
  notes: DeliveryNotes;
  note: (choice: number, value?: DeliveryNote) => void;
}) {
  const [choice, setChoice] = useState(0);
  const [message, setMessage] = useState("");
  const address = useRef<HTMLInputElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (message) result.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [message]);
  const route = copy.routes?.[choice] ?? copy;
  const manual = !demo && version === "published" && checks[choice] === "match";
  const observation = notes[choice];
  const source = version === "preview" ? "preview" : demo ? "published demo" : "published app";
  const next = copy.choices.findIndex((_, i) => !checks[i]);
  const retry = copy.choices.findIndex((_, i) => {
    const state = checks[i];
    return state === "invalid" || state === "different" || state === "swapped";
  });
  function goTo(index: number) {
    // Let the new description render before focus moves from the button.
    flushSync(() => choose(index));
    address.current?.focus();
  }
  function choose(index: number) {
    if (address.current) address.current.value = "";
    setChoice(index);
    setMessage("");
  }
  function compare(event: FormEvent) {
    event.preventDefault();
    const field = address.current;
    if (!field) return;
    const { result, other } = compareQuizAddress(copy, choice, field.value.trim());
    field.value = "";
    record(choice, result);
    switch (result) {
      case "invalid": setMessage("Use a public HTTPS address without extra parameters or a fragment. Leave out private links."); break;
      case "different": setMessage("Different address. Check the client and the version you opened before sharing."); break;
      case "swapped": setMessage(other === undefined ? "That address belongs to other answers. Check which button you copied."
        : "That address belongs to another answer, “" + copy.choices[other].label + "”. Check both buttons before sharing."); break;
      case "practice": setMessage("Matches the saved address for this answer. This is an example address. Replace it before sharing."); break;
      case "match": setMessage("Matches the saved address for this answer. This check didn’t open the site. Test the button separately."); break;
    }
  }
  return <form aria-label="Check a button address" onSubmit={compare} autoComplete="off">
    <label>Quiz answer
      <span className={styles.answerPicker}>
        <select value={choice} onChange={event => choose(Number(event.target.value))}>
          {copy.choices.map(({ label }, i) => <option key={i} value={i}>{label}</option>)}
        </select>
        <ChevronDown size={18} aria-hidden="true" />
      </span>
    </label>
    <p><span id="quiz-button-name">{copy.choices[choice].label} · {route.cta}</span><code dir="ltr">{route.destination}</code></p>
    <p id="quiz-address-hint">{demo
      ? (version === "published" ? "Use Open demo. " : "Use the demo preview. ") + "Choose that answer, open its button and copy the address shown."
      : (version === "published" ? "Use Copy public link and open it in a signed-out browser. " : "Use the current preview. ") +
        "Choose that answer. Copy the button’s link, never the page address."} Public links only. This check stays in your browser.</p>
    <label>Address from {source}
      <input ref={address} dir="ltr" type="text" inputMode="url" autoComplete="off" maxLength={2048}
        autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby="quiz-button-name quiz-address-hint"
        placeholder="https://…" required onChange={() => setMessage("")} />
    </label>
    <button type="submit" className={styles.secondaryButton}>Compare address</button>
    <p ref={result} role="status">{message}</p>
    {manual && <div className={styles.deliveryCheck}>
      <label>What did you confirm?
        <select value={observation ?? ""} aria-describedby="delivery-guidance quiz-button-name"
          onChange={event => note(choice, event.target.value ? event.target.value as DeliveryNote : undefined)}>
          <option value="">Still to check</option>
          {Object.entries(deliveryNotes).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </select>
      </label>
      <p id="delivery-guidance" aria-live="polite">{observation === "issue"
        ? "Hold traffic. Check the final page and client account together before trying again."
        : observation === "page" ? "Page only. For a form or calendar, ask the client to confirm the test record too."
        : observation ? "You reported this result. The builder cannot see the client’s records."
        : "Try the button signed out. Check the business after redirects. Test a form or booking only with permission and fictional details."}</p>
      <small>Manual check in this tab. No CRM or calendar connection.</small>
    </div>}
    {next >= 0 && next !== choice && <button type="button" className={styles.routeToggle}
      onClick={() => goTo(next)}>Next unchecked answer <ArrowRight size={14} aria-hidden="true" /></button>}
    {next < 0 && retry >= 0 && retry !== choice && <button type="button" className={styles.routeToggle}
      onClick={() => goTo(retry)}>Recheck flagged answer <ArrowRight size={14} aria-hidden="true" /></button>}
  </form>;
}

// These are the creator's saved settings. The builder never reads the contents
// of a generated page. Comparing a link grants no publication or billing rights.
export function CampaignReview({ copy, demo, preview, published, older }: {
  copy: CampaignCopy; demo: boolean; preview: boolean; published: boolean; older: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState<Version>(preview ? "preview" : "published");
  const [history, setHistory] = useState<Record<Version, Checks>>({ preview: {}, published: {} });
  const [notes, setNotes] = useState<DeliveryNotes>({});
  function note(index: number, value?: DeliveryNote) {
    setNotes(previous => ({...previous, [index]: value}));
  }
  const mode = preview && published ? version : preview ? "preview" : "published";
  const checks = history[mode];
  const outcomes = Object.values(checks);
  const matches = outcomes.filter(result => result === "match").length;
  const practice = outcomes.filter(result => result === "practice").length;
  const review = outcomes.length - matches - practice;
  const label = demo ? "Published demo" : "Published app";
  const available = preview || published;
  const publication = !demo && mode === "published";
  const flagged = publication ? Object.values(notes).filter(value => value === "issue").length : 0;
  const guidance = flagged ? "Check flagged answers with the client. Comparing an address again won’t clear a delivery problem."
    : review ? "Check the answer and copy its button address again. A new check replaces the previous result."
    : outcomes.length < copy.choices.length ? "Checks stay in this tab. Leaving the app, refreshing, editing or publishing resets them."
    : demo ? "These links stay in the demo. No lead or booking was created."
    : practice ? "Replace example addresses before sharing. Check each new button separately."
    : mode === "published" ? "Test each button signed out. Confirm leads or bookings in the correct client account."
    : "Try each destination. Check the published version separately.";
  return <section className={styles.quizReview}>
    <button type="button" className={styles.routeToggle} aria-controls="saved-quiz-links"
      aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setOpen(false); }}>
      Review quiz links <span aria-hidden="true">{copy.choices.length} answers</span>
      <ChevronDown size={16} aria-hidden="true" />
    </button>
    <div className={styles.routePanel} inert={!expanded}>
      <div>
        <div id="saved-quiz-links" className={styles.reviewContents}>
          {expanded && available && <div className={styles.addressCheck}>
            <button type="button" className={styles.routeToggle} aria-expanded={open}
              aria-controls="quiz-address-check" onClick={() => setOpen(!open)}>
              Check a button address <ChevronDown size={16} aria-hidden="true" />
            </button>
            <div id="quiz-address-check" hidden={!open}>
              {open && <>
                {preview && published && <div role="group" aria-label="Version to compare" className={styles.versionPicker}>
                  <button type="button" aria-pressed={mode === "preview"} onClick={() => setVersion("preview")}>Preview</button>
                  <button type="button" aria-pressed={mode === "published"} onClick={() => setVersion("published")}>{label}</button>
                </div>}
                <div role="region" aria-label="Link comparison progress" className={styles.linkProgress}>
                  <header aria-live="polite" aria-atomic="true">
                    <strong>{mode === "preview" ? "Preview" : label} · {outcomes.length} of {copy.choices.length} addresses checked</strong>
                    {flagged > 0 && <strong className={styles.deliveryIssue}>
                      Hold traffic · {flagged} {flagged === 1 ? "delivery issue" : "delivery issues"}
                    </strong>}
                    <div>
                      <span>{matches} matched</span>
                      <span>{review} {review === 1 ? "needs" : "need"} review</span>
                      <span>{practice} practice</span>
                    </div>
                  </header>
                  {copy.choices.map(({label}, i) => {
                    const value = notes[i];
                    return <div key={i}>
                      <span>{i + 1}. <bdi>{label}</bdi></span><span data-result={checks[i]}>{outcome(checks[i])}</span>
                      {publication && (checks[i] === "match" || value === "issue") &&
                        <small className={styles.deliveryRow} data-issue={value === "issue"}>
                          Your check · {value ? deliveryNotes[value] : "Still to check"}
                        </small>}
                    </div>;
                  })}
                  {older && <p>{demo ? "The demo link still shows an older version." : "An older version may still be live."} These settings apply to the new preview only.</p>}
                  <p>{guidance}</p>
                </div>
                <ButtonAddressCheck key={mode} copy={copy} demo={demo} version={mode} checks={checks}
                  notes={notes} note={note} record={(i, result) => {
                    if (publication && notes[i] !== "issue") note(i, undefined);
                    setHistory(previous => ({...previous, [mode]: {...previous[mode], [i]: result}}));
                  }} />
                {mode === "published" && published && outcomes.length > 0 &&
                  <AgencyNote key={JSON.stringify([checks, notes])}
                    text={agencyNote(demo, copy.version, copy.choices.length, checks, notes)} />}
              </>}
            </div>
          </div>}
          <section aria-label="Saved quiz links" tabIndex={0}>
            <p>{demo
              ? "Compare these saved settings with each answer in the demo. The buttons stay in the demo."
              : "Compare these saved settings with each answer in the app. Chat edits can change the app without updating these settings."}</p>
            <p>These settings are from this tab. If someone edited or published elsewhere, choose Refresh app and check again.</p>
            <strong>{copy.question}</strong>
            <ol>
              {copy.choices.map(({label, result}, i) => {
                const {cta, destination} = copy.routes?.[i] ?? copy;
                return <li key={i}>
                  <strong>{label}</strong>
                  <p>{result}</p>
                  <span>Button</span> {cta}
                  <code dir="ltr">{destination}</code>
                  {isExampleAddress(destination) && <small>Example address · Replace before sharing</small>}
                </li>;
              })}
            </ol>
          </section>
        </div>
      </div>
    </div>
  </section>;
}

type Props = {
  template: CampaignTemplate; copy?: CampaignCopy; defaultColor: Color; demo: boolean;
  comparison?: QuizComparison; adopting?: true;
  privatePreview?: boolean;
  quizOnly?: boolean;
  supervised?: "closed" | "one" | "used" | "restored";
  saved?: CampaignInput; onSave?: (details: CampaignInput) => void; saving: boolean;
  updating?: boolean; previousQuestion?: string; previousButton?: string; previousLinks?: NonNullable<Routes[number]>[];
  busy: boolean; canGenerate: boolean; error: string; stale: boolean;
  approval?: { checking: boolean; unavailable: boolean; refresh: () => void };
  funding?: WorkspaceFundingState | "checking"; onRefreshCredits: () => void;
  onSubmit: (event: FormEvent, details: CampaignInput) => void;
  onDismiss: () => void; onRefresh: () => void;
};

// Show only the fields the creator actually changed in the older tab.
// Keep a custom button and its destination together when recovering an answer.
function choicesToRecover(template: CampaignTemplate, current: CampaignInput, { original, attempted }: QuizComparison) {
  const changes: { label: string; latest: string; mine: string; use: (draft: CampaignInput) => void }[] = [];
  const labels = {business:"Business name", question:"Question", color:"Accent color"};
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    if (attempted[key] !== original[key] && attempted[key] !== current[key]) {
      changes.push({label:labels[key], latest:current[key], mine:attempted[key],
        use: draft => Object.assign(draft, { [key]:attempted[key] })});
    }
  }
  // Recover a main label and its URL as one decision. Combining a newer URL
  // with an old label could direct visitors to the wrong place.
  const originalText = original.cta ?? template.cta;
  const mineText = attempted.cta ?? originalText;
  const latestText = current.cta ?? template.cta;
  if ((attempted.destination !== original.destination || mineText !== originalText) &&
      (attempted.destination !== current.destination || mineText !== latestText)) {
    const paired = latestText !== mineText;
    const main = (text: string, link: string) => paired ? text + " · " + (link || "No link yet") : link;
    changes.push({label: paired ? "Main button and URL" : "Booking or funnel URL",
      latest:main(latestText, current.destination), mine:main(mineText, attempted.destination),
      use: draft => { draft.destination = attempted.destination; draft.cta = mineText; }});
  }
  const describe = (route: Routes[number]) => route ? route.cta + " · " + route.destination : "Use the main link";
  template.choices.forEach(({label}, i) => {
    const mine = attempted.routes?.[i] ?? null;
    const latest = current.routes?.[i] ?? null;
    const same = (route: Routes[number] | undefined) => mine?.cta === route?.cta && mine?.destination === route?.destination;
    if (same(original.routes?.[i]) || same(latest)) return;
    changes.push({label:"Link for " + label, latest:describe(latest), mine:describe(mine),
      use: draft => { draft.routes![i] = mine; }});
  });
  return changes;
}

// Only local sample accounts get these choices.
function PracticePicker({ value, field, answer, main, change }: {
  value:string; field:string; answer?:string; main?:ReturnType<typeof practiceButton>; change:(link:string)=>void;
}) {
  const option = practiceDestination(value);
  return <label className={styles.practicePicker}>Sample destination
    <select aria-label={answer ? "Sample destination for "+answer : "Sample destination"}
      value={option?.id ?? ""} onChange={event=>{
        const selected = practiceDestinations.find(item=>item.id===event.currentTarget.value);
        const input = event.currentTarget.form?.elements.namedItem(field);
        if (input instanceof HTMLInputElement) input.setCustomValidity("");
        change(selected?.url ?? "");
      }}>
      <option value="">{option ? "Clear sample link" : value ? "Use the URL above" : "Choose a sample or enter a URL"}</option>
      {main && option && option !== main && <option disabled value={option.id}>{option.label}</option>}
      {(main ? [main] : practiceDestinations).map(({id,label})=><option key={id} value={id}>{label}</option>)}
    </select>
  </label>;
}

export function CampaignEditor({ template, copy, saved, updating, adopting, previousQuestion, previousButton, previousLinks, comparison, onSave, saving, defaultColor, demo, privatePreview, supervised, quizOnly, busy, canGenerate, error, stale,
  approval, funding, onRefreshCredits, onSubmit, onDismiss, onRefresh }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const refreshing = useRef(false);
  // The new answer order belongs to the agency. Never assign a client's
  // existing links by position, even when the list has the same length.
  const initial = adopting && copy ? { ...copy, question:template.question, cta:template.cta, routes:undefined } : copy ?? saved;
  if (adopting && copy) {
    previousQuestion = copy.question !== template.question ? copy.question : undefined;
    previousButton = copy.cta !== template.cta ? copy.cta : undefined;
    previousLinks = copy.routes?.flatMap(route => route ? [route] : []);
  }
  const [checkedQuiz, setCheckedQuiz] = useState("");
  const [changes, setChanges] = useState(() => initial && comparison ? choicesToRecover(template, initial, comparison) : []);
  const [selectedChanges, setSelectedChanges] = useState<number[]>([]);
  const formStart = useRef<HTMLInputElement>(null);
  const [business, setBusiness] = useState(initial?.business ?? "");
  const questionField = useRef<HTMLInputElement>(null);
  const [question, setQuestion] = useState(initial?.question ?? template.question);
  const [color, setColor] = useState(initial?.color ?? defaultColor);
  const mainField = useRef<HTMLInputElement>(null);
  const [button, setButton] = useState(initial?.cta ?? template.cta);
  const cta = button.trim();
  const [destination, setDestination] = useState(initial?.destination ?? "");
  const [choice, setChoice] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(Boolean(saved?.routes?.some(Boolean)));
  const [routes, setRoutes] = useState<Routes>(() => template.choices.map((_, i) => initial?.routes?.[i] ?? null));
  const linksButton = useRef<HTMLButtonElement>(null);
  // Only follow the picker while a suggestion is untouched in this editor.
  // Even identical text from a saved copy or a manual edit belongs to the client.
  const suggested = useRef(new Set<number>());
  const customCount = routes.filter(Boolean).length;
  const canFillSamples = demo && !initial && !updating && !previousLinks?.length && !destination &&
    !customCount && template.choices.length === sampleButtons.answers.length && template.cta === appointmentQuiz.cta;
  const normalized = routes.map(route => route && { cta: route.cta.trim(), destination: route.destination.trim() });
  const link = destination.trim();
  const mainSample = demo ? practiceButton(cta) : undefined;
  const wrongMain = demo && customCount < routes.length && sampleButtonConflict(cta, link);
  const sampleText = cta === sampleButtons.answers[2].cta || cta === sampleButtons.answers[0].cta;
  const wrongAnswers = demo ? template.choices.flatMap(({label}, i) => {
    const route = normalized[i];
    return route && sampleButtonConflict(route.cta, route.destination) ? ["“" + label + "”"] : [];
  }) : [];
  const selected = choice === null ? null : normalized[choice];
  const previewLink = selected?.destination ?? link;
  const proposal = { ...template, business:business.trim(), question:question.trim(), color, cta, destination:link, routes:normalized };
  const separateVersion = stale && copy && (adopting || copy.version !== template.version);
  const reviewKey = adopting ? JSON.stringify([proposal.business, proposal.question, color, cta, link, normalized]) : "";
  const unchanged = adopting && copy ? sameQuizOutput(copy, proposal) : copy && copy.business === business.trim() && copy.destination === link && copy.cta === cta &&
    copy.question === question.trim() && copy.color === color &&
    normalized.every((route, i) => route?.cta === copy.routes?.[i]?.cta && route?.destination === copy.routes?.[i]?.destination);
  const needsLink = Boolean(onSave) && !link;
  const examples = [
    ...(isExampleAddress(link) ? ["main link"] : []),
    ...template.choices.flatMap(({label},i) => isExampleAddress(normalized[i]?.destination ?? "") ? ["“"+label+"”"] : []),
  ];
  const practiceOnly = !demo && (isPracticeAddress(link) || normalized.some(route=>route && isPracticeAddress(route.destination)));
  const disabled = (adopting && checkedQuiz !== reviewKey) || wrongMain || wrongAnswers.length > 0 || practiceOnly || updating || quizOnly || busy || stale || !canGenerate || unchanged || needsLink || changes.length > 0;
  const checkCredits = !approval && !updating && !quizOnly && !stale && funding && funding !== "ready";

  useEffect(() => {
    if (!refreshing.current || funding === "checking") return;
    refreshing.current = false;
    // The refresh button disappears when funding returns. Leave focus alone
    // if the creator has already moved back into a field while waiting.
    if (funding === "ready" && document.activeElement === document.body) submitButton.current?.focus();
  }, [funding]);

  useEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  function fillSamples() {
    if (!canFillSamples) return;
    const main = dialog.current?.querySelector<HTMLInputElement>('input[name="destination"]');
    main?.setCustomValidity("");
    suggested.current = new Set(sampleButtons.answers.map((_, i) => i));
    // Move focus before the next interaction. A delayed focus can interrupt
    // typing or sample selection, especially during the mobile panel reveal.
    flushSync(() => {
      setDestination(sampleButtons.main.url);
      setRoutes(sampleButtons.answers.map(({ cta, url }) => ({ cta, destination: url })));
      setChoice(0);
      setExpanded(true);
    });
    linksButton.current?.focus();
  }

  function updateRoute(index: number, next: Routes[number], followSample = false) {
    if (followSample) suggested.current.add(index);
    else suggested.current.delete(index);
    setChoice(index);
    setRoutes(previous => previous.map((route, i) => i === index ? next : route));
  }

  function reviewChanges() {
    if (!initial) return;
    const next = { ...initial, routes: template.choices.map((_, i) => initial.routes?.[i] ?? null) };
    selectedChanges.forEach(index => changes[index].use(next));
    setBusiness(next.business); setQuestion(next.question); setColor(next.color);
    setButton(next.cta ?? template.cta);
    setDestination(next.destination); setRoutes(next.routes); setExpanded(next.routes.some(Boolean));
    setChanges([]);
    requestAnimationFrame(() => formStart.current?.focus());
  }

  function fields(form: HTMLFormElement, action: "save" | "build"): CampaignInput | undefined {
    const field = (key: string) => form.elements.namedItem(key) as HTMLInputElement;
    const plain = (key: string, value: string) => {
      field(key).setCustomValidity(!value.trim() || /[<>@]|:\/\/|\bwww\./i.test(value) ? "Use plain text without markup, links or email addresses." : "");
    };
    plain("business", business);
    plain("question", question);
    field("main-button").setCustomValidity(validButtonText(button) ? "" : "Enter plain button text without links or credentials.");
    const linkError = "Enter a public HTTPS link with a simple path, such as https://book.example.com/join.";
    field("destination").setCustomValidity((action === "save" && !link) || validCampaignLink(link) ? "" : linkError);
    normalized.forEach((route, i) => {
      if (!route) return;
      field(`button-${i}`).setCustomValidity(validButtonText(route.cta) ? "" : "Enter plain button text without links or credentials.");
      field(`link-${i}`).setCustomValidity(validCampaignLink(route.destination) ? "" : linkError);
    });
    // Reveal hidden fields before native validation tries to focus them.
    if (!expanded && form.querySelector("#answer-links input:invalid")) flushSync(() => setExpanded(true));
    if (!form.reportValidity()) return;
    return {
      id: template.id, version: template.version, business: business.trim(), color, destination: link, question: question.trim(),
      ...(cta !== template.cta ? { cta } : {}),
      ...(adopting || customCount || copy?.routes?.some(Boolean) ? { routes: normalized } : {}),
    };
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const details = fields(event.currentTarget, "build");
    if (details) onSubmit(event, details);
  }

  return <dialog ref={dialog} className={styles.campaignDialog} aria-labelledby="campaign-heading"
    onCancel={event => { event.preventDefault(); if (!busy) onDismiss(); }}>
    {changes.length > 0 ? <section className={styles.compareQuiz}>
      <header>
        <span>Template v{template.version} · {template.title}</span>
        <h2 id="campaign-heading">Compare your edits</h2>
      </header>
      <p>Start with the latest version. Check only the edits you want to keep from this tab. You can review the quiz for free before you save{!quizOnly && " or build"}.</p>
      {changes.map(({label,latest,mine}, index) => <label key={index}>
        <input type="checkbox" checked={selectedChanges.includes(index)} aria-label={"Use my edit for " + label}
          onChange={e => setSelectedChanges(e.target.checked ? [...selectedChanges,index] : selectedChanges.filter(i => i !== index))}/>
        <span><strong>{label}</strong>
          <small>Latest</small><bdi>{latest || "No link yet"}</bdi>
          <small>My edit</small><bdi>{mine || "No link yet"}</bdi>
        </span>
      </label>)}
      <footer>
        <button type="button" className={styles.secondaryButton} onClick={onDismiss}>Cancel</button>
        <button type="button" className={styles.primaryButton} onClick={reviewChanges}>
          {selectedChanges.length ? "Review selected edits" : "Keep latest version"}
        </button>
      </footer>
    </section> : <form onSubmit={submit} autoComplete="off" noValidate>
      <header>
        <span>Template v{template.version} · {template.title}</span>
        <h2 id="campaign-heading">{adopting ? "Review template update" : updating ? "Review updated quiz" : copy ? "Edit your campaign" : saved ? "Resume your quiz" : "Personalize your copy"}</h2>
        {(adopting || updating) && <p className={styles.updateIntro}>{adopting && copy
          ? <>Your app uses v{copy.version}. Try the new answers below. Your main link carries over. Applying changes creates a draft for you to preview before publishing.</>
          : <>Your agency updated this template. Choose your wording and try each answer.</>}
          {!!previousLinks?.length && <> Answers can move. Open <strong>Links by answer</strong> to assign your saved buttons again.</>}</p>}
      </header>
      <div className={styles.campaignColumns}>
        <fieldset className={styles.campaignFields} disabled={busy || stale}>
          <label>Business name
            <input ref={formStart} required name="business" maxLength={56} placeholder="Northline Studio" value={business}
              onChange={e => { e.currentTarget.setCustomValidity(""); setBusiness(e.currentTarget.value); }} />
          </label>
          <label>Question
            <input ref={questionField} required name="question" maxLength={130} value={question}
              onChange={e => { e.currentTarget.setCustomValidity(""); setQuestion(e.currentTarget.value); }} />
          </label>
          {(adopting || updating) && previousQuestion && <div className={styles.questionOptions} role="group" aria-label="Compare questions">
            {[
              { label: "Use agency question", text: template.question },
              { label: "Use my saved question", text: previousQuestion },
            ].map(({ label, text }, i) => <button key={label} type="button" aria-label={label}
              aria-describedby={`question-option-${i}`} aria-pressed={question === text} onClick={() => {
                questionField.current?.setCustomValidity("");
                setQuestion(text);
              }}>
              <strong>{label}{question === text && <Check size={15} aria-hidden="true" />}</strong>
              <bdi id={`question-option-${i}`}>{text}</bdi>
            </button>)}
          </div>}
          <fieldset className={styles.swatches}>
            <legend>Accent color</legend>
            {(Object.keys(palettes) as Color[]).map(key => <label key={key}>
              <input type="radio" name="accent" value={key}
                checked={color === key} onChange={() => setColor(key)} />
              <span style={{ backgroundColor: palettes[key][0] }}>
                {color === key && <Check size={16} aria-hidden="true" />}
              </span>{key[0].toUpperCase() + key.slice(1)}
            </label>)}
          </fieldset>
          <label>Main button text
            <input ref={mainField} required name="main-button" maxLength={42} value={button} aria-describedby="main-button-hint"
              onChange={e => { e.currentTarget.setCustomValidity(""); setButton(e.currentTarget.value); setChoice(null); }} />
          </label>
          <p id="main-button-hint">{customCount === routes.length
            ? "All answers have their own buttons. Uncheck a custom link to use the main button."
            : "Answers without a custom link use this button and the URL below. Changes apply only to your copy."}</p>
          {(adopting || updating) && previousButton && <div className={styles.questionOptions} role="group" aria-label="Compare main buttons">
            {[
              { label: "Use agency button", text: template.cta },
              { label: "Use my saved button", text: previousButton },
            ].map(({ label, text }) => <button key={label} type="button" aria-pressed={button === text} onClick={() => {
              mainField.current?.setCustomValidity("");
              setButton(text);
              setChoice(null);
            }}>
              <strong>{label}{button === text && <Check size={15} aria-hidden="true" />}</strong>
              <bdi>{text}</bdi>
            </button>)}
          </div>}
          <label>Booking or funnel URL
            <input required={!onSave} type="url" name="destination" maxLength={300} placeholder="https://book.example.com/join" value={destination}
              spellCheck={false} aria-describedby="destination-hint"
              onChange={e => { e.currentTarget.setCustomValidity(""); setDestination(e.currentTarget.value); }} />
          </label>
          {sampleText && customCount < routes.length && validCampaignLink(link) && !isPracticeAddress(link) &&
            <p className={styles.sampleWarning} role="status">Your main button still says “{cta}”. Edit Main button text to describe your own page before sharing.</p>}
          {demo && <PracticePicker value={link} field="destination" main={mainSample} change={url=>{setDestination(url);setChoice(null);}}/>}
          {mainSample && (wrongMain || (mainSample.id === "checklist" && !link && !customCount)) &&
            <div className={styles.samplePlan}>
              <button type="button" className={styles.secondaryButton} aria-describedby="main-sample" onClick={event=>{
                const field = event.currentTarget.form?.elements.namedItem("destination");
                if (field instanceof HTMLInputElement) { field.setCustomValidity(""); field.focus(); }
                setDestination(mainSample.url);
                setChoice(null);
              }}>Use sample {mainSample.id}</button>
              <p id="main-sample" role="status">{wrongMain && "This sample doesn’t match the main button. "}
                “{cta}” uses the {mainSample.label.toLowerCase()} sample. For another destination, change the main button text or set a custom button under Links by answer.</p>
            </div>}
          <p id="destination-hint">{demo && <>Samples stay in the demo. </>}{onSave && (quizOnly ? "This link is optional. " : "You can save without this link. Add it before building. ")}
            Use a public HTTPS link without tracking parameters, fragments or access codes.</p>
          {!!customCount && !link && !quizOnly && <p role="status" className={styles.sampleWarning}>
            {demo ? "Choose a main sample above or enter a URL." : "Enter a main URL before building."} Every quiz needs a main link, even with custom buttons.
          </p>}
          {canFillSamples && <div className={styles.samplePlan}>
            <button type="button" className={styles.secondaryButton} onClick={fillSamples} aria-describedby="sample-plan">
              <PanelsTopLeft size={16} aria-hidden="true" />Use sample buttons
            </button>
            <p id="sample-plan">Try intake, calendar and offer in answer order. The calendar is also the main link. You can edit all three before building.</p>
          </div>}
          {!!examples.length && <p className={styles.sampleWarning} role="status">
            <strong>{practiceOnly ? "Replace demo links to build." : "For practice only."}</strong>{" "}
            Example {examples.length === 1 ? "address" : "addresses"} for {examples.join(", ")}.
            {" "}Use your own public calendar, intake or funnel links before sharing.
          </p>}
          {!!wrongAnswers.length && <p role="status" className={styles.sampleWarning}>
            Check {wrongAnswers.join(", ")} under Links by answer. Choose Use sample wording or edit the button text to match its sample.
          </p>}
          <button ref={linksButton} type="button" className={styles.routeToggle} aria-expanded={expanded} aria-controls="answer-links"
            aria-label="Links by answer" aria-describedby="route-count" onClick={() => setExpanded(!expanded)}>
            Links by answer
            <span id="route-count">{customCount ? `${customCount} custom` : previousLinks?.length ? "Reuse buttons" : "Optional"}</span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          <div className={styles.routePanel} id="answer-links" inert={!expanded}>
            <div>
              <p>Each checked answer needs button text and a link. Unchecked answers use the main link above.</p>
              {template.choices.map(({ label }, index) => {
                const route = routes[index];
                const sample = demo && route ? practiceDestination(route.destination.trim()) : undefined;
                const reused = previousLinks?.findIndex(button => button.cta === route?.cta && button.destination === route?.destination);
                return <div className={styles.routeRow} key={index}>
                  <label className={styles.routeChoice}>
                    <input type="checkbox" aria-label={`Custom link for ${label}`} checked={!!route}
                      onChange={e => updateRoute(index, e.currentTarget.checked ? { cta, destination: "" } : null, demo && e.currentTarget.checked)} />
                    {label}
                  </label>
                  {route && <div className={styles.routeFields} onFocus={() => setChoice(index)}>
                    {!!previousLinks?.length && <label>Reuse a saved button
                      <select aria-label={`Saved button for ${label}`} value={reused !== undefined && reused >= 0 ? reused : ""} onChange={e => {
                        const button = previousLinks[Number(e.currentTarget.value)];
                        if (!e.currentTarget.value || !button) return;
                        e.currentTarget.form?.querySelectorAll<HTMLInputElement>(`[name="button-${index}"],[name="link-${index}"]`)
                          .forEach(input => input.setCustomValidity(""));
                        updateRoute(index, { ...button });
                      }}>
                        <option value="" disabled>Choose a saved button</option>
                        {previousLinks.map((button, i) => <option key={i} value={i}>{button.cta} · {button.destination}</option>)}
                      </select>
                    </label>}
                    <label>Button text
                      <input required name={`button-${index}`} aria-label={`Button text for ${label}`} maxLength={42}
                        value={route.cta} onChange={e => {
                          e.currentTarget.setCustomValidity("");
                          updateRoute(index, { ...route, cta: e.currentTarget.value });
                        }} />
                    </label>
                    <label>URL
                      <input required type="url" name={`link-${index}`} aria-label={`URL for ${label}`} maxLength={300}
                        placeholder="https://offer.example.com/start" spellCheck={false} aria-describedby="destination-hint"
                        value={route.destination} onChange={e => {
                          e.currentTarget.setCustomValidity("");
                          updateRoute(index, { ...route, destination: e.currentTarget.value });
                        }} />
                    </label>
                    {demo && <PracticePicker value={route.destination.trim()} field={"link-"+index} answer={label}
                      change={url=>{
                        const follow = suggested.current.has(index);
                        const text = follow ? practiceDestination(url)?.cta ?? cta : route.cta;
                        updateRoute(index, { cta: text, destination: url }, follow);
                      }}/>}
                    {sample && route.cta !== sample.cta && <button type="button" className={styles.sampleWording}
                      aria-label={"Use sample wording for "+label} onClick={event=>{
                        const input = event.currentTarget.form?.elements.namedItem("button-"+index);
                        if (input instanceof HTMLInputElement) { input.setCustomValidity(""); input.focus(); }
                        updateRoute(index, { ...route, cta: sample.cta }, true);
                      }}>Use sample wording · {sample.cta}</button>}
                  </div>}
                </div>;
              })}
            </div>
          </div>
        </fieldset>
        <section className={styles.campaignSample} aria-label="Campaign preview" style={{ borderTopColor: palettes[color][0] }}>
          <strong style={{ color: palettes[color][1] }}>{business.trim() || "Your business"}</strong>
          <h3>{template.headline}</h3>
          <p>{question.trim() || "Your question"}</p>
          {template.choices.map((item, index) => <button type="button" key={index} aria-pressed={choice === index}
            style={choice === index ? { backgroundColor: palettes[color][0] } : undefined}
            onClick={() => setChoice(choice === index ? null : index)}>
            {item.label} <ChevronRight size={14} aria-hidden="true" />
          </button>)}
          <div aria-live="polite">
            {choice !== null && <p>{template.choices[choice].result}</p>}
            <strong>{validButtonText(selected?.cta ?? cta) ? selected?.cta ?? cta : "Your button text"}</strong>
            <small>{validCampaignLink(previewLink) ? previewLink : "Your booking or funnel link"}</small>
            {demo && practiceDestination(previewLink) && <small>Demo · {practiceDestination(previewLink)?.label}</small>}
          </div>
        </section>
      </div>
      {adopting && copy && <section className={styles.quizCheck} aria-label="Check updated destinations">
        <strong>Where each answer goes</strong>
        {template.choices.map(({label}, i) => {
          const target = normalized[i] ?? proposal;
          return <div key={label}><bdi>{label}</bdi><span><bdi>{target.cta}</bdi><small>{target.destination || "Add a link"}</small></span></div>;
        })}
        {unchanged ? <p role="status">This matches your current quiz. Cancel to keep it without using an edit.</p> :
          <label><input type="checkbox" disabled={busy || stale} checked={checkedQuiz === reviewKey}
            onChange={e => setCheckedQuiz(e.currentTarget.checked ? reviewKey : "")} />I checked the answers and links</label>}
      </section>}
      {!updating && <p id="campaign-notice" className={styles.campaignNotice}>{demo
        ? "Local demo. Try an answer to see the result. Links stay inside the preview."
        : quizOnly ? "Try each answer in the preview. Use fictional details. Only you can resume this quiz in your workspace."
        : supervised === "restored" ? "You can try the quiz here. Building and publishing are closed on this restored copy."
        : <>{generationCostNotice} Use fictional content only. {privatePreview ? "Open your private draft from your signed-in workspace. Publishing creates a separate public site." : "Anyone with the preview link can view your draft. Other creators may be able to copy the app."} {supervised
          ? copy
            ? canGenerate ? "Choosing Apply changes uses your one approved edit. Check every result and link first. Publishing needs separate approval." : "Editing requires separate approval and available credits."
            : approval ? "" : canGenerate ? "This uses your one approved build. Check every result and link before submitting." : "Building requires separate approval and confirmed credits."
          : "Check every result and link before publishing."}</>}</p>}
      {error && <div className={styles.error} role="alert"><CircleAlert size={16} /><span>{error}</span></div>}
      {separateVersion && <section className={styles.quizCheck} aria-label="Unsent quiz changes">
        <strong>Keep your edits before closing</strong>
        <p>Copy any details you need. Closing clears this form. Open the latest quiz and match each link to its answer again.</p>
        <textarea readOnly aria-label="Your unsent quiz" rows={6} onFocus={event => event.target.select()}
          value={[proposal.business, color, proposal.question, cta + " · " + link,
            ...template.choices.map(({label}, i) => {
              const target = normalized[i] ?? proposal;
              return label + " → " + target.cta + " · " + target.destination;
            })].join("\n")} />
      </section>}
      {checkCredits && <p className={styles.campaignNotice} role="status">
        {funding === "checking" ? "Checking your workspace credits…" :
          funding === "reserved" ? "Your credits are reserved for work in progress. Refresh after it finishes." :
          funding === "negative" && supervised ? "Your workspace balance is below zero. Contact support to review your charges." :
          funding === "negative" ? "Your workspace balance is below zero. Check unexpected charges with support before buying another pack." :
          funding === "empty" && supervised ? "There are no available credits. You can still try the quiz for free." :
          funding === "empty" ? "Your workspace needs credits to build. Wait for your payment and available balance before starting." :
          "Your credit balance is unavailable. Refresh to check again."}
      </p>}
      {!stale && onSave && <p className={styles.campaignNotice} id="quiz-save-notice">
        {updating ? "Replacing your saved quiz keeps only the question and links shown here. Cancel keeps your previous save. This step is free."
          : needsLink && !quizOnly ? "Save now and add your booking or funnel link when you’re ready to build."
          : saved ? "Save to update this quiz. Cancel keeps the last saved version." : "Save one quiz in your account for free."}{!quizOnly && !updating && " Saving won’t start a build or a purchase."}
      </p>}
      {!stale && !copy && !onSave && !error && <p className={styles.campaignNotice}>
        Changes here won’t be saved. To update a saved quiz, close this form and choose Resume quiz.
      </p>}
      {!stale && !onSave && checkCredits && <p className={styles.campaignNotice}>
        Keep this tab open to preserve your draft. <a href="/workspace" target="_blank" rel="noopener noreferrer">Open your workspace in a new tab</a> and review Credits &amp; account.
      </p>}
      {approval && <div className={styles.quizApproval}>
        <p id="quiz-approval-status" role="status" aria-atomic="true">
          {approval.checking ? "Checking approval, payment and credits…"
            : approval.unavailable ? "We couldn’t confirm your approval or payment. Try again here. Don’t pay again."
            : canGenerate ? "One build approved. Check every answer and link before you build."
            : "Payment confirmed. Ask your agency about first build approval, then refresh here."}
        </p>
        <button className={styles.refreshLimits} type="button" disabled={busy}
          aria-describedby="quiz-approval-status" aria-busy={approval.checking} aria-disabled={approval.checking}
          onClick={() => { if (!approval.checking) approval.refresh(); }}>
          <RefreshCw size={15} aria-hidden="true" className={approval.checking ? styles.spinner : undefined} />
          Refresh approval
        </button>
      </div>}
      <footer>
        <button type="button" className={styles.secondaryButton} onClick={onDismiss} disabled={busy}>Cancel</button>
        {checkCredits && <button type="button" className={styles.secondaryButton} disabled={busy}
          aria-busy={funding === "checking"} aria-disabled={funding === "checking"} onClick={() => {
            if (funding === "checking") return;
            refreshing.current = true;
            onRefreshCredits();
          }}><RefreshCw size={16} aria-hidden="true" className={funding === "checking" ? styles.spinner : undefined} />Refresh credits</button>}
        {!stale && onSave && <button type="button" aria-describedby="quiz-save-notice"
          className={updating || quizOnly || checkCredits || needsLink ? styles.primaryButton : styles.secondaryButton} disabled={busy || approval?.checking}
          onClick={e => {
            const details = fields(e.currentTarget.form!, "save");
            if (details) onSave(details);
          }}>{saving ? "Saving…" : updating ? "Replace saved quiz" : checkCredits ? "Save & review credits" : "Save for later"}</button>}
        {stale ? <button className={styles.primaryButton} type="button" onClick={onRefresh} disabled={busy}>
          {separateVersion ? "Close and refresh" : copy ? "Refresh app" : "Refresh workspace"}
        </button> : !quizOnly && !updating && <button ref={submitButton} className={styles.primaryButton} type="submit" aria-describedby="campaign-notice" disabled={disabled}>
          {busy && !saving ? <Loader2 size={16} className={styles.spinner} /> : <ArrowRight size={15} />}
          {busy && !saving ? "Starting…" : copy ? "Apply changes" : "Build from template"}
        </button>}
      </footer>
    </form>}
  </dialog>;
}
