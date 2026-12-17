import { validPublicText } from "./quiz-template";

export const trackerStart = "Build a progress tracker.";
export const trackerExample = `${trackerStart}
Client: Cedar Fitness
Title: Your first week
- Book a welcome tour
- Try a beginner class
- Plan your next visit`;

// The brief is the complete versioned definition. Never expose conversation
// history, an account identity, or a previous version in a reusable brief.
export function parseTracker(prompt: string) {
  const [start, clientLine, titleLine, ...lines] = prompt.split(/\r?\n/);
  if (start !== trackerStart || !clientLine?.startsWith("Client: ") || !titleLine?.startsWith("Title: ") ||
      lines.length < 2 || lines.length > 6 || lines.some(line => !line.startsWith("- "))) return null;
  const client = clientLine.slice(8).trim(), title = titleLine.slice(7).trim();
  const steps = lines.map(line => line.slice(2).trim());
  if (client.length + title.length > 60 || !validPublicText(client, 60) || !validPublicText(title, 60) ||
      steps.some(step => !validPublicText(step, 90)) ||
      new Set(steps.map(step => step.toLowerCase())).size !== steps.length) return null;
  return {client, title, steps};
}

const escape = (text: string) => text.replace(/[&<>"']/g, ch =>
  ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[ch]!);

// Native checkboxes keep the sandboxed preview script-free. The nth checked
// input selects the count in any order. Use sibling chains since Chromium
// can leave :nth-child(n of :checked) stale when a checkbox changes.
export function trackerPreview(prompt: string, brand?: string) {
  const spec = parseTracker(prompt);
  if (!spec) return "<p>Tracker preview unavailable.</p>";
  const {client, title, steps} = spec;
  const size = steps.length;
  const counts = Array.from({length:size + 1}, (_, n) => n);
  const rules = counts.slice(1).map(n => {
    const checked = Array(n).fill("input:checked").join(" ~ ");
    const selector = `.list:has(> ${checked}) ~ .summary`;
    return `${selector} .s${n-1}{display:none}
${selector} .s${n}{display:block}
${selector} .fill{transform:scaleX(${n/size})}`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · ${escape(client)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f6ed;color:#112f29;font:16px/1.45 system-ui,sans-serif;overflow-wrap:anywhere}
main{width:min(100% - 28px,540px);margin:clamp(14px,5vw,44px) auto}
header,footer{font-size:13px;color:#47645b;padding:0 4px}header{font-weight:650;margin-bottom:14px}
form{background:white;border:1px solid #d7e1d6;border-radius:22px;overflow:hidden;box-shadow:0 10px 30px #15352609}
section{background:#123d35;color:white;padding:clamp(20px,5vw,32px)}
strong{display:block;color:#d1f58e;letter-spacing:.025em;font-size:15px}
h1{font-size:clamp(29px,6vw,42px);line-height:1.1;letter-spacing:-.04em;margin:10px 0 0}
.list{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;padding:6px 20px}
input{width:22px;height:22px;margin:0 14px 0 0;accent-color:#126654;cursor:pointer}
label{padding:18px 0;cursor:pointer;border-block-end:1px solid #e4eae4;font-weight:550;transition:color .15s ease-out}
label:last-child{border:0}input:checked+label{text-decoration:line-through;color:#4d7167}
.summary{padding:14px 20px;background:#eff5e8;font-size:14px;font-weight:650}
.track{overflow:hidden;background:#d5e1d4;border-radius:12px;margin-top:9px}
.fill{height:7px;transform:scaleX(0);transform-origin:left;background:#126654;transition:transform .25s ease-out}
.state{display:none}.s0{display:block}
${rules}
button{border:0;background:transparent;color:#185d51;font:inherit;font-size:14px;text-decoration:underline;text-underline-offset:3px;cursor:pointer;padding:14px 20px}
:focus-visible{outline:3px solid #195fbc;outline-offset:3px}button:focus-visible{outline-offset:-5px}
footer{margin-top:16px}footer p{margin:5px 0}
@media(prefers-reduced-motion:reduce){label,.fill{transition:none}}
</style></head><body><main>
<header>${escape(brand || "Sample studio")}</header>
<form autocomplete="off" method="dialog">
<section><strong>${escape(client)}</strong><h1>${escape(title)}</h1></section>
<div class="list">${steps.map((step,i) => `<input type="checkbox" id="step${i}"><label for="step${i}">${escape(step)}</label>`).join("")}</div>
<div class="summary" role="status" aria-atomic="true">
${counts.map(n => `<span class="state s${n}">${n} of ${size} complete${n===size ? " · All steps complete" : ""}</span>`).join("")}
<div class="track" aria-hidden="true"><div class="fill"></div></div></div>
<button type="reset">Start again</button></form>
<footer><p>Simulated app. No AI or charges. Checkmarks reset on reload.</p><p>Powered by Overskill</p></footer>
</main></body></html>`;
}
