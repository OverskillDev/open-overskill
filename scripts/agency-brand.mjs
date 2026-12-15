import { z } from "zod";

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
  name: line(36).min(1).describe("Builder name"),
  mark: line(3).describe("Initials, or an empty string for the builder icon"),
  assistant: line(28).min(1).describe("Assistant name"),
  welcome: line(80).min(1).describe("Sign-in headline"),
  customColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use #RRGGBB.").toLowerCase().describe("Brand hex color"),
  support: line(160).regex(/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/, "Enter a support email.").describe("Public support email"),
  instructions: line(500).describe("Public design instructions sent with each build and edit"),
  appLimit: z.int().min(1).max(100).describe("Saved apps per creator"),
  dailyLimit: z.int().min(1).max(1000).describe("Builds and edits per creator per day"),
});

export const brandInput = brandSettings.partial();

export function planBrand(input) {
  const values = brandInput.parse(input);
  return {
    name: "Forma Studio",
    mark: values.name && values.name !== "Forma Studio" ? "" : "FS",
    assistant: "Fern",
    welcome: "What would you like to help visitors choose?",
    customColor: "#341c72",
    support: "team@example.invalid",
    instructions: "Design a short quiz with a clear result and next step for each answer. Use fictional examples and accessible controls.",
    appLimit: 5,
    dailyLimit: 10,
    ...values,
  };
}
