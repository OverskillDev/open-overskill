#!/usr/bin/env node
// One operator, one private disk, one Node process behind a trusted TLS edge.
// Do not load development dotenv files, print settings, or initialize on boot.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import { installDraftListener } from "./draft-listener.mjs";

const env = process.env;
const command = process.argv[2];
const root = dirname(dirname(fileURLToPath(import.meta.url)));
let reason = "usage_hosted_verify_init_check_start_or_backup_restore_upgrade_attribution_trace_purchase_trace_operation_directory";
let nextAction;

function check(ok, code) {
  if (!ok) {
    reason = code;
    throw new Error();
  }
}

// Explicit operator actions only. Doctor, ordinary init, restart and recovery
// remain independent of any remote service. Never print a response or a key.
async function operatorRead(path, failure) {
  reason = failure;
  const response = await fetch(new URL(path, "https://www.overskill.com"), {
    method:"GET", redirect:"error", cache:"no-store", credentials:"omit",
    headers: { "X-API-Key":env.OVERSKILL_PARTNER_API_KEY, Accept:"application/json" },
    signal: AbortSignal.timeout(5_000),
  });
  return readJson(response, failure, 16_384, "operator_access_denied");
}

async function readJson(response, failure, limit, denied = failure) {
  if (response.status !== 200 || response.redirected ||
      response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    await response.body?.cancel().catch(()=>{});
    check(false, [401,403].includes(response.status) ? denied : failure);
  }
  const chunks = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    check(size <= limit, failure);
    chunks.push(bytes);
  }
  const raw = new TextDecoder("utf-8", { fatal:true }).decode(Buffer.concat(chunks));
  const body = JSON.parse(raw);
  check(body && typeof body === "object" && !Array.isArray(body), failure);
  return body;
}

