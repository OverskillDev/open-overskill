// Server-only customer authentication. OIDC tokens and creator keys never reach the browser.
import * as oidc from "openid-client";
import { randomBytes } from "node:crypto";
import { getCustomerStore, hashCustomerToken, type CustomerRecord, type OidcAttempt } from "./customer-store";
import { purchaseReturnId } from "./credit-account";
import { creatorCredentialExpiry, isLoopback, PilotError, readJsonObject } from "./pilot-security";
import { customerMode, customerOrigin, customerOidcSettings, hostedConfiguration, hostedSubjects } from "./customer-configuration";
export { customerMode, customerOrigin } from "./customer-configuration";

export const CUSTOMER_SESSION_COOKIE = "open_overskill_customer";
export const CUSTOMER_OIDC_COOKIE = "open_overskill_login";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const OIDC_TTL_MS = 10 * 60 * 1000;
function validateRequestHost(req: Request): URL {
  const origin = customerOrigin(); const incoming = new URL(req.url);
  const host = req.headers.get("host");
  if (host ? host.toLowerCase() !== origin.host.toLowerCase() : incoming.origin !== origin.origin) throw new PilotError(403, "customer_host_mismatch", "Use the configured application origin.");
  // A local Next server may reconstruct its own URL behind a trusted Host header.
  // Forwarded headers never establish the expected public origin.
  if (incoming.origin !== origin.origin && !(host && isLoopback(incoming.hostname))) throw new PilotError(403, "customer_host_mismatch", "Use the configured application origin.");
  return origin;
}
export function requireCustomerOrigin(req: Request, mutation = false) {
  const expected = validateRequestHost(req).origin;
  const source = req.headers.get("origin");
  if ((mutation && source !== expected) || (source && source !== expected) || ["cross-site", "same-site"].includes(req.headers.get("sec-fetch-site") || "")) throw new PilotError(403, "cross_origin_request", "Use this action from the same application origin.");
}
export const enforceCustomerMutation = (req: Request) => requireCustomerOrigin(req, true);
function cookieName(name: string) {
  return process.env.OPEN_OVERSKILL_DRAFT_ZONE !== undefined && hostedConfiguration().draftZone ? `__Host-${name}` : name;
}
function cookieFields(req: Request, name: string) {
  return req.headers.get("cookie")?.split(";").map(value => value.trim())
    .filter(value => value.split("=", 1)[0].trim() === name) || [];
}
function cookieToken(field: string, name: string): string | undefined {
  if (!field.startsWith(`${name}=`)) return;
  const value = field.slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}
