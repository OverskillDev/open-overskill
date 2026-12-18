// This module is shared by the browser editor and the server. The file is
// a copy of the public quiz text, never a publish request or an identity.
import { isExampleAddress, validDestination, type CampaignContent, type CampaignCopy } from "./white-label";

export const QUIZ_FILE_LIMIT = 16_384;
const format = "open-overskill-quiz";
const version = 1;

export class QuizValidationError extends Error {
  constructor(message: string, readonly code: "invalid_campaign" | "invalid_input" = "invalid_campaign") {
    super(message);
  }
}

function fields(value: unknown, names: string[], kind: string) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== names.length || !names.every(name => Object.hasOwn(value, name))) {
    throw new QuizValidationError("Use exactly these fields for " + kind + " — " + names.join(", ") + ".");
  }
  return value as Record<string, unknown>;
}

// Guard against common copy/paste mistakes. Publishers still have to review
// every field for confidential information before sharing a template.
export function resemblesCredential(s: string) {
  return /\b(?:sk[-_]|pk_live_|os_|gh[pousr]_|github_pat_|xox[baprs]-|whsec_)[a-z0-9_-]{12,}|\bbearer\s+\S+|\beyJ[\w-]{9,}\.[\w-]+\.[\w-]+/i.test(s);
}
export function unsafeCampaignText(s: string) {
  return /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069<>@]|:\/\/|\bwww\./i.test(s) || resemblesCredential(s);
}

export function validCampaignLink(s: string): boolean {
  return validDestination(s) && !resemblesCredential(s);
}

export type AddressResult = "match" | "practice" | "invalid" | "different" | "swapped";

// Return only the outcome and (when unambiguous) a choice index. Never retain
// the submitted value. Several answers can intentionally share one button.
export function compareQuizAddress(copy: CampaignCopy, choice: number, address: string):
  { result: AddressResult; other?: number } {
  if (!Number.isInteger(choice) || !copy.choices[choice] || !validCampaignLink(address)) return { result: "invalid" };
  const href = new URL(address).href;
  const matches = (index: number) => {
    const saved = (copy.routes?.[index] ?? copy).destination;
    return validCampaignLink(saved) && new URL(saved).href === href;
  };
  if (matches(choice)) return { result: isExampleAddress(address) ? "practice" : "match" };
  const others = copy.choices.map((_, i) => i).filter(matches);
  if (others.length === 1) return { result: "swapped", other: others[0] };
  return { result: others.length ? "swapped" : "different" };
}

export function validButtonText(s: string): boolean {
  return validPublicText(s, 42);
}

export function validPublicText(s: string, max: number): boolean {
  try {
    text(s, "display text", max);
    return true;
  } catch (error) {
    if (error instanceof QuizValidationError) return false;
    throw error;
  }
}

function text(value: unknown, name: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new QuizValidationError("Enter " + name + " using 1 to " + max + " characters.", "invalid_input");
  }
  // Check before trimming, so escaped line breaks and controls at the edges
  // cannot disappear into otherwise acceptable text.
  const link = /\b(?:javascript|vbscript|mailto|tel|file)\s*:|\bdata:\s*(?:[\w+.-]+\/|;|,)|\/\/\S|(?:^|[^\w])(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i;
  const code = /[{}]|\bon(?:click|load|error|mouseover)\s*=|\b(?:eval|alert|fetch|require|import|function)\s*\(|\b(?:api[_ -]?key|password|secret|token)\s*[:=]\s*\S/i;
  if (unsafeCampaignText(value) || /[\p{Cs}\p{Bidi_Control}\u200b\u2060\ufeff]/u.test(value) || link.test(value) || code.test(value)) {
    throw new QuizValidationError("Use one line of plain text without links, email, code or credentials for " + name + ".");
  }
  return value.trim();
}

export function validateQuizContent(value: unknown): CampaignContent {
  const data = fields(value, ["title", "headline", "question", "choices", "cta"], "quiz content");
  const { title, headline, choices, cta } = validateQuizLayout(data);
  return { title, headline, question: text(data.question, "question", 130), choices, cta };
}

// A customer can substitute their own question using the personalization rules.
// The rest of each historical quiz still has to pass the template rules.
export function validateQuizLayout(data: Record<string, unknown>) {
  if (!Array.isArray(data.choices) || data.choices.length < 2 || data.choices.length > 5) {
    throw new QuizValidationError("Include two to five answers.");
  }
  const choices = Array.from(data.choices, choice => {
    const { label, result } = fields(choice, ["label", "result"], "each answer");
    return { label: text(label, "answer", 50), result: text(result, "result", 200) };
  });
  if (new Set(choices.map(c => c.label.toLowerCase())).size !== choices.length) {
    throw new QuizValidationError("Give each answer a distinct label.");
  }
  return {
    title: text(data.title, "template name", 56), headline: text(data.headline, "headline", 92),
    choices, cta: text(data.cta, "button text", 42),
  };
}

export function parseQuizFile(bytes: Uint8Array): CampaignContent {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > QUIZ_FILE_LIMIT) {
    throw new QuizValidationError("Choose a nonempty quiz JSON file up to 16 KB.");
  }
  let source: string, parsed: unknown;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(source);
  } catch {
    // Native decoder/parser errors may quote raw file contents.
    throw new QuizValidationError("Choose a valid UTF-8 quiz JSON file. Try downloading a fresh copy.");
  }
  const file = fields(parsed, ["format", "version", "content"], "a quiz file");
  if (file.format !== format || file.version !== version) {
    throw new QuizValidationError("Choose an Open Overskill quiz file in version 1 format.");
  }
  const content = validateQuizContent(file.content);
  // JSON.parse silently keeps only the last duplicate. Each validated file
  // has 3 header, 5 content, and 2 fields per answer, even with escaped keys.
  const keys = source.replace(/"(?:[^"\\]|\\.)*"/g, "").split(":").length - 1;
  if (keys !== 3 + 5 + 2 * content.choices.length) {
    throw new QuizValidationError("Remove duplicate fields from the quiz file.");
  }
  return content;
}

export function copyQuizWording(template: CampaignContent): CampaignContent {
  // Select fields individually. Never spread the source or let its toJSON
  // supply recipients, client details, destinations or source identifiers.
  const { title, headline, question, cta, choices } = template;
  return validateQuizContent({
    title, headline, question, cta,
    choices: Array.isArray(choices) && choices.length <= 5
      ? Array.from(choices, item => ({ label: item?.label, result: item?.result }))
      : choices,
  });
}

export function serializeQuizFile(template: CampaignContent): string {
  const content = copyQuizWording(template);
  return JSON.stringify({ format, version, content }, null, 2) + "\n";
}
