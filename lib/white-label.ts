// Safe shared presentation types. Never send operator-only fields to a creator.
export const palettes = {
  grass: ["#45e760", "#1e742d"],
  lagoon: ["#5de3ce", "#006d66"],
  iris: ["#bea9ff", "#6140b3"],
  peach: ["#ffb58a", "#a14315"],
  sky: ["#88cdff", "#155e99"],
} as const;
export type Brand = {
  name: string; assistant: string; welcome: string; support: string;
  color: keyof typeof palettes; mark: string; logo?: string; customColor?: string;
};
export type Settings = Brand & { instructions: string; appLimit: number; dailyLimit: number };
export type WorkspaceLimits = {
  paused: boolean; apps: number; appLimit: number; builds: number; dailyLimit: number; resetsAt: string;
  supervised?: {
    restored?: true;
    buildDeclined?: true;
    checkout: "closed" | "one" | "used"; build: "closed" | "one" | "used";
    continuation?: {stage: "edit" | "publish"; appId: string; expectedJobId: string; state: "one" | "used"};
  };
};
export type CampaignContent = {
  title: string; headline: string; question: string;
  choices: { label: string; result: string }[]; cta: string;
};
export type CampaignTemplate = CampaignContent & { id: string; version: number };
// A navigation hint, never an invitation or an authority to fetch a template.
export function quizFragment(template: Pick<CampaignTemplate, "id" | "version">) {
  return `#quiz=${template.id}.${template.version}`;
}
// The agency can share one message without knowing who has saved or built a copy.
export function quizReturnSteps(version: number) {
  return [
    "In Your apps, find the shared quiz.",
    "Already built it? Choose “Open existing quiz” if shown, or find your original app in Your apps." +
      (version > 1 ? " If your version is older, choose “Review template update” when available. Check your question and each button’s destination." : ""),
    "Saved it without building? Choose “Resume quiz”" +
      (version > 1 ? " or “Review updated quiz” for a newer version." : "."),
    "First time? Choose “Try this quiz” for free. If you expected to see your work, check your account and ask us before starting over.",
  ].join("\n");
}
export type ManagedCampaign = CampaignTemplate & { recipients: string[] | null };
export type TrackerTemplate = { id: string; version: number; title: string; steps: string[] };
export type ManagedTracker = TrackerTemplate & { recipients: string[] };
export type CampaignCopy = CampaignTemplate & {
  business: string; color: Brand["color"]; destination: string;
  // Indexed by the immutable choices on this creator's copy. Null means
  // use the shared button text and the creator's default destination.
  routes?: ({ cta: string; destination: string } | null)[];
};

// A new library version alone does not justify an edit. Compare the actual
// visitor content, including the resolved destination of each ordered answer.
export function sameQuizOutput(a: CampaignCopy, b: CampaignCopy): boolean {
  return a.business === b.business && a.headline === b.headline && a.question === b.question &&
    a.color === b.color && a.choices.length === b.choices.length && a.choices.every((choice, i) => {
      const left = a.routes?.[i] ?? a, right = b.routes?.[i] ?? b;
      return choice.label === b.choices[i].label && choice.result === b.choices[i].result &&
        left.cta === right.cta && left.destination === right.destination;
    });
}

// Reserved practice addresses store a choice in the demo’s existing route
// field. The demo renders only local HTML. No service owns these addresses.
const calendar = {id:"calendar", label:"Appointment calendar", cta:"Check appointment times", url:"https://sample.example/calendar"} as const;
const intake = {id:"intake", label:"Lead intake", cta:"Start sample intake", url:"https://sample.example/intake"} as const;
const offer = {id:"offer", label:"Offer page", cta:"See sample offer", url:"https://sample.example/offer"} as const;
const checklist = {id:"checklist", label:"Funnel checklist", cta:"Get the funnel checklist", url:"https://sample.example/checklist"} as const;
export const practiceDestinations = [calendar, intake, offer, checklist] as const;
export const sampleButtons = { main: calendar, answers: [intake, calendar, offer] } as const;

export function practiceDestination(value: string) {
  return practiceDestinations.find(option => option.url === value);
}

// Pair the built-in labels with their exact local samples. Never guess a
// service from the quiz title, a customer's own wording or a real URL.
export function practiceButton(cta: string) {
  return practiceDestinations.find(option => option.cta === cta);
}

export function sampleButtonConflict(cta: string, destination: string) {
  const expected = practiceButton(cta);
  const picked = practiceDestination(destination);
  return Boolean(expected && picked && expected !== picked);
}

export function isPracticeAddress(value: string) {
  return validDestination(value) && /(^|\.)sample\.example$/.test(new URL(value).hostname);
}