function cookie(req: Request, name: string): string | undefined {
  const expected = cookieName(name);
  // Reject both ambiguous duplicates and an unprefixed alias on a builder
  // with sibling draft hosts. Never choose between conflicting credentials.
  const fields = cookieFields(req, expected);
  if (fields.length !== 1 || (expected !== name && cookieFields(req, name).length)) return;
  return cookieToken(fields[0], expected);
}
function writeCookie(req: Request, response: Response, name: string, value: string, ttlSeconds: number) {
  const expected = cookieName(name);
  const secure = customerOrigin().protocol === "https:";
  const append = (key: string, token: string, ttl: number) =>
    response.headers.append("Set-Cookie", `${key}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttl}${secure ? "; Secure" : ""}`);
  append(expected, value, ttlSeconds);
  // Retire a legacy host-only cookie without trusting its value or setting Domain.
  if (expected !== name && cookieFields(req, name).length) append(name, "", 0);
}
// OIDC proves identity. The pilot invitation is a separate, exact issuer and
// subject check, repeated for existing sessions when an invitation is removed.
function hostedAdmission(startingGrants?: string[]) {
  if (process.env.OPEN_OVERSKILL_HOSTED !== "1") return;
  const { issuerValue } = customerOidcSettings();
  const admin = process.env.OPEN_OVERSKILL_ADMIN_SUBJECT;
  const creators = hostedSubjects();
  const store = getCustomerStore();
  return (issuer: string, subject: string) =>
    issuer === issuerValue && (subject === admin ||
      (creators.includes(subject) && store.hasInvitation(subject,startingGrants)));
}
export function findCustomer(req: Request): CustomerRecord | undefined {
  requireCustomerOrigin(req);
  const admitted = hostedAdmission();
  const token = cookie(req, CUSTOMER_SESSION_COOKIE);
  if (!token) return;
  const store = getCustomerStore(); const session = store.getSession(token);
  const user = session ? store.getCustomer(session.userId) : undefined;
  if (user && admitted && (!user.emailVerified || !admitted(user.issuer, user.subject))) {
    store.deleteSession(token);
    return;
  }
  return user?.mode === customerMode() ? user : undefined;
}
export function requireCustomer(req: Request, options: { mutation?: boolean } = {}): CustomerRecord {
  requireCustomerOrigin(req, options.mutation || false);
  const user = findCustomer(req);
  if (!user) throw new PilotError(401, "customer_session_required", "Sign in to your workspace first.");
  // This header is a stale-tab consistency check, never an identity selector.
  // The authenticated cookie remains authoritative for every ownership lookup.
  const expected = req.headers.get("x-open-overskill-customer");
  if ((options.mutation || expected !== null) && expected !== user.id) {
    throw new PilotError(409, "customer_session_changed", "Your signed-in account changed. Reload the workspace before continuing.");
  }
  return user;
}
// Only the builder receives the raw session cookie. A draft refers back to
// its exact session, so a fresh sign-in cannot revive a revoked draft grant.
export function draftSessionHash(req: Request): string {
  const user = requireCustomer(req);
  const token = cookie(req, CUSTOMER_SESSION_COOKIE);
  const hash = token && hashCustomerToken(token);
  if (!hash || draftSessionUser(hash)?.id !== user.id)
    throw new PilotError(403, "draft_access_denied", "Sign in to an invited creator workspace.");
  return hash;
}
export function draftSessionUser(hash: string): CustomerRecord | undefined {
  if (!process.env.OPEN_OVERSKILL_DRAFT_ZONE || process.env.OPEN_OVERSKILL_HOSTED !== "1" || customerMode() !== "live") return;
  const config = hostedConfiguration();
  if (!config.draftZone || !config.managedAdmin) return;
  const store = getCustomerStore();
  const session = store.getSessionByHash(hash);
  const user = session && store.getCustomer(session.userId);
  if (user?.mode === "live" && user.emailVerified && user.email && user.issuer === config.issuerValue &&
      user.subject !== config.managedAdmin && store.hasInvitation(user.subject)) return user;
}
export function publicCustomer(user: CustomerRecord) {
  return { id: user.id, name: user.name, email: user.email || null, simulated: user.mode === "demo" };
}
export function customerResponse(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } });
}
export function customerError(error: unknown) {
  if (error instanceof PilotError) return customerResponse({ error: error.message, code: error.code }, error.status);
  return customerResponse({ error: "The customer request could not be completed. Check the server configuration and the operation state before retrying.", code: "customer_request_failed" }, 500);
}
// A receipt may arrive after the owner revoked access, even if the exact same
// person was subsequently reinvited. Finish recording any accepted operation,
// then check the original session again before returning any data or error.
export async function workspaceRequest(req: Request, kind: "read" | "write",
  handler: (user: CustomerRecord) => Promise<Response>) {
  try {
    const options = {mutation: kind === "write"};
    const user = requireCustomer(req, options);
    try {
      return await handler(user);
    } finally {
      if (requireCustomer(req, options).id !== user.id) {
        throw new PilotError(401, "session_ended", "Sign in again to continue.");
      }
    }
  } catch (error) { return customerError(error); }
}
function revokeBrowserSessions(req: Request) {
  // Ambiguity blocks authentication, but must not leave a draft's original
  // session alive. Only exact canonical cookies can identify sessions to revoke.
  const name = cookieName(CUSTOMER_SESSION_COOKIE);
  for (const field of new Set(cookieFields(req, name))) {
    const token = cookieToken(field, name);
    if (token) getCustomerStore().deleteSession(token);
  }
}
export function hasRenewalGrant(req:Request, user:CustomerRecord, keyId:number, consume=false) {
  const token = cookie(req,CUSTOMER_SESSION_COOKIE);
  return !!token && getCustomerStore().renewalAllowed(token,user.id,keyId,consume);
}
function authenticate(req: Request, user: CustomerRecord, response: Response, grant?: { keyId:number; until:number }): Response {
  revokeBrowserSessions(req);
  const sessionToken = getCustomerStore().createSession(user.id, Date.now() + SESSION_TTL_MS);
  if (grant) getCustomerStore().allowRenewal(sessionToken,grant.keyId,grant.until);
  writeCookie(req, response, CUSTOMER_SESSION_COOKIE, sessionToken, SESSION_TTL_MS / 1000);
  return response;
}
export function customerAuthInfo(req: Request) {
  const user = findCustomer(req); const demoAvailable = customerMode() === "demo" && isLoopback(customerOrigin().hostname);
  return { authenticated: Boolean(user), ...(user ? { user: publicCustomer(user) } : {}), mode: customerMode(), demoAvailable, loginAvailable: !demoAvailable && Boolean(process.env.OPEN_OVERSKILL_OIDC_ISSUER && process.env.OPEN_OVERSKILL_OIDC_CLIENT_ID && process.env.OPEN_OVERSKILL_ENCRYPTION_KEY) };
}
export async function createDemoCustomer(req: Request): Promise<Response> {
  enforceCustomerMutation(req);
  if (process.env.OPEN_OVERSKILL_HOSTED === "1" || customerMode() !== "demo" || !isLoopback(customerOrigin().hostname)) throw new PilotError(404, "demo_unavailable", "Simulated customer accounts are unavailable.");
  const body = await readJsonObject(req, 1000);
  if (body.persona !== "alice" && body.persona !== "bob" && body.persona !== "cara") throw new PilotError(400, "invalid_demo_persona", "Choose a listed demo account.");
  const name = { alice: "Alice Demo", bob: "Bob Demo", cara: "Cara Demo" }[body.persona];
  const user = getCustomerStore().upsertIdentity({ issuer: "urn:open-overskill:local-demo", subject: body.persona, email: `${body.persona}@example.invalid`, emailVerified: false, name });
  return authenticate(req, user, customerResponse({ authenticated: true, user: publicCustomer(user), simulated: true }));
}
export function logoutCustomer(req: Request): Response {
  enforceCustomerMutation(req); revokeBrowserSessions(req);
  const response = customerResponse({ authenticated: false });
  writeCookie(req, response, CUSTOMER_SESSION_COOKIE, "", 0);
  writeCookie(req, response, CUSTOMER_OIDC_COOKIE, "", 0);
  return response;
}
async function oidcConfiguration() {
  const settings = customerOidcSettings();
  if (process.env.OPEN_OVERSKILL_HOSTED === "1") hostedSubjects();
  const config = await oidc.discovery(settings.issuer, settings.clientId, settings.secret, undefined, { timeout: 10, execute: [oidc.enableNonRepudiationChecks] });
  return { settings, config };
}