// The volume pins the exact issuer. Use the login library's discovery rules,
// but send only a public metadata GET, never Core headers or client settings.
async function verifyAgencySignIn(issuerValue) {
  const failure = "agency_signin_unavailable";
  reason = failure;
  const oidc = await import("openid-client");
  const issuer = new URL(issuerValue);
  check(!issuer.href.includes("/.well-known/"), "agency_signin_mismatch");
  await oidc.discovery(issuer, "metadata-only", undefined, undefined, {
    timeout: 5,
    [oidc.customFetch]: async (url, { signal }) => {
      const response = await fetch(url, {
        method:"GET", redirect:"error", cache:"no-store", credentials:"omit",
        headers:{ Accept:"application/json" }, signal,
      });
      const metadata = await readJson(response, failure, 65_536);
      check(typeof metadata.issuer === "string" && metadata.issuer, "agency_signin_incomplete");
      // The callback compares the claim as a string, including any trailing slash.
      check(metadata.issuer === issuerValue, "agency_signin_mismatch");
      for (const field of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) {
        const value = metadata[field];
        const endpoint = typeof value === "string" && /^https:\/\/[^/]/i.test(value) && URL.parse(value);
        check(endpoint && !endpoint.username && !endpoint.password && !/[#\s\\]/.test(value),
          "agency_signin_incomplete");
      }
      return Response.json(metadata);
    },
  });
}

async function verifyOperator(customer, config, agencySetup) {
  const access = await operatorRead("/api/v1/partner/white_label", "operator_access_unknown");
  check(access.version === 1 && Number.isSafeInteger(access.team_id), "operator_access_unknown");
  check(String(access.team_id) === config.team, "operator_workspace_mismatch");
  const state = customer.operatorAccessState(access, config.team);
  check(state, "operator_access_unknown");
  if (agencySetup && state.status !== "active") nextAction = state.nextAction;
  check(state.status !== "contact_sales", "operator_plan_inactive");
  check(state.status === "active", "operator_activation_pending");

  const {creator_identity: identity} = await operatorRead("/api/v1/partner/creators/capabilities", "creator_identity_unavailable");
  check(identity?.version === 1 && identity.key_recovery === "compare_and_swap", "creator_identity_unavailable");
  check(identity.onboarding_profile === "api_creator_paid_v1", "creator_onboarding_unavailable");
  check(identity.key_renewal === "expired_only", "creator_renewal_unavailable");
  if (agencySetup) await verifyAgencySignIn(config.issuerValue);
}

function routeAllowed(path, assets) {
  return ["/admin", "/workspace", "/help", "/white-label", "/api/operator", "/api/workspace"].includes(path) ||
    /^\/api\/customer\/(?:me|login|callback|logout)$/.test(path) ||
    /^\/api\/workspace\/(?:build-receipt|credits|generate|packs|provision|purchases|quiz-draft|renew|apps\/[a-f0-9-]{36}(?:\/(?:deploy|preview|domains|reconcile))?)$/.test(path) ||
    assets.has(path);
}

async function listen(store, config, port, bind) {
  const { origin } = config;
  const draft = installDraftListener(config);
  reason = "production_build_required";
  check(existsSync(join(root, ".next", "BUILD_ID")), reason);
  // Only serve assets bundled for the operator and creator screens, even
  // when running the tests from a full starter build with the local demos.
  const { pages } = JSON.parse(readFileSync(join(root, ".next", "app-build-manifest.json"), "utf8"));
  const { polyfillFiles } = JSON.parse(readFileSync(join(root, ".next", "build-manifest.json"), "utf8"));
  const entries = ["/layout", "/workspace/page", "/admin/page", "/help/page", "/white-label/page"];
  check(entries.every(name => Array.isArray(pages[name])), reason);
  const assets = new Set([...entries.flatMap(name => pages[name]), ...polyfillFiles]
    .filter(file => file.startsWith("static/")).map(file => "/_next/" + file));
  reason = "hosted_session_unavailable";
  store.beginHostedSession();
  reason = "production_build_required";
  const { default: next } = await import("next");
  // Preserve a loopback internal URL. Identity validation independently checks
  // the original Host and browser Origin against the configured public origin.
  const app = next({ dev:false, dir:root, hostname:"127.0.0.1", port });
  await app.prepare();
  const handle = app.getRequestHandler();
  let draining = false;
  const server = createServer(async (req, res) => {
    function end(status, headers = {}) {
      res.writeHead(status, { "Cache-Control":"no-store", ...headers });
      res.end();
    }
    if (draining) return end(503);
    try { store.verifyHostedVolume(); } catch { return end(503); }
    const read = req.method === "GET" || req.method === "HEAD";
    if (read && req.url === "/healthz" && (!draft || !req.headers.host?.toLowerCase().includes("." + config.draftZone))) return end(200);
    if (draft && req.headers.host?.toLowerCase() !== origin.host) return draft(req, res);
    if (req.headers.host?.toLowerCase() !== origin.host || req.headers["x-forwarded-proto"] !== "https" ||
        req.headersDistinct.host?.length !== 1) return end(403);
    if (!read && req.method !== "POST") return end(405);
    const path = req.url.split("?", 1)[0];
    if (path === "/" && read) return end(307, { Location:"/workspace" });
    if (path === "/guide" && read) return end(307, { Location:"/white-label#setup", "Referrer-Policy":"no-referrer" });
    if (!routeAllowed(path, assets) || (!read && !path.startsWith("/api/"))) return end(404);
    for (const name of Object.keys(req.headers)) {
      if (/^(?:forwarded$|x-forwarded-|x-middleware-|x-invoke-|x-matched-path$|x-now-route-matches$)/i.test(name)) delete req.headers[name];
    }
    req.headers["x-forwarded-proto"] = "https";
    req.headers["x-forwarded-host"] = origin.host;
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    try { await handle(req,res); }
    catch {
      if (!res.headersSent) end(500);
      else res.destroy();
    }
  });
  reason = "listener_unavailable";
  server.listen(port, bind);
  await once(server, "listening");
  console.log(JSON.stringify({ ok:true, command }));
  const stop = () => {
    if (draining) return;
    draining = true;
    server.close(async () => {
      try { await app.close(); store.close(); process.exit(0); }
      catch { process.exit(1); }
    });
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

try {
  const snapshot = ["backup", "restore", "upgrade-attribution", "trace-purchase", "trace-operation"].includes(command);
  const args = process.argv.slice(3);
  const agencySetup = args.at(-1) === "--agency-pilot";
  const checkedInit = command === "init" && args[0] === "--verify" && args.length === (agencySetup ? 2 : 1);
  const inspectOffer = command === "check" && args.length === 1 && args[0] === "--offer";
  check(snapshot ? args.length === 1 && !agencySetup : checkedInit || inspectOffer ||
    (agencySetup && args.length === 1 && ["verify", "check"].includes(command)) ||
    (!args.length && ["verify", "init", "check", "start"].includes(command)), reason);
  const [major, minor] = process.versions.node.split(".").map(Number);
  check((major > 22 || (major === 22 && minor >= 23)) && process.getuid, "unsupported_runtime");
  check(realpathSync(process.cwd()) === root && !env.OPEN_OVERSKILL_BUILD_DIR &&
    ![".env", ".env.production", ".env.local", ".env.production.local"].some(name => existsSync(join(root, name))),
    "clean_environment_required");
  check(!env.NODE_ENV || env.NODE_ENV === "production", "production_environment_required");
  env.NODE_ENV = "production";
  env.NEXT_TELEMETRY_DISABLED = "1";
  process.umask(0o077);
  const port = env.PORT || "3577";
  const bind = env.OPEN_OVERSKILL_LISTEN_HOST || "127.0.0.1";
  check(/^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535 && ["127.0.0.1","0.0.0.0"].includes(bind), "invalid_listener");
  reason = "runtime_dependencies_unavailable";
  const { loadPilotRules, loadCustomerRules, loadHostedStore } = await import("./load-pilot-rules.mjs");
  const pilot = loadPilotRules(env);
  const customer = loadCustomerRules(env, pilot);
  reason = "invalid_hosted_configuration";
  let config, setup;
  try {
    config = customer.hostedConfiguration();
    if (agencySetup) setup = customer.agencyPilotSetup(config);
  }
  catch (error) {
    if (error instanceof pilot.PilotError) reason = error.code;
    throw error;
  }
  const directory = env.OPEN_OVERSKILL_DATA_DIR;
  check(directory && isAbsolute(directory) && directory !== root && !directory.startsWith(root + "/"), "private_volume_required");
  if (command === "verify" || checkedInit) await verifyOperator(customer, config, agencySetup);
  if (command === "verify") {
    console.log(JSON.stringify({ ok:true, command, operatorVerified:true, ...setup }));
  } else if (snapshot) {
    const CustomerStore = command === "backup" ? loadHostedStore(pilot, customer) : undefined;
    reason = command === "trace-operation" ? "operation_trace_unavailable" :
      command === "trace-purchase" ? "purchase_trace_unavailable" :
      command === "upgrade-attribution" ? "attribution_upgrade_not_prepared" :
      command === "backup" ? "backup_not_created" : "restore_not_prepared";
    const { hostedSnapshot } = await import("./hosted-snapshot.mjs");
    const result = await hostedSnapshot(command, process.argv[3], directory, root, config, CustomerStore, customer);
    console.log(JSON.stringify({ ok:true, command, ...result }));
  } else {
    reason = inspectOffer ? "offer_check_unavailable" : command === "init" ? "empty_private_volume_required" : "original_volume_required";
    const CustomerStore = loadHostedStore(pilot, customer);
    const store = new CustomerStore(directory, "live", command === "init", inspectOffer);
    let offer;
    try {
      store.verifyHostedVolume(true);
      if (inspectOffer) {
        offer = store.checkHostedOffer();
        store.verifyHostedVolume();
        if (offer.reason) check(false, offer.reason);
      }
      if (command === "start") await listen(store, config, Number(port), bind);
    } finally {
      if (command !== "start") store.close();
    }
    if (command !== "start") console.log(JSON.stringify({ ok:true, command,
      ...(checkedInit && {operatorVerified:true}), ...setup, ...(offer && {offer}) }));
  }
} catch {
  console.log(JSON.stringify({ ok:false, reason, nextAction }));
  process.exitCode = 1;
}
