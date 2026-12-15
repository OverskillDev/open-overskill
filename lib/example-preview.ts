import { examples, findExample, type Example } from "./showcase";

type SampleState = { demoExample?: { id: string; edited: boolean } };

// Only the initial prompt selects a sample. Edits advance that app’s own
// template, even if another example's prompt arrives on the same app ID.
export function exampleBuild(existing: SampleState | undefined, prompt: string) {
  const example = existing
    ? findExample(existing.demoExample?.id)
    : examples.find(item => item.prompt === prompt);
  if (!example) return {};
  return {
    name: example.title,
    demoExample: { id: example.id, edited: existing?.demoExample?.edited === true || prompt === example.edit },
  };
}

export function demoResponse(app: SampleState & {prompt:string}) {
  const example = findExample(app.demoExample?.id);
  if (!example) return "Your sample preview is ready. This demonstration uses a fixed template. No AI generation or credits were used.";
  if (app.prompt === example.edit) return `The demo now includes “${example.editTitle}”. Try checking off a task in the preview. No credits were used.`;
  if (app.demoExample?.edited) return "The sample edit is already in place. This demo saves your request but cannot generate further changes.";
  const intro = app.prompt === example.prompt ? "Your interactive sample is ready." : "Your request is saved. The preview is unchanged.";
  return `${intro} This demo supports one example edit. Try “${example.edit}”`;
}

// The sandboxed document contains only developer-authored sample data.
// Native inputs work without scripts, network access, or form submission.
const samples = {
  academy: {
    category: "Member kitchen",
    art: `<g transform="rotate(-16 98 72)">
      <ellipse cx="98" cy="122" rx="78" ry="9" fill="#c5501d" opacity=".28"/>
      <path d="M14 87C14 28 91 5 139 26Q187 46 168 97C145 137 11 132 14 87Z" fill="#b64e21"/>
      <path d="M14 80C15 30 91 5 139 26Q182 42 168 79C140 114 13 123 14 80Z" fill="#ea8130"/>
      <path d="M35 85Q35 45 75 25Q49 59 51 86ZM74 86Q68 39 109 22Q86 47 91 82ZM118 77Q109 45 134 29Q124 50 135 70Z" fill="#fff5cb"/>
      <g fill="#863616"><circle cx="59" cy="66" r="2"/><circle cx="103" cy="83" r="2"/><circle cx="147" cy="52" r="2"/><circle cx="112" cy="45" r="2"/><circle cx="30" cy="68" r="2"/></g>
    </g>`,
    subtitle: "A little flour and a little practice.",
    checklist: ["Feed starter", "Fold dough", "Bake loaf"],
    body: `<section>
      <small>Course · Lesson 4 of 12</small><h2>Sourdough 101</h2>
      <div class="track"><i></i></div>
      <details open><summary>Shaping the loaf</summary>
        <p>Fold the edges toward the center. Turn the dough over and draw it toward you to tighten the surface.</p>
        <label><input type="checkbox"><span>Mark lesson complete</span><strong>Lesson complete</strong></label>
      </details>
    </section>
    <details class="card"><summary>Thursday bake-along · 6 pm ET</summary>
      <p>Join Priya for a live shaping session. Bring your rested dough, a work surface and a bench scraper.</p>
    </details>`,
  },
  agency: {
    category: "Artwork · Round 02",
    art: `<g transform="rotate(-10 90 70)">
      <rect x="40" y="12" width="104" height="126" rx="3" fill="#43288b"/>
      <rect x="34" y="6" width="104" height="126" rx="3" fill="#fffbee"/>
      <path d="M34 95 76 53H34V6H80V46L123 6H138V63H98L138 103V132H93V91L51 132H34Z" fill="#9568ed"/>
      <circle cx="84" cy="69" r="29" fill="#38175a"/><circle cx="84" cy="69" r="12" fill="#f2ff86"/>
    </g>`,
    subtitle: "Choose a direction for the new identity.",
    checklist: ["Logo files", "Color guide", "Launch assets"],
    body: `<section>
      <small>Identity system · V2</small><h2>Client approvals</h2>
      <p>The new mark pairs a violet star with a bright center. Review this direction for the launch poster.</p>
      <fieldset><legend>Artwork decision</legend>
        <label><input type="radio" name="decision">Approve artwork</label>
        <label><input type="radio" name="decision">Request changes</label>
      </fieldset>
      <p class="result">Sample decision selected. No message was sent.</p>
    </section>
    <details class="card"><summary>What changed in this round?</summary>
      <p>The mark has a stronger silhouette and more space around the center so it reads clearly at small sizes.</p>
    </details>`,
  },
  coaching: {
    category: "One-on-one · 30 minutes",
    art: `<g transform="rotate(10 90 70)">
      <rect x="31" y="18" width="124" height="112" rx="14" fill="#114c90"/>
      <rect x="26" y="11" width="124" height="112" rx="14" fill="#fff"/>
      <path d="M26 39V25Q26 11 40 11H136Q150 11 150 25V39Z" fill="#2063cc"/>
      <path d="M54 4V22M122 4V22" stroke="#153b72" stroke-width="8" stroke-linecap="round"/>
      <path d="M48 59H140M48 81H140M48 103H140" stroke="#a7ceff" stroke-width="11" stroke-dasharray="13 19"/>
      <circle cx="87" cy="81" r="15" fill="#2363ce"/>
      <path d="M80 81L85 86 94 76" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
    </g>`,
    subtitle: "Plan your next session with Alex.",
    checklist: ["Pick a goal", "Note one win", "Bring a question"],
    body: `<section>
      <small>Tuesday · Eastern time</small><h2>Choose a time</h2>
      <p>These are example times. Your selection stays in this preview.</p>
      <fieldset><legend>Available times</legend>
        <label><input type="radio" name="slot">9:00 am</label>
        <label><input type="radio" name="slot">11:30 am</label>
        <label><input type="radio" name="slot">2:00 pm</label>
      </fieldset>
      <p class="result">Time selected. No appointment was booked.</p>
    </section>
    <details class="card"><summary>What will we cover?</summary>
      <p>Start with a recent win, work through a challenge and choose one action for the week ahead.</p>
    </details>`,
  },
} satisfies Record<Example["id"], { category: string; art: string; subtitle: string; checklist: string[]; body: string }>;

