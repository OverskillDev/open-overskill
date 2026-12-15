// Server-only projection. Never forward provider URLs, diagnostics or arbitrary
// zone records to creators. Domain ownership and eligibility stay in core.
import type { DomainDetail, DomainSummary } from "./app-domains-types";
import { PilotError } from "./pilot-security";

const reserved = [
  "local", "localhost", "internal", "invalid", "example", "onion", "home", "lan", "arpa",
  "overskill.app", "overskill.com", "openoverskill.com", "workers.dev", "pages.dev",
  "vercel.app", "netlify.app", "github.io", "onrender.com", "fly.dev", "herokuapp.com",
  "firebaseapp.com", "web.app", "appspot.com", "azurewebsites.net", "cloudfront.net",
];
const within = (name: string, zone: string) => name === zone || name.endsWith("." + zone);
const legalName = (name: string) => name.length <= 253 && /\.[a-z]{2,63}$/.test(name) &&
  name.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));

function allowed(name: string, simulated: boolean) {
  if (!legalName(name) || name.startsWith("www.") || name.includes("localhost") ||
      name.endsWith(".test") !== simulated || reserved.some(zone => within(name, zone))) return false;
  // Prevent claiming the builder, a child of it, or an apex containing it.
  const origin = process.env.OPEN_OVERSKILL_ORIGIN;
  if (origin) {
    let builder: string;
    try { builder = new URL(origin).hostname.replace(/\.$/, ""); } catch { return false; }
    if (within(name, builder) || within(builder, name)) return false;
  }
  return true;
}

export function hostname(input: unknown, simulated: boolean): string {
  const value = typeof input === "string" ? input.trim() : "";
  const name = value.toLowerCase();
  if (!/^[A-Za-z0-9.-]+$/.test(value) || !allowed(name, simulated)) {
    throw new PilotError(400, "invalid_domain", simulated
      ? "Use a fictional address ending in .test, such as quiz.studio.test. Leave out www, the protocol and any path."
      : "Enter a domain you own for this app. Leave out www, the protocol and any path. Use a different address from the builder.");
  }
  return name;
}

function unavailable(): never {
  throw new PilotError(502, "domain_unavailable", "We could not confirm the domain settings. Refresh before making DNS changes.");
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) unavailable();
  return value as Record<string, unknown>;
}

export function summary(row: unknown): DomainSummary {
  const { id, domain, primary, active, operational, verification_status: dns, ssl_status: ssl } = object(row);
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 ||
      typeof domain !== "string" || !allowed(domain, false) ||
      typeof primary !== "boolean" || typeof active !== "boolean" || typeof operational !== "boolean" ||
      (dns !== "pending" && dns !== "verified" && dns !== "failed" && dns !== "dns_conflict") ||
      (ssl !== "pending" && ssl !== "initializing" && ssl !== "active" && ssl !== "failed") ||
      operational !== (active && dns === "verified" && ssl === "active")) unavailable();
  return { id, domain, primary, dns, ssl, operational };
}

function target(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9.-]+$/.test(value)) unavailable();
  const name = value.toLowerCase().replace(/\.$/, "");
  if (!legalName(name)) unavailable();
  return name;
}

type RecordValue = DomainDetail["records"][number];
export function detail(row: unknown, expected: { id: number; domain: string }, cnameTarget: string): DomainDetail {
  const result = summary(row);
  const { is_apex: apex, dns_records_complete: recordsComplete, dns_records: records } = object(row);
  if (result.id !== expected.id || result.domain !== expected.domain ||
      typeof apex !== "boolean" || typeof recordsComplete !== "boolean" ||
      !Array.isArray(records) || !records.length || records.length > 32) unavailable();

  const route = target(cnameTarget);
  const names = new Map<string, RecordValue>();
  let alternativeChallenge = false;
  for (const item of records) {
    const { type, name, value, ttl, fallback, alternative, proxied } = object(item);
    // Core offers fallback A records for providers without apex flattening.
    // This flow presents the CNAME route only.
    if (apex && type === "A" && name === "@" && fallback === true) continue;
    if (typeof ttl !== "number" || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > 86400 ||
        typeof name !== "string" || typeof value !== "string" ||
        (fallback !== undefined && fallback !== false) || (proxied !== undefined && proxied !== false) ||
        (alternative !== undefined && typeof alternative !== "boolean")) unavailable();
    if (type !== "CNAME" && type !== "TXT") unavailable();
    const key = type + ":" + name;
    if (names.has(key)) unavailable();
    if (type === "TXT") {
      if (!apex || (name !== "_cf-custom-hostname" && name !== "_acme-challenge") ||
          !/^[A-Za-z0-9_-]{1,255}$/.test(value) || (alternative && name !== "_acme-challenge")) unavailable();
      if (alternative) alternativeChallenge = true;
      names.set(key, { type, name, value, ttl });
    } else {
      const destination = target(value);
      if (alternative) unavailable();
      if (apex && name === "_acme-challenge") {
        if (!destination.endsWith(".dcv.cloudflare.com")) unavailable();
      } else if (destination !== route || (apex
        ? name !== "@" && name !== "www"
        : name !== result.domain.split(".")[0] && name !== result.domain)) unavailable();
      // The subdomain API returns only the first label, which is ambiguous
      // under a nested zone. Preserve the exact requested hostname instead.
      names.set(key, { type, name: apex ? name : result.domain, value: destination, ttl });
    }
  }
  if (!apex) {
    if (!recordsComplete || names.size !== 1 || result.domain.split(".").length < 3) unavailable();
    return { ...result, apex, recordsComplete, records: [...names.values()] };
  }

  const root = names.get("CNAME:@");
  const www = names.get("CNAME:www");
  const ownership = names.get("TXT:_cf-custom-hostname");
  const delegation = names.get("CNAME:_acme-challenge");
  const challenge = names.get("TXT:_acme-challenge");
  if (!root || !www || (result.operational && !recordsComplete)) unavailable();
  if (recordsComplete && !result.operational && !(ownership && (delegation || challenge))) unavailable();
  if (!recordsComplete && ownership && challenge) unavailable();
  if (!delegation && alternativeChallenge) unavailable();
  // Apex TXT records arrive in stages. Return only the current evidence,
  // choosing one certificate validation method at the ACME name.
  const selected = [root, www, ownership, delegation ?? challenge];
  return { ...result, apex, recordsComplete, records: selected.filter((rec): rec is RecordValue => !!rec) };
}
