// Both the showcase and the operator editor start from these public examples.
// JSON carries only quiz wording. The standalone sample also shows the two
// display names. Neither file includes an audience or a live destination.
import { QUIZ_FILE_LIMIT, QuizValidationError, serializeQuizFile, validButtonText, validateQuizContent } from "./quiz-template";
import type { CampaignContent } from "./white-label";

// The website and downloaded file use the same fictional choices.
export const sampleTimes = ["Tuesday at 10 am", "Thursday at 2 pm"] as const;
export const sampleChecklist = [
  "Record how many people reach this step.",
  "Apply the change above to a copy of your funnel.",
  "Compare how many people reach the next step in each version.",
] as const;

export const appointmentQuiz: CampaignContent = {
  title: "First appointment",
  headline: "What kind of visit would help you most?",
  question: "Where are you in the process?",
  choices: [
    { label: "I’m just exploring", result: "Start with a short introduction. Bring your top question and we’ll walk through your options." },
    { label: "I have a specific project", result: "Choose a planning session. Bring a rough budget and your preferred start date." },
    { label: "I’m already a client", result: "Schedule a follow-up. We’ll look at what has changed since your last visit." },
  ],
  cta: "Check appointment times",
};

export const funnelQuiz: CampaignContent = {
  title: "Funnel health check",
  headline: "Find the first change to make in your funnel",
  question: "Where do you lose the most people?",
  choices: [
    { label: "Before they sign up", result: "Start with the opt-in page. Make one clear promise and ask for only the details you need." },
    { label: "After they sign up", result: "Review your first follow-up. Give each new lead one simple step they can take today." },
    { label: "At checkout", result: "Test checkout on your phone. Check that the total, payment terms and next step are easy to find." },
  ],
  cta: "Get the funnel checklist",
};

function saveFile(file: Blob, filename: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function slug(title: string) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"") || "campaign";
}

// Only the two fixed sample labels distinguish files from the walkthrough.
// The operator editor still exports by template title alone.
export function downloadQuiz(template: CampaignContent, sample?: "consultation" | "fitness") {
  const file = new Blob([serializeQuizFile(template)], {type:"application/json"});
  const filename = (sample ? sample + "-" : "") + slug(template.title) + ".quiz.json";
  saveFile(file, filename);
  return filename;
}

function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