const styles = `
  *{box-sizing:border-box}
  .academy{--bg:#fff8ec;--ink:#492615;--color:#9f3c0c;--tint:#ffdfa7;--title:Georgia,serif}
  .agency{--bg:#f6f4ff;--ink:#241744;--color:#6032ae;--tint:#ddd0ff;--title:Arial,sans-serif}
  .coaching{--bg:#f2f8ff;--ink:#112f52;--color:#1556ad;--tint:#cde9ff;--title:Arial,sans-serif}
  body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif}
  main{max-width:820px;margin:auto;padding:0 clamp(12px,4vw,36px) 24px}
  header,header b,fieldset,label,.hero{display:flex;align-items:center}
  header{padding:18px 0;justify-content:space-between;gap:6px;flex-wrap:wrap}
  header b{overflow-wrap:anywhere;gap:8px;letter-spacing:-.5px}
  header span{font-size:11px;border-radius:50%;padding:7px;background:var(--ink);color:var(--bg)}
  small{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:var(--color)}
  .hero,.card,section{border-radius:18px;padding:clamp(16px,4vw,28px)}
  .hero{background:var(--tint);justify-content:space-between;gap:8px}
  svg{width:32%;max-width:190px;flex:none}
  h1{font:600 clamp(25px,6vw,44px)/1.05 var(--title);letter-spacing:-.04em;margin:8px 0}
  h2{font-size:21px;line-height:1.25;letter-spacing:-.7px;margin:4px 0 10px}
  p{margin:6px 0 0;font-size:14px;max-width:52ch}
  .card,section{background:#fff;margin-top:14px;border:1px solid #0001}
  .card{padding-block:12px}
  .track{height:7px;border-radius:20px;background:var(--bg);margin:16px 0;overflow:hidden}
  .track i{display:block;width:25%;height:100%;background:var(--color);transition:width 250ms cubic-bezier(.22,1,.36,1)}
  section:has(input:checked) .track i{width:33.333%}
  summary{font-weight:650;cursor:pointer;padding:6px 0}
  fieldset{gap:8px;flex-wrap:wrap;border:0;margin:12px 0 0;padding:0;min-width:0}
  legend{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  label{cursor:pointer;border:1px solid #0002;border-radius:10px;gap:8px;padding:10px 12px;min-height:44px;font-size:14px;font-weight:550;transition:background-color 150ms ease-in-out}
  input{width:16px;height:16px;accent-color:var(--color);margin:0;flex:none}
  label:has(input:checked){background:var(--tint);border-color:var(--color)}
  label:has(:focus-visible),summary:focus-visible{outline:2px solid var(--color);outline-offset:3px}
  details label{margin-top:14px;width:fit-content}
  label strong,input:checked+span,.result{display:none}
  input:checked~strong,fieldset:has(:checked)+.result{display:block}
  .result{font-size:13px;color:var(--color);font-weight:600;margin-top:12px}
  footer{font-size:12px;line-height:1.6;padding:18px 2px}
  @media(max-width:420px){svg{width:24%}.hero p{font-size:13px}fieldset label{flex:1 0 auto}}
  @media(max-width:320px){.hero{position:relative}.hero svg{position:absolute;top:8px;right:10px;width:48px}.hero small{display:block;max-width:calc(100% - 48px)}}
  @media(prefers-reduced-motion:reduce){label,.track i{transition:none}}
`;

// A temporary name in the gallery has no saved initials. Never pair it
// with another studio's initials. An explicitly blank mark uses the builder icon.
export function exampleMark(example: Example, name?: string, mark?: string) {
  if (mark !== undefined) return mark || "‹/›";
  const label = name?.trim();
  if (!label || label === example.name) return example.mark;
  return label.split(/\s+/u).filter(word => /^[\p{L}\p{N}]/u.test(word))
    .slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase() || "‹/›";
}

export function examplePreview(app: SampleState, brand?: string, mark?: string) {
  const example = findExample(app.demoExample?.id);
  if (!example) return;
  const sample = samples[example.id];
  const escapeText = (value:string) => value
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const label = escapeText(brand?.trim().slice(0,36) || example.name);
  const initials = escapeText(exampleMark(example,brand,mark));
  const extra = app.demoExample?.edited
    ? `<section><small>Added in your edit</small><h2>${example.editTitle}</h2>
       <fieldset aria-label="${example.editTitle}">${sample.checklist.map(task =>
          `<label><input type="checkbox">${task}</label>`).join("")}</fieldset></section>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${example.title} · Demo</title><style>${styles}</style></head>
    <body class="${example.id}"><main>
      <header><b><span>${initials}</span>${label}</b><small>Interactive demo</small></header>
      <div class="hero"><div><small>${sample.category}</small><h1>${example.title}</h1><p>${sample.subtitle}</p></div>
        <svg viewBox="0 0 180 146" aria-hidden="true">${sample.art}</svg>
      </div>
      ${extra}${sample.body}
      <footer>Simulated app · Powered by Overskill<br>Sample selections reset when you reload. No credits were used.</footer>
    </main></body></html>`;
}
