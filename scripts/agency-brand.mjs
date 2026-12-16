import { z } from "zod";
import { loadBrandCodec } from "./agent-quiz.mjs";

const appearance = {
  name: "Forma Studio",
  mark: "FS",
  assistant: "Fern",
  welcome: "What would you like to help visitors choose?",
  customColor: "#341c72",
};
const exportHint = key =>
  `Check ${key} for brand export. Use one line of public text without @, links, markup or credentials.`;

// The CLI and MCP both parse this schema. Check each raw field before Zod
// trims it, so an agent can correct the one that would block Download brand.
function portableLine(key, max) {
  return z.string().max(max).refine(value => {
    let profile;
    try {
      profile = loadBrandCodec();
    } catch {
      throw new Error("Check the starter files and install development dependencies.");
    }
    return profile.validProfileText(key, value);
  }, exportHint(key)).trim();
}

// Never copy an arbitrary validation message or caller-supplied key to stdout.
export function brandInputHint(error) {
  if (!(error instanceof z.ZodError)) return;
  const issue = error.issues.find(({path}) => Object.hasOwn(appearance, path[0]));
  if (issue) return issue.path[0] === "customColor" ? "Use #RRGGBB for customColor." : exportHint(issue.path[0]);
}

// Catch common accidental pastes before displaying or saving public copy.
// This cannot determine whether an arbitrary string is safe to publish.
const credential = /(?:api[ _-]?key|secret|password|token)\s*[:=]|\bBearer\s+\S+|\b(?:sk-|os_|github_pat_|gh[pousr]_|sk_live_|xox[baprs]-)[a-z0-9_-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;

// Match the Admin form and lib/operator.ts. Logos stay in the browser.
function line(max) {
  return z.string().max(max)
    .regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]*$/, "Use a single line without control characters.")
    .refine(value => !credential.test(value), "Keep credentials out of public settings.")
    .trim();
}

export const brandSettings = z.strictObject({
  name: portableLine("name", 36).min(1).describe("Builder name"),
  mark: portableLine("mark", 3).describe("Initials, or an empty string for the builder icon"),
  assistant: portableLine("assistant", 28).min(1).describe("Assistant name"),
  welcome: portableLine("welcome", 80).min(1).describe("Sign-in headline"),
  customColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use #RRGGBB.").toLowerCase().describe("Brand hex color"),
  support: line(160).regex(/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/, "Enter a support email.").describe("Public support email"),
  instructions: line(500).describe("Public design instructions sent with each build and edit"),
  appLimit: z.int().min(1).max(100).describe("Saved apps per creator"),
  dailyLimit: z.int().min(1).max(1000).describe("Builds and edits per creator per day"),
});

export const brandInput = brandSettings.partial();

// The portable file matches Download brand after a fresh local save. Only
// appearance fields may cross installations, even when a plan has other data.
export const demoPalette = "iris";
const profileFields = brandSettings.pick({
  name: true, mark: true, assistant: true, welcome: true, customColor: true,
});
export const profileInput = profileFields.partial({
  mark: true, assistant: true, welcome: true, customColor: true,
});
export const profileOutput = z.strictObject({
  format: z.literal("open-overskill-brand"), version: z.literal(1),
  ...profileFields.shape, color: z.literal(demoPalette),
});

export function prepareBrand(input) {
  const settings = planBrand(profileInput.parse(input));
  return loadBrandCodec().encodeProfile({ ...settings, color: demoPalette });
}

export function planBrand(input) {
  const values = brandInput.parse(input);
  return {
    ...appearance,
    mark: values.name && values.name !== appearance.name ? "" : appearance.mark,
    support: "team@example.invalid",
    instructions: "Design a short quiz with a clear result and next step for each answer. Use fictional examples and accessible controls.",
    appLimit: 5,
    dailyLimit: 10,
    ...values,
  };
}