// Always render a new document from text. Copying the preview DOM could
// carry site resources, controls or the previous client's active answer.
// Keep this version stable so owners can reuse earlier offline downloads.
export function renderOfflineQuizV1(template: CampaignContent, brand: string, client: string): string {
  const quiz = validateQuizContent(template);
  // Display names can include literal angle brackets. Keep the existing
  // link and credential checks, then escape the original text below.
  if (![brand, client].every(name => validButtonText(name.replace(/[<>]/g, " ")))) {
    throw new Error("Use fictional names without links, email addresses or credentials.");
  }
  const next = quiz.title === funnelQuiz.title
    ? `<p>Try this checklist on your next funnel review.</p>
       <ol>${sampleChecklist.map(step => `<li>${step}</li>`).join("\n         ")}</ol>`
    : `<p>Pick a time to simulate a booking.</p>
       ${sampleTimes.map(time =>
         `<details name="time"><summary>${time}</summary><p>Sample only. Nothing was booked or sent.</p></details>`
       ).join("")}`;
  const answers = quiz.choices.map(({label, result}) => `
    <details name="answer">
      <summary>${escapeText(label)}</summary>
      <p>${escapeText(result)}</p>
      <details class="next">
        <summary>${escapeText(quiz.cta)}</summary>
        ${next}
      </details>
    </details>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="format-detection" content="telephone=no">
<title>${escapeText(client)} · ${escapeText(quiz.title)} · Offline sample</title>
<style>
* {box-sizing:border-box}
body {--tone:#075e57;--ink:#1c2f2a;--back:#cef0e8;--edge:#bbdbd5;
  margin:0;padding:clamp(12px,4vw,48px);
  background:radial-gradient(var(--edge) 1px,transparent 1px) 0 0/16px 16px,var(--back);
  font:1rem/1.5 system-ui,sans-serif;color:var(--ink);overflow-wrap:anywhere}
.warm {--tone:#8b3824;--ink:#30211c;--back:#ffe6d4;--edge:#f5c9ab}
main {width:min(100%,36rem);margin:0 auto;padding:clamp(18px,5vw,44px);background:white;
  border-radius:22px;box-shadow:0 14px 42px #1f473818}
header,strong {display:flex;align-items:center;gap:10px;color:var(--tone)}
header {justify-content:space-between;flex-wrap:wrap}
header span {display:grid;place-items:center;background:var(--tone);color:white;flex:none;
  width:34px;height:34px;border-radius:50% 50% 50% 16%;font:italic bold 20px Georgia,serif}
.warm header span {border-radius:10px 2px;font-family:Arial,sans-serif}
h1 {font:500 clamp(1.75rem,5vw,2.6rem)/1.1 Georgia,serif;letter-spacing:-.035em;text-wrap:balance;margin:26px 0 12px}
.warm h1 {font-family:system-ui,sans-serif;font-weight:650}
p {margin:0 0 20px}
details {border:1px solid var(--edge);margin-top:10px;border-radius:12px}
details[open] {border-color:var(--tone)}
summary {cursor:pointer;color:var(--tone);font-weight:600;padding:13px 16px;
  display:flex;align-items:center;justify-content:space-between;gap:12px;list-style:none;border-radius:11px}
summary::-webkit-details-marker {display:none}
summary:focus-visible {outline:3px solid var(--tone);outline-offset:3px}
summary::after {content:"";flex:none;width:14px;height:8px;background:currentColor;
  clip-path:polygon(0 20%,10% 0,50% 70%,90% 0,100% 20%,50% 100%)}
details[open]>summary::after {transform:scaleY(-1)}
details p,.next,details[name=time] {margin:0 16px 16px}
.next {border:0}
.next>summary {background:var(--tone);color:white}
.next>p {margin:12px 0}
details[name=time] {margin:8px 0 0}
ol {padding-left:1.5em}
li+li {margin-top:6px}
footer {margin-top:24px;padding-top:16px;border-top:1px solid var(--edge);font-size:.875rem;text-align:center}
footer p {margin:0 0 6px}
@media (hover:hover) {summary:hover {background:var(--back)}.next>summary:hover {background:var(--ink)}}
@media (prefers-reduced-motion:no-preference) {
  summary {transition:background-color 150ms ease-out}
  summary::after {transition:transform 250ms cubic-bezier(.22,1,.36,1)}
}
</style>
</head>
<body class="${client === "Cedar Fitness" ? "warm" : "cool"}">
<main>
  <header><strong><span aria-hidden="true">${escapeText(Array.from(client)[0])}</span>${escapeText(client)}</strong>
    <small>Offline sample</small></header>
  <h1>${escapeText(quiz.headline)}</h1>
  <p>${escapeText(quiz.question)}</p>
  ${answers}
  <footer>
    <p>Choose an answer to try the quiz. Nothing is sent or saved.</p>
    Built with ${escapeText(brand)} · Powered by Overskill
  </footer>
</main>
</body>
</html>`;
}

export function downloadSampleQuiz(template: CampaignContent, brand: string, client: string): void {
  const html = renderOfflineQuizV1(template, brand, client);
  saveFile(new Blob([html], { type:"text/html;charset=utf-8" }), slug(client + "-" + template.title) + ".html");
}

// Admin reads the text slots of our own offline file locally. Never load
// the document into a browser, fetch its resources or copy its markup.
// Re-render every byte so a changed or unrelated page can't become a draft.
export function readOfflineQuizV1(bytes: Uint8Array): CampaignContent {
  const invalid = new QuizValidationError("Choose the original file from Download offline quiz. If your builder uses an older format, try Download quiz data (JSON) in the quiz editor.");
  if (!bytes.length || bytes.length > QUIZ_FILE_LIMIT) throw invalid;
  try {
    const html = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(bytes);
    const decode = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&#39;", "'")
      .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
    const slot = (pattern: RegExp) => {
      const value = pattern.exec(html)?.[1];
      if (!value) throw invalid;
      return decode(value);
    };
    const brand = slot(/Built with ([^<]+) · Powered by Overskill\n/);
    const client = slot(/<\/span>([^<]+)<\/strong>/);
    const title = slot(/<title>([^<]+) · Offline sample<\/title>/).slice((client + " · ").length);
    const content = validateQuizContent({
      title,
      headline: slot(/<h1>([^<]+)<\/h1>/),
      question: slot(/<\/h1>\n  <p>([^<]+)<\/p>/),
      choices: Array.from(html.matchAll(/<details name="answer">\n      <summary>([^<]+)<\/summary>\n      <p>([^<]+)<\/p>/g),
        match => ({label:decode(match[1]), result:decode(match[2])})),
      cta: slot(/<details class="next">\n        <summary>([^<]+)<\/summary>/),
    });
    if (renderOfflineQuizV1(content, brand, client) !== html) throw invalid;
    return content;
  } catch {
    throw invalid;
  }
}
