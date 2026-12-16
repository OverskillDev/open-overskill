import { isExampleAddress, palettes, practiceDestination, type CampaignCopy } from "./white-label";
import { sampleChecklist, sampleTimes } from "./quiz-starters";

// The preview runs under the same scriptless sandbox as the other local examples.
// Keep user content in text nodes, including the destination. Never construct a link.
function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

// Practice choices are explicit. A client URL or a quiz title can never
// select a service by inference. These examples have no forms or links.
function practiceStep(address: string, index: number): string {
  switch (practiceDestination(address)?.id) {
    case "calendar":
      return `<div class="practice"><strong>Sample calendar</strong>Try a time without booking.
        ${sampleTimes.map(time => `<details name="slot-${index}"><summary>${escapeText(time)}</summary>
          <div>You chose ${escapeText(time)}. Nothing was booked.</div></details>`).join("")}</div>`;
    case "intake":
      return `<div class="practice"><strong>Sample intake</strong>See what a fictional lead could request.
        <details><summary>Review sample contact</summary>
          <div>Jordan Lee · Interested in an introduction · Prefers email. No contact was created.</div>
        </details></div>`;
    case "offer":
      return `<div class="practice"><strong>Sample offer</strong>Intro session with a personal follow-up plan.
        <details><summary>Review sample order</summary>
          <div>One introductory session. No payment was taken.</div>
        </details></div>`;
    case "checklist":
      return `<div class="practice"><strong>Sample checklist</strong>
        <ol>${sampleChecklist.map(step => `<li>${escapeText(step)}</li>`).join("")}</ol></div>`;
    default:
      return isExampleAddress(address) ? "<div>Example address. Replace it before sharing with visitors.</div>" : "";
  }
}

export function campaignPreview(campaign: CampaignCopy, builder?: string): string {
  const [accent, ink] = Object.hasOwn(palettes, campaign.color) ? palettes[campaign.color] : palettes.grass;
  const { choices, routes } = campaign;
  const answers = choices.map(({ label }, index) =>
    `<label><input id="answer-${index}" type="radio" name="answer"><span>${escapeText(label)}</span></label>`).join("");
  const results = choices.map(({ result }, index) =>
    `<p id="result-${index}">${escapeText(result)}</p>`).join("");
  const showSelected = choices.map((_, index) =>
    `fieldset:has(#answer-${index}:checked) + section :is(#result-${index},#route-${index}){display:block}`).join("\n");
  const button = (values: Pick<CampaignCopy, "cta" | "destination">, index = -1) =>
    `<details${index < 0 ? "" : ` id="route-${index}"`}><summary>${escapeText(values.cta)}</summary>
        ${practiceStep(values.destination, index)}
        <div>Preview only. No link was opened.<code>${escapeText(values.destination)}</code></div>
      </details>`;
  const buttons = routes || practiceDestination(campaign.destination)
    ? choices.map((_, i) => button(routes?.[i] ?? campaign, i)).join("") : button(campaign);

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeText(campaign.title)} · Demo</title>
<style>
  :root{--accent:${accent};--ink:${ink};--wash:color-mix(in srgb,var(--accent) 15%,white)}
  *{box-sizing:border-box}
  body{margin:0;font:15px/1.5 system-ui,sans-serif;color:#17201e;background:var(--wash);overflow-wrap:anywhere}
  main{max-width:680px;margin:auto;padding:clamp(12px,4vw,32px)}
  header,header b,summary,label{display:flex;align-items:center;gap:10px}
  header{justify-content:space-between;flex-wrap:wrap}
  header b{font-size:17px;line-height:1.15;letter-spacing:-.035em;min-width:0}
  svg{width:30px;height:30px;flex:none;color:var(--ink)}
  small{font-size:11px;color:var(--ink);text-transform:uppercase;font-weight:700;letter-spacing:.1em}
  h1{font:500 clamp(30px,6.2vw,48px)/1.05 Georgia,serif;letter-spacing:-.04em;margin:clamp(18px,4vw,30px) 0;text-wrap:balance}
  article{background:white;padding:clamp(14px,4vw,28px);border-radius:20px;box-shadow:0 1px 2px #17201e12,0 8px 32px #17201e08}
  fieldset{border:0;min-width:0;padding:0;margin:0}
  legend{font-size:18px;line-height:1.3;font-weight:650;letter-spacing:-.025em;padding:0 0 6px;max-width:100%}
  label,summary{min-height:46px;border-radius:12px;padding:10px 14px;font-weight:550;cursor:pointer}
  label{margin-top:8px;border:1px solid #17201e30;transition:background-color 150ms ease-in-out,border-color 150ms ease-in-out}
  input{margin:0;height:18px;width:18px;flex:none;accent-color:var(--ink)}
  label:has(:checked){background:var(--wash);border-color:var(--ink);color:var(--ink)}
  label:has(:focus-visible),summary:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
  @media(hover:hover){label:hover{border-color:var(--ink)}summary:hover{filter:brightness(.9)}}
  section small{display:block;margin-top:20px}
  section p,details[id],fieldset:not(:has(:checked)) + section :is(small,details){display:none}
  ${showSelected}
  p{margin:4px 0 16px;animation:reveal 150ms ease-in-out}
  summary{background:var(--ink);color:white;justify-content:space-between;list-style:none}
  summary::-webkit-details-marker{display:none}
  summary::after{content:"";width:8px;height:8px;flex:none;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg);transition:transform 250ms cubic-bezier(.22,1,.36,1)}
  details[open]>summary::after{transform:rotate(225deg)}
  details div{margin-top:10px;font-size:13px;animation:reveal 150ms ease-in-out}
  .practice{background:var(--wash);border-radius:14px;padding:14px}
  .practice strong{display:block;font-size:16px;letter-spacing:-.025em;margin-bottom:4px}
  .practice ol{margin:8px 0 0;padding-left:20px}
  .practice li+li{margin-top:6px}
  .practice summary{margin-top:10px;background:white;color:var(--ink);border:1px solid var(--ink)}
  code{display:block;color:var(--ink);margin-top:4px;direction:ltr;unicode-bidi:isolate}
  footer{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;padding:16px 2px 0;font-size:12px;color:#46534e}
  @keyframes reveal{from{opacity:0;transform:translateY(4px)}}
  @media(prefers-reduced-motion:reduce){label,summary::after{transition:none}p,details div{animation:none}}
</style></head>
<body><main>
  <header>
    <b><svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor">
      <path d="M16 16A16 16 0 0 1 0 0a16 16 0 0 1 16 16ZM16 16A16 16 0 0 1 32 0a16 16 0 0 1-16 16ZM16 16A16 16 0 0 1 0 32a16 16 0 0 1 16-16Z"/>
      <circle cx="24" cy="24" r="7" fill="var(--accent)"/>
    </svg>${escapeText(campaign.business)}</b>
    <small>Interactive demo</small>
  </header>
  <h1>${escapeText(campaign.headline)}</h1>
  <article>
    <fieldset><legend>${escapeText(campaign.question)}</legend>${answers}</fieldset>
    <section>
      <small>Our recommendation</small>
      <div role="status">${results}</div>
      ${buttons}
    </section>
  </article>
  <footer><span>Answers stay in this preview.</span><strong>${builder ? "Built with " + escapeText(builder) + " · " : ""}Powered by Overskill</strong></footer>
</main></body></html>`;
}