// These common documentation and test names cannot prove a client handoff.
// Other domains still need a visitor test. This check never fetches a URL.
export function isExampleAddress(value: string) {
  return validDestination(value) && /(^|\.)(example\.(com|net|org)|example|test|invalid)$/.test(new URL(value).hostname);
}

// A public booking or funnel link, never an endpoint for this server to fetch.
// Keep credentials, query strings, fragments and ambiguous URL encodings out.
export function validDestination(value: string): boolean {
  if (value.length > 300 || !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._~/-]*)?$/i.test(value)) return false;
  try {
    const host = new URL(value).hostname;
    const labels = host.split(".");
    return labels.length >= 2 && host.length <= 253 && /^[a-z]{2,63}$/.test(labels.at(-1)!) &&
      !/\.(?:local|localhost|internal|lan|home|onion)$/.test(host) &&
      labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
      !/\/\.{1,2}(?:\/|$)/.test(value);
  } catch { return false; }
}
export type Member = { id: string; name: string; apps: number; builds: number; paused: number; state: string; expiresAt?: string | null; recovery?: "lookup" | "recover" };
export type ClientInvitation = {
  ref: string; label: string; active: boolean; memberId?: string; previouslyInvited?: boolean;
  setupHeld?: true; quizShortcutHeld?: true;
  pilotRole?: "pack_review" | "quiz_only";
  // A template selection only. This is never a credential or an account ID.
  pendingRecipient?: string;
};
// Account references are the full, canonical IDs created at first sign-in.
export function isAccountReference(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
}
export const accountsPerPage = 25;
export type Dashboard = {
  matchPage?: number;
  restoredPilot?: true;
  status: "active" | "approval_required" | "contact_sales" | "unavailable"; plan: "ultra" | "enterprise" | "demo" | null;
  teamId?: number; upgradeUrl?: string; revision: number; settings: Settings; templates: ManagedCampaign[];
  trackers?: ManagedTracker[];
  invitations?: ClientInvitation[]; members: Member[]; total: number; history: { action: string; target: string | null; at: string }[];
};
// The invitation offers a shortcut to an existing share. The workspace
// still decides what this person may open after sign-in and setup.
export function invitationQuizzes(slot: ClientInvitation, report: Dashboard): ManagedCampaign[] {
  if (!slot.active || slot.setupHeld || slot.quizShortcutHeld || report.restoredPilot || report.status !== "active") return [];
  const recipient = slot.memberId ?? slot.pendingRecipient;
  if (!recipient) return [];
  if (slot.memberId) {
    const member = report.members.find(row => row.id === slot.memberId);
    if (!member || member.paused || !["ready", "unprovisioned"].includes(member.state)) return [];
    if (member.apps >= report.settings.appLimit || member.builds >= report.settings.dailyLimit) return [];
    if (slot.pilotRole && (member.apps || member.builds)) return [];
  }
  return report.templates.filter(quiz => quiz.recipients === null || quiz.recipients.includes(recipient));
}

export function publicBrand({name, assistant, welcome, support, color, mark, logo, customColor}: Settings): Brand {
  return {name, assistant, welcome, support, color, mark, ...(logo ? {logo} : {}), ...(customColor ? {customColor} : {})};
}

export const validBrandColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[a-fA-F0-9]{6}$/.test(value);

// Keep the operator's exact fill. Pick label and hover colors together and
// adjust the link tone for the surface in each theme. Reach the threshold by
// mixing only as far as needed toward black or white, preserving the hue.
export function brandStyle({customColor}: Pick<Brand,"customColor">): import("react").CSSProperties | undefined {
  if (!validBrandColor(customColor)) return;
  const rgb = [1,3,5].map(offset => parseInt(customColor.slice(offset,offset+2),16));
  const hex = (values: number[]) => "#" + values.map(c => c.toString(16).padStart(2,"0")).join("");
  const mix = (target: number, amount: number) => rgb.map(c => Math.round(c + (target - c)*amount));
  const luminance = (values: number[]) => {
    const [r,g,b] = values.map(c => c/255).map(c => c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4);
    return 0.2126*r + 0.7152*g + 0.0722*b;
  };
  function tone(dark: boolean) {
    for (let i=0; i<=20; i++) {
      const color = mix(dark ? 255 : 0,i/20);
      if (dark ? luminance(color) >= 0.49 : luminance(color) <= 0.095) return hex(color);
    }
  }
  const whiteLabel = luminance(rgb) < Math.sqrt(1.05 * 0.05) - 0.05;
  return {
    "--accent": customColor,
    "--on-accent": whiteLabel ? "#ffffff" : "#000000",
    "--accent-hover": hex(mix(whiteLabel ? 0 : 255,0.12)),
    "--brand-ink-light": tone(false), "--brand-ink-dark": tone(true),
  } as import("react").CSSProperties;
}
