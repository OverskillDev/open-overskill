import { palettes, validBrandColor, type Settings } from "./white-label";
import { unsafeCampaignText } from "./quiz-template";

// A portable copy of the builder's appearance. Keep contact details, artwork,
// design instructions, access and spending limits with their installation.
export type AgencyProfile = Pick<Settings, "name" | "mark" | "assistant" | "welcome" | "color" | "customColor">;
export const maxProfileBytes = 4096;
const format = "open-overskill-brand";
const version = 1;
const required = ["format", "version", "name", "mark", "assistant", "welcome", "color"];

function invalid(): never {
  throw new Error("Invalid Open Overskill brand profile.");
}

function line(value: unknown, max: number, allowEmpty = false): string {
  // Check before trimming. These filters catch common accidental pastes.
  // The owner still needs to review every field before sharing the file.
  if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.trim()) ||
      unsafeCampaignText(value) || /[\p{Cs}\p{Bidi_Control}\u200b\u2060\ufeff\ufffd]/u.test(value) ||
      /(?:api[_ -]?key|secret|password|token)\s*[:=]|\bbasic\s+[\w+./-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(value) ||
      /\b(?:xai-|gsk_|hf_|r8_|pplx-|tgp_v1_|npm_|rk_live_|rk_test_|AIza)[\w-]{16,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/.test(value)) {
    invalid();
  }
  return value.trim();
}

export function validProfileName(value: string) {
  try {
    line(value, 36);
    return true;
  } catch {
    return false;
  }
}

function appearance(value: Record<string, unknown>): AgencyProfile {
  const color = line(value.color, 10);
  const hex = value.customColor;
  if (!Object.hasOwn(palettes, color) || (hex !== undefined && !validBrandColor(hex))) invalid();
  return {
    name: line(value.name, 36), mark: line(value.mark, 3, true),
    assistant: line(value.assistant, 28), welcome: line(value.welcome, 80),
    color: color as AgencyProfile["color"],
    ...(hex !== undefined ? { customColor: hex.toLowerCase() } : {}),
  };
}

export function encodeProfile(settings: Settings): string {
  // Never serialize the settings object itself, even if it has a toJSON hook.
  return JSON.stringify({ format, version, ...appearance(settings) }, null, 2) + "\n";
}

export function decodeProfile(text: string): AgencyProfile {
  if (typeof text !== "string" || text.length > maxProfileBytes ||
      new TextEncoder().encode(text).byteLength > maxProfileBytes) invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A native parser error can quote the file contents.
    invalid();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) invalid();
  const record = parsed as Record<string, unknown>;
  const count = required.length + Number(Object.hasOwn(record, "customColor"));
  if (record.format !== format || record.version !== version ||
      !required.every(key => Object.hasOwn(record, key)) || Object.keys(record).length !== count) invalid();
  // JSON.parse keeps only the last value of a duplicate key. In this flat
  // format each colon outside a quoted string must correspond to one field.
  if (text.replace(/"(?:[^"\\]|\\.)*"/g, "").split(":").length - 1 !== count) invalid();
  return appearance(record);
}
