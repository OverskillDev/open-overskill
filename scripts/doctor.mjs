#!/usr/bin/env node
// Read-only diagnostics. Never log environment values or raw loader errors.
import { readdirSync, realpathSync } from "node:fs";

try {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--production", "--customer", "--agency-pilot"].includes(arg)) || new Set(args).size !== args.length) throw new Error("unsupported_arguments");
  const customerCheck = args.includes("--customer");
  const agencySetup = args.includes("--agency-pilot");
  if (agencySetup && !(customerCheck && args.includes("--production"))) throw new Error("unsupported_arguments");
  const invalid = [];
  const hints = [];
  let setup;
  const { loadPilotRules, loadCustomerRules } = await import("./load-pilot-rules.mjs");
  // The first installation runs with the host's service settings, never a
  // local demo file. Inspect NODE_ENV before --production would replace it.
  if (agencySetup) {
    if (Object.hasOwn(process.env, "OPEN_OVERSKILL_BUILD_DIR") ||
        readdirSync(process.cwd()).some(name => name !== ".env.example" && /^\.env(?:$|\.)/i.test(name))) {
      invalid.push("clean_environment_required");
      hints.push("Ask the host to use a clean hosted package and the service environment without dotenv files or a build directory override. Keep the demo separate.");
    }
    if (process.env.NODE_ENV && process.env.NODE_ENV !== "production") {
      invalid.push("production_environment_required");
      hints.push("Have the host confirm the production service environment before running this check.");
    }
  }
  if (args.includes("--production")) process.env.NODE_ENV = "production";
  else process.env.NODE_ENV ||= "development";
  if (!["development", "production", "test"].includes(process.env.NODE_ENV)) throw new Error("invalid_node_env");
  let combinedEnv = process.env;
  if (!agencySetup) {
    const { default: nextEnv } = await import("@next/env");
    let environmentLoadFailed = false;
    combinedEnv = nextEnv.loadEnvConfig(process.cwd(), process.env.NODE_ENV === "development", {
      info() {}, error() { environmentLoadFailed = true; },
    }, true).combinedEnv;
    if (environmentLoadFailed) throw new Error("environment_load_failed");
  }
  const rules = loadPilotRules(combinedEnv);
  const demo = rules.isDemoMode(combinedEnv);
  const missing = [];
  const rawMode = (combinedEnv.OVERSKILL_MOCK || "1").toLowerCase();
  if (!["0", "false", "1", "true", "auto"].includes(rawMode)) invalid.push("OVERSKILL_MOCK");
  let guardReady = true;
  try { rules.requireLiveConfiguration(combinedEnv); }
  catch { guardReady = false; }
  if (!demo) {
    // Probe each field against the same server guard and a valid baseline. This
    // keeps its token-length, explicit opt-in and URL rules authoritative.
    const validBaseline = {
      OVERSKILL_MOCK: "0", OVERSKILL_LIVE_ENABLED: "1",
      OVERSKILL_PARTNER_API_KEY: "diagnostic-placeholder",
      OPEN_OVERSKILL_OPERATOR_TOKEN: "0".repeat(64),
      OVERSKILL_API_BASE: "https://www.overskill.com",
    };
    for (const name of ["OVERSKILL_LIVE_ENABLED", "OVERSKILL_PARTNER_API_KEY", "OPEN_OVERSKILL_OPERATOR_TOKEN", "OVERSKILL_API_BASE"]) {
      try { rules.requireLiveConfiguration({ ...validBaseline, [name]: combinedEnv[name] }); }
      catch { (combinedEnv[name] ? invalid : missing).push(name); }
    }
    if (!customerCheck) {
      const email = combinedEnv.OPEN_OVERSKILL_CREATOR_EMAIL;
      try {
        const value = rules.inputString(email, "creator email", 254);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error("invalid_email");
      } catch { (email ? invalid : missing).push("OPEN_OVERSKILL_CREATOR_EMAIL"); }
      try { rules.requireExternalCreatorId(combinedEnv); }
      catch { (combinedEnv.OVERSKILL_CREATOR_ID ? invalid : missing).push("OVERSKILL_CREATOR_ID"); }
    }
    if (!rules.livePartnerSlug(combinedEnv)) {
      (combinedEnv.OVERSKILL_PARTNER_SLUG ? invalid : missing).push("OVERSKILL_PARTNER_SLUG");
      hints.push("Set OVERSKILL_PARTNER_SLUG to the agreed installation label. Use 2–64 lowercase letters or digits with single hyphens between words. The demo label is reserved. Live generation and hosted startup require this setting.");
    }
    if (!combinedEnv.OVERSKILL_API_BASE) hints.push("OVERSKILL_API_BASE is unset; the server defaults to its local development API.");
    hints.push("Live settings only: credential validity, scopes, reachability, creator identity backend support, credits and approved embed origins were not checked.");
  } else {
    hints.push("Demo mode requires no partner key and makes no paid API calls.");
    if (rawMode === "auto") hints.push("OVERSKILL_MOCK=auto stays in demo mode; it does not enable live calls.");
  }
  if (customerCheck) {
    const customer = loadCustomerRules(combinedEnv, rules);
    const hosted = combinedEnv.OPEN_OVERSKILL_HOSTED === "1";
    if (agencySetup && !hosted) {
      invalid.push("agency_pilot_required");
      hints.push("This check requires the approved private agency configuration. Keep the local demo separate.");
    }
    const { isBuiltin } = await import("node:module");
    const { isAbsolute, resolve, join } = await import("node:path");
    const { lstatSync, accessSync, constants } = await import("node:fs");
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (!(major > 22 || (major === 22 && minor >= 23)) || !isBuiltin("node:sqlite")) {
      invalid.push("node_sqlite_runtime");
      hints.push("Customer storage requires Node 22.23 or newer with the node:sqlite built-in. No SQLite database was opened.");
    }
    const rawOrigin = combinedEnv.OPEN_OVERSKILL_ORIGIN;
    if (!demo && !combinedEnv.OVERSKILL_API_BASE) missing.push("OVERSKILL_API_BASE");
    if (!demo && !rawOrigin) missing.push("OPEN_OVERSKILL_ORIGIN");
    try {
      // Probe origin syntax separately from hosted opt-in so both problems can
      // be reported by field name, using the same runtime origin validator.
      const origin = customer.customerOrigin({ ...combinedEnv, OPEN_OVERSKILL_HOSTED: "1" });
      if (rawOrigin && (rawOrigin !== rawOrigin.trim() || /[\u0000-\u001f\u007f]/.test(rawOrigin))) throw new Error("invalid_origin");
      if (!rules.isLoopback(origin.hostname) && !hosted) {
        (combinedEnv.OPEN_OVERSKILL_HOSTED ? invalid : missing).push("OPEN_OVERSKILL_HOSTED");
      }
    } catch { invalid.push("OPEN_OVERSKILL_ORIGIN"); }
    if (demo) hints.push("For the local customer demo, use a loopback origin and leave OPEN_OVERSKILL_HOSTED off. The hosted service requires approved live settings.");
    else {
      if (hosted || combinedEnv.OPEN_OVERSKILL_ADMIN_SUBJECT || combinedEnv.OPEN_OVERSKILL_PARENT_TEAM_ID) {
        const subject = combinedEnv.OPEN_OVERSKILL_ADMIN_SUBJECT;
        const team = combinedEnv.OPEN_OVERSKILL_PARENT_TEAM_ID;
        if (!subject) missing.push("OPEN_OVERSKILL_ADMIN_SUBJECT");
        else if (!subject.trim() || (hosted && subject !== subject.trim()) || subject.length > 512 || /[\u0000-\u001f\u007f]/.test(subject)) invalid.push("OPEN_OVERSKILL_ADMIN_SUBJECT");
        if (!team) missing.push("OPEN_OVERSKILL_PARENT_TEAM_ID");
        else if (!/^[1-9][0-9]*$/.test(team) || !Number.isSafeInteger(Number(team))) invalid.push("OPEN_OVERSKILL_PARENT_TEAM_ID");
        if (!agencySetup) hints.push("Open Admin with the designated identity to check approval for this operator workspace. No subscription or enrollment was verified.");
      }
      if (hosted) {
        if (!combinedEnv.OPEN_OVERSKILL_CREATOR_SUBJECTS) missing.push("OPEN_OVERSKILL_CREATOR_SUBJECTS");
        else if (combinedEnv.OPEN_OVERSKILL_ADMIN_SUBJECT && !invalid.includes("OPEN_OVERSKILL_ADMIN_SUBJECT")) {
          try { customer.hostedSubjects(combinedEnv); }
          catch { invalid.push("OPEN_OVERSKILL_CREATOR_SUBJECTS"); }
        }
        if (!combinedEnv.OVERSKILL_PARTNER_EMBED_ORIGINS) missing.push("OVERSKILL_PARTNER_EMBED_ORIGINS");
        else if (combinedEnv.OVERSKILL_PARTNER_EMBED_ORIGINS !== rawOrigin) invalid.push("OVERSKILL_PARTNER_EMBED_ORIGINS");
        if (!agencySetup) hints.push("Use hosted:check on the original initialized volume before starting the service. Doctor does not check its installation binding.");
      }
      const oidcBaseline = {
        OVERSKILL_MOCK: "0", OPEN_OVERSKILL_OIDC_ISSUER: "https://issuer.example.invalid",
        OPEN_OVERSKILL_OIDC_CLIENT_ID: "diagnostic-client", OPEN_OVERSKILL_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
      };
      for (const name of ["OPEN_OVERSKILL_OIDC_ISSUER", "OPEN_OVERSKILL_OIDC_CLIENT_ID"]) {
        const value = combinedEnv[name];
        try {
          if (value && (value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value))) throw new Error("invalid_oidc_setting");
          customer.customerOidcSettings({ ...oidcBaseline, [name]: value });
        } catch { (value ? invalid : missing).push(name); }
      }
      if (!combinedEnv.OPEN_OVERSKILL_ENCRYPTION_KEY) missing.push("OPEN_OVERSKILL_ENCRYPTION_KEY");
      if (!combinedEnv.OPEN_OVERSKILL_DATA_DIR) missing.push("OPEN_OVERSKILL_DATA_DIR");
    }
    if (combinedEnv.OPEN_OVERSKILL_ENCRYPTION_KEY) {
      try { customer.parseCustomerEncryptionKey(combinedEnv.OPEN_OVERSKILL_ENCRYPTION_KEY); }
      catch { invalid.push("OPEN_OVERSKILL_ENCRYPTION_KEY"); }
    }
    if (hosted) {
      // Per-field probes provide diagnostics. The launcher's full validator
      // remains authoritative, including for future checks with no field hint.
      try {
        const config = customer.hostedConfiguration(combinedEnv);
        if (agencySetup) {
          setup = customer.agencyPilotSetup(config);
          hints.push("Managed invitations. The host must still confirm the designated buyer, creator capacity and operator access. Keep traffic closed.");
        } else if (config.managedAdmin) {
          hints.push("Managed invitations. New clients start without access. The agency owner grants access in Admin → Creators.");
          hints.push("For a supervised private agency installation, run npm run agency:doctor before initialization. Managed invitations alone do not enforce supervision.");
        } else {
          hints.push("Direct access. Listed clients can sign in without an owner invitation. Keep this format for existing direct installations only. Use named clients for new installations.");
        }
      } catch (error) {
        if (agencySetup && ["agency_pilot_required", "agency_pilot_offer_must_be_unset"].includes(error?.code)) {
          invalid.push(error.code);
          hints.push(error.code === "agency_pilot_required"
            ? "Confirm the agency buyer, both named clients, private drafts, operation receipts and Lite settings with the host."
            : "Leave the agency offer unset during installation. Review any existing order separately.");
        }
        const field = {
          hosted_live_required: "OPEN_OVERSKILL_HOSTED",
          hosted_origin_invalid: "OPEN_OVERSKILL_ORIGIN",
          hosted_api_origin_invalid: "OVERSKILL_API_BASE",
          hosted_oidc_invalid: invalid.includes("OPEN_OVERSKILL_OIDC_CLIENT_ID") ? "OPEN_OVERSKILL_OIDC_CLIENT_ID" : "OPEN_OVERSKILL_OIDC_ISSUER",
        }[error?.code];
        if (field && !invalid.includes(field) && !missing.includes(field)) invalid.push(field);
        if (!missing.length && !invalid.length) invalid.push("hosted_configuration");
      }
    }
    const dataDirectory = combinedEnv.OPEN_OVERSKILL_DATA_DIR || resolve(process.cwd(), ".data");
    try {
      if (!isAbsolute(dataDirectory)) throw new Error("invalid_directory");
      let info;
      try { info = lstatSync(dataDirectory); }
      catch (error) { if (error.code !== "ENOENT" || !demo) throw error; }
      if (info) {
        if (info.isSymbolicLink() || !info.isDirectory() || (info.mode & 0o077) !== 0) throw new Error("unsafe_directory");
        accessSync(dataDirectory, constants.R_OK | constants.W_OK | constants.X_OK);
        if (agencySetup) {
          const root = realpathSync(process.cwd());
          if (realpathSync(dataDirectory) !== dataDirectory || dataDirectory === root ||
              dataDirectory.startsWith(root + "/") || root.startsWith(dataDirectory + "/") ||
              info.uid !== process.getuid() || (info.mode & 0o7777) !== 0o700) throw new Error("invalid_first_volume");
          if (readdirSync(dataDirectory).length) {
            invalid.push("first_install_needs_empty_volume");
            hints.push("Stop. Preserve the original volume and ask the host to confirm whether initialization already ran. Do not clear the volume or retry initialization.");
          }
        } else {
          let database;
          const filename = join(dataDirectory, `customers-${demo ? "demo" : "live"}.sqlite`);
          try { database = lstatSync(filename); }
          catch (error) { if (error.code !== "ENOENT") throw error; }
          if (database) {
            if (database.isSymbolicLink() || !database.isFile() || (database.mode & 0o077) !== 0) throw new Error("unsafe_database");
            accessSync(filename, constants.R_OK | constants.W_OK);
          }
        }
      } else hints.push("The demo data directory does not exist yet. Doctor did not create it or verify future writes.");
    } catch {
      if (!missing.includes("OPEN_OVERSKILL_DATA_DIR")) invalid.push("OPEN_OVERSKILL_DATA_DIR");
      hints.push(agencySetup
        ? "Preserve existing data. Ask the host to confirm the approved empty directory outside the package, its absolute real path and service user ownership with mode 0700."
        : "Use an existing private writable data directory for live customers: absolute path, directory mode 0700, private regular database file, and no directory/database symlink. Doctor never creates or changes these files.");
    }
    hints.push("Customer configuration only: live mode requires an explicit origin and existing private data directory; legacy creator email/ID fixtures are not required.");
    hints.push("OIDC provider registration, callback/scopes, issuer ownership, client-secret requirements and real sign-in were not checked. Only the configured encryption key's encoding/length is checked, not entropy, key custody, demo key files or stored credential decryption.");
    hints.push("Directory metadata is checked as the current OS user; durable volumes, backups, database integrity, deployed core capabilities, approved customer access, funding/caps, payments and merchant/publication gates were not checked.");
  }
  if (!guardReady && !missing.length && !invalid.length) invalid.push("live_configuration");
  if (invalid.includes("OVERSKILL_MOCK")) hints.push("Use OVERSKILL_MOCK=1 for demo or OVERSKILL_MOCK=0 for deliberate live setup.");
  hints.push(agencySetup
    ? "First installation only. No dotenv files were loaded. No network, provisioning or file writes were performed."
    : "Next environment precedence is applied, including shell overrides. No network, provisioning or file writes were performed.");
  const ready = guardReady && missing.length === 0 && invalid.length === 0;
  if (agencySetup && ready) hints.push("Have the host compare the service settings with the approved plan before agency:verify. Obtain separate approval and repeat the comparison before agency:init. Both commands read the approved sign-in provider’s public metadata. Test a real sign-in separately.");
  console.log(JSON.stringify({ ready, demo, environment: process.env.NODE_ENV, ...(customerCheck ? { target: "customer" } : {}), ...(ready && setup), missing, invalid, hints }, null, 2));
  if (!ready) process.exitCode = 1;
} catch {
  console.log(JSON.stringify({
    ready: false, missing: [], invalid: ["doctor_environment"],
    hints: ["Run npm ci --include=dev from the project first. Use npm run doctor, optionally with --customer and/or --production after --. Check NODE_ENV and environment-file readability. No configuration values were printed."],
  }, null, 2));
  process.exitCode = 1;
}