// Only a top-level browser flow gets recovery instructions. Keep the original
// status and JSON for API clients. No provider error or identifier is echoed.
function loginFailure(req: Request, origin: URL, error: unknown, reason: "expired" | "verify" | "invitation" | "retry",
  context?: Pick<OidcAttempt, "admin" | "purchaseReturn">, consumed = false): Response {
  if (req.headers.get("sec-fetch-mode") !== "navigate") throw error;
  const retry = new URL("/workspace", origin);
  retry.searchParams.set("access", reason);
  if (context?.admin) retry.searchParams.set("return", "admin");
  else if (context?.purchaseReturn !== undefined) retry.searchParams.set("purchase_id", "");
  const response = new Response(null, { status: 303, headers: {
    Location: retry.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
  } });
  // A stale callback could belong to a different tab. Never discard the
  // current browser's newer sign-in when there was no matching attempt.
  if (consumed) writeCookie(req, response, CUSTOMER_OIDC_COOKIE, "", 0);
  return response;
}

export async function beginCustomerLogin(req: Request): Promise<Response> {
  requireCustomerOrigin(req);
  const params = new URL(req.url).searchParams;
  const destination = params.get("return");
  // Bind to this one-time browser login. Never forward a payment reference
  // to the issuer or accept an arbitrary redirect URL from the caller.
  const purchaseReturn = destination === "admin" ? undefined : purchaseReturnId(params);
  let renewal;
  if (destination === "renew") {
    const user = requireCustomer(req);
    const creator = getCustomerStore().getCreator(user.id);
    if (user.mode !== "live" || creator.state !== "ready" || !creator.binding || !creatorCredentialExpiry(creator.provisioned).expired)
      throw new PilotError(409,"renewal_unavailable","Only an expired workspace can be renewed.");
    renewal = {userId:user.id,sessionHash:hashCustomerToken(cookie(req,CUSTOMER_SESSION_COOKIE)!),keyId:creator.binding.keyId};
  }
  const invitations = process.env.OPEN_OVERSKILL_HOSTED === "1" ? getCustomerStore().activeInvitationGrants() : undefined;
  const origin = customerOrigin();
  let provider;
  try { provider = await oidcConfiguration(); }
  catch (error) { return loginFailure(req, origin, error, "retry", {admin: destination === "admin", purchaseReturn}); }
  const { settings, config } = provider;
  const state = oidc.randomState(); const verifier = oidc.randomPKCECodeVerifier(); const nonce = oidc.randomNonce();
  const browserToken = randomBytes(32).toString("base64url");
  const url = oidc.buildAuthorizationUrl(config, { redirect_uri: `${origin.origin}/api/customer/callback`, scope: "openid profile email", response_type: "code", code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256", state, nonce });
  if (renewal) { url.searchParams.set("prompt","login"); url.searchParams.set("max_age","0"); }
  getCustomerStore().saveOidcAttempt({ invitations, admin: destination === "admin", purchaseReturn, renewal, state, verifier, nonce, issuer: settings.issuerValue, browserHash: hashCustomerToken(browserToken), expiresAt: Date.now() + OIDC_TTL_MS });
  const response = new Response(null, { status: 302, headers: { Location: url.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  writeCookie(req, response, CUSTOMER_OIDC_COOKIE, browserToken, OIDC_TTL_MS / 1000);
  return response;
}
export async function finishCustomerLogin(req: Request): Promise<Response> {
  // Cross-site top-level GET is expected from the identity provider; host, state,
  // browser binding, PKCE and nonce protect this callback instead of Origin.
  const origin = validateRequestHost(req); const incoming = new URL(req.url);
  if (incoming.pathname !== "/api/customer/callback") throw new PilotError(400, "invalid_oidc_callback", "Invalid sign-in callback.");
  const browserToken = cookie(req, CUSTOMER_OIDC_COOKIE); const state = incoming.searchParams.get("state");
  if (!browserToken || !state || incoming.searchParams.getAll("state").length !== 1) {
    return loginFailure(req, origin, new PilotError(400, "login_state_invalid", "Sign-in expired or belongs to another browser. Start again."), "expired");
  }
  const settings = customerOidcSettings();
  const attempt = getCustomerStore().consumeOidcAttempt(state, browserToken);
  if (!attempt || attempt.issuer !== settings.issuerValue) {
    return loginFailure(req, origin, new PilotError(400, "login_state_invalid", "Sign-in expired or was already used. Start again."), "expired");
  }
  let claims;
  try {
    const { config } = await oidcConfiguration();
    const callback = new URL(`/api/customer/callback${incoming.search}`, origin);
    const tokens = await oidc.authorizationCodeGrant(config, callback, { expectedState: attempt.state, expectedNonce: attempt.nonce, pkceCodeVerifier: attempt.verifier, idTokenExpected: true });
    claims = tokens.claims();
  } catch (error) { return loginFailure(req, origin, error, "retry", attempt, true); }
  if (!claims || claims.iss !== settings.issuerValue || typeof claims.sub !== "string" || !claims.sub || typeof claims.email !== "string" || claims.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email) || claims.email_verified !== true) {
    return loginFailure(req, origin, new PilotError(403, "verified_identity_required", "A verified email from your identity provider is required before creating a workspace."), "verify", attempt, true);
  }
  const admitted = hostedAdmission(attempt.invitations ?? []);
  if (admitted && !admitted(claims.iss, claims.sub)) {
    return loginFailure(req, origin, new PilotError(403, "hosted_access_denied", "This account is not invited to this builder. Contact the administrator for access."), "invitation", attempt, true);
  }
  const destination = new URL(attempt.admin ? "/admin" : "/workspace", origin);
  if (!attempt.admin && attempt.purchaseReturn !== undefined) destination.searchParams.set("purchase_id",attempt.purchaseReturn);
  let grant;
  if (attempt.renewal) {
    const old = cookie(req,CUSTOMER_SESSION_COOKIE);
    const db = getCustomerStore();
    const expected = db.getCustomer(attempt.renewal.userId);
    const at = typeof claims.auth_time === "number" ? claims.auth_time * 1000 : NaN;
    if (!old || !expected || hashCustomerToken(old) !== attempt.renewal.sessionHash || db.getSession(old)?.userId !== expected.id ||
        claims.sub !== expected.subject || claims.iss !== expected.issuer || expected.email !== claims.email ||
        !Number.isSafeInteger(at) || at < attempt.expiresAt - OIDC_TTL_MS - 1000 || at > Date.now() + 30000 || at + 300000 <= Date.now()) {
      destination.searchParams.set("renewal","verify");
      const retry = new Response(null,{status:303,headers:{Location:destination.href,"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
      writeCookie(req, retry, CUSTOMER_OIDC_COOKIE, "", 0);
      return retry;
    }
    grant = {keyId:attempt.renewal.keyId,until:Math.min(at,Date.now())+300000};
  }
  const user = getCustomerStore().upsertIdentity({
    issuer: claims.iss, subject: claims.sub, email: claims.email, emailVerified: true,
    name: typeof claims.name === "string" && claims.name.trim() ? claims.name.trim().slice(0, 120) : "Builder",
  },attempt.invitations);
  const response = new Response(null, { status: 303, headers: { Location: destination.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  writeCookie(req, response, CUSTOMER_OIDC_COOKIE, "", 0);
  return authenticate(req, user, response, grant);
}
