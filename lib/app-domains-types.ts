export type DomainSummary = {
  id: number; domain: string; primary: boolean;
  dns: "pending" | "verified" | "failed" | "dns_conflict";
  ssl: "pending" | "initializing" | "active" | "failed";
  operational: boolean;
};
export type DomainDetail = DomainSummary & {
  apex: boolean; recordsComplete: boolean;
  records: { type: "CNAME" | "TXT"; name: string; value: string; ttl: number }[];
};
export type DomainView = {
  simulated: boolean; enabled: boolean; canAdd: boolean;
  domains: DomainSummary[]; selected: DomainDetail | null; notice?: string;
};
// A separate read result. Never merge a previous release into a draft or a
// writable domain form. An unavailable domain list is distinct from no domains.
export type PreviousPublication = {
  simulated: boolean; url: string; domains: DomainSummary[] | null; domainsUnavailable?: true;
};
export type DomainChange =
  | { action: "add"; domain: string }
  | { action: "primary" | "check" | "remove"; domainId: number; domain: string };
