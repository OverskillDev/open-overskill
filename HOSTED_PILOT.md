# Hosting and recovery for an agency builder

**Start with the [local demo](README.md#run-the-customer-demo) if you want to try the product.** You can brand the builder, share a quiz template and reopen a saved app on your computer. The local demo uses fictional accounts, simulated builds and sample payments.

This guide is for an agency and its host preparing a separate installation with Overskill. Hosted white label has not launched for general use. [Confirm eligibility and activation](WHITE_LABEL.md#review-ultra-for-the-right-workspace) for the agency’s existing workspace before buying a plan for this purpose. A subscription, the starter code and a successful installation check each leave client access and spending subject to approval.

| Person | What they can do |
| --- | --- |
| Agency administrator | Set the brand, manage invitations, share templates and set limits. The administrator uses a separate account. |
| Invited creator | Sign in to a separate workspace, start at zero and fund that workspace with existing Overskill credit packs when available. |
| Visitor | Use the finished app if published. Visiting an app gives no access to the builder. |

**Keep tests internal and use fictional projects.** Anyone with a standard preview URL may see the draft. Other users may be able to copy code or sample data. Keep links internal. Never use customer information, production connections or proprietary templates. Before admitting outside clients, independently check signed-out access, copying, app permissions and the content people actually receive. Keep “Powered by Overskill” visible.

## What the agency should decide

- Choose one approved operator workspace, a separate administrator and one or two test creators. The supervised pilot requires two creators. Each creator needs a distinct verified identity. A matching email cannot claim a previous workspace.
- Choose the builder address and support mailbox. The builder hosts sign-in and the client workspace. A published app has its own address. The invitation site cannot receive customer sign-ins or checkout returns.
- Decide who handles account access, missing payments and refunds. Record who can stop new work. Keep real payments, generation, domain changes and publication off until separately approved.
- Confirm the active workspace in Overskill Billing. If a link names another workspace, asks you to create one or shows a different offer, stop and contact Sales. Never substitute a generic checkout link.

### Verify the client before sharing a private quiz

Match the full account reference in **Admin → Creators** to the one the client sees in **Credits & account**. Display names can repeat. Choose **Selected creators** and check only the intended recipient. Test with a second account and confirm it cannot see the quiz. Review the audience again after any change in access. Withdrawing a template leaves existing client copies in their own workspaces.

## Prepare and rehearse without customer credentials

Use a clean, reviewed build directory on a POSIX host with Node 22.23 or newer, npm and the built-in SQLite module. Keep the development dependencies installed. The startup tool uses TypeScript to run the same configuration and storage checks as the application. The local rehearsal also needs OpenSSL with `-addext` support and the Chromium version matching Playwright. Use a clean checkout without local environment files or service credentials. Use a separate directory for a configured demo. The hosted launcher refuses the `.env.local` created by `npm run setup`. Run these commands from the extracted package.

```sh
npm ci --include=dev
npm run typecheck
npm run build
npx playwright install chromium
npm run test:hosted
```

The test uses temporary loopback services, a locally signed identity, sample credits and fabricated preview and publication results. It checks admission, client isolation, a restart, a restore and lost storage. It never measures a real charge, live model, settlement, DNS or certificate. A successful test leaves the service stopped.

## Connect an approved installation

**For HighLevel and ClickFunnels agencies**, choose a sign-in provider for the people who will build apps. Adding a calendar or funnel link does not connect client logins. Your host needs an OpenID Connect (OIDC) provider that supplies a stable subject, an email address and `email_verified: true`. Test [account renewal](CUSTOMER_AUTH.md#renew-expired-access) too. The provider must honor `prompt=login` and `max_age=0` and return a signed `auth_time` for that fresh sign-in.

**Before inviting clients**, [enroll the administrator and first client with the sign-in provider](CUSTOMER_AUTH.md#invite-the-first-agency-clients). The service needs their distinct identifiers at startup. The invitation code for the preview site does not admit anyone to a hosted workspace. Use [sign-in troubleshooting](CUSTOMER_AUTH.md#resolve-sign-in-problems) if a verified client cannot enter.

1. Use a single Node service with one encrypted persistent disk. Create an empty, private subdirectory outside the application tree on the mounted disk. The service user must own it with mode `0700`. Use its canonical absolute path. Check the mount independently. The application cannot tell an empty persistent directory from an empty temporary one at first setup. Disable concurrent writers, overlapping deploys and automatic initialization.
2. Send HTTPS traffic for only the approved host to the private listener. Preserve the exact Host, browser Origin and cookies. Overwrite `X-Forwarded-Proto` with `https` at the trusted TLS terminator. Block direct client access to the listener, including platform aliases. Disable caching for pages, callbacks and APIs. Omit cookies, credentials, callback query strings and request bodies from logs. Default listener is `127.0.0.1:3577`. Set `PORT` if assigned. Use `OPEN_OVERSKILL_LISTEN_HOST=0.0.0.0` only on a private network restricted to the proxy.
3. Register an OIDC web client with authorization code flow, PKCE, scopes `openid profile email`, verified email, and the exact redirect `https://build.agency.example/api/customer/callback`. Replace the example host throughout. Get each subject from that issuer for that client. Restrict the provider app to the approved test accounts as well. Test fresh authentication before relying on credential renewal.
4. Have the service owner confirm the exact operator, enrollment, creator limit and approved preview and checkout return origin in core. A local preview setting cannot register a checkout return. Keep the builder itself outside iframes.
5. Use the [server settings](WHITE_LABEL.md#3-connect-the-installation) only at runtime through the host’s secret manager. For an approved service, use `NODE_ENV=production`, `OPEN_OVERSKILL_HOSTED=1`, `OVERSKILL_MOCK=0`, `OVERSKILL_LIVE_ENABLED=1` and `OVERSKILL_API_BASE=https://www.overskill.com`. Set both `OPEN_OVERSKILL_ORIGIN` and `OVERSKILL_PARTNER_EMBED_ORIGINS` to the exact builder origin without a trailing slash. Keep private values out of client code, build outputs, logs, tickets and command arguments.
6. Use the [managed invitation format](CUSTOMER_AUTH.md#invite-the-first-agency-clients) for `OPEN_OVERSKILL_CREATOR_SUBJECTS`. Use one or two named clients for ordinary managed invitations. The supervised pilot requires two. Keep the administrator separate. Plain subject strings on legacy installations allow direct access without an owner invitation. Do not change access modes on an existing volume.

### Private drafts for static apps

A hidden link cannot make a public preview private. For a new installation that needs private static drafts, confirm support before initializing storage. Keep generation off until the service restricts direct access to the app and assets, verifies the build, checks the required preview mode before accepting work and allows the exact builder address to frame the result.

1. Confirm [named invitations](CUSTOMER_AUTH.md#invite-the-first-agency-clients), operation receipts and the [private draft requirements](CUSTOMER_AUTH.md#core-api-and-billing-requirements) with the service owner.
2. For a builder at `https://build.agency.example`, reserve a dedicated sibling zone such as `draft.agency.example`. Set `OPEN_OVERSKILL_DRAFT_ZONE=draft.agency.example` and `OPEN_OVERSKILL_OPERATION_RECEIPTS=1` on the hosted server before initialization. Omit the zone entirely to stay in standard mode. The volume binds to this choice. Keep the same settings on restart and restore.
3. Route only the approved app hosts under that zone to the same single hosted process over HTTPS. Each project uses its own stable `d-` label followed by 32 lowercase hexadecimal characters. Provide a matching certificate and the same port as the builder. Keep the identity provider, builder and public sites out of this zone. Preserve the original Host, replace forwarded protocol with the verified transport, and retain the browser Origin. Prevent direct access to the internal listener. Never log request bodies, cookies or authentication headers. Bypass caching at every layer, including error responses. Preserve the content policy and both CDN no-store headers.
4. Sign in as client A, open the latest completed static project and select **View private draft**. Check styles, images, buttons and **Open preview in new tab**. In client B’s browser and a signed-out window, copying either the page or a file address must return no app data. After A signs out, refresh the old tab. Confirm access is denied. A fresh sign-in must require reopening from the project. Repeat through the actual edge before using the feature.
5. Access lasts up to 15 minutes. Use **Reload preview** to renew it. After a restart, reopen from the project. Already displayed content may remain on screen. Close tabs on shared devices. Publishing creates a separate public site. Preview permissions do not determine who can remix a project.

When the agency has approved publication in a supervised test, open the private draft in the same tab. **Request publication by** shows the earlier deadline set by the agency or the service for this version. Reopening a preview only renews viewing access. If the deadline has passed or remains unavailable after reloading, ask the agency to review the saved version. If the client has already submitted, check the original receipt. Expiry doesn’t remove a published app.

A blank frame can mean access changed, a newer edit exists, verification is pending, or a proxy removed required headers. Check the latest build, invitation, certificate, framing policy and cache settings. Never fall back to a direct provider link. This mode only reads static files up to 8 MiB each. Network calls, third-party scripts, form submissions and service workers are disabled. Use a simulated confirmation for a booking quiz. Test live calendar or CRM behavior separately with authorization.

### Branding through the reverse proxy

Allow JSON bodies up to 99,384 bytes on `POST /api/operator` for logo saves. A 100 KiB proxy limit on this route suffices. The application retains its 12,000-byte limit for changes without logo pixels. If a save returns 413, check the proxy limit. If your host adds a Content Security Policy, permit `data:` in `img-src` for the logo and tab icon and check that inline style attributes for custom colors work. Preserve framing restrictions.

The SQLite backup includes the resized logo, accent and support address. Keep original artwork separately. After a restore, check the brand and the email link on `/help` before reopening access.

### First installation only

**Confirm the people before creating storage.** For a supervised pilot, [enroll one administrator and both clients](CUSTOMER_AUTH.md#invite-the-first-agency-clients) with the agency’s sign-in provider. Each person verifies their email. The provider administrator privately confirms the stable subject for each account in this exact application. If the subject is assigned on first login, complete that step with the provider first. The host and owner confirm the two client records and which one may review packs. A successful provider metadata check cannot identify those people.

**Already installed?** Keep the original disk and settings. Replacing either client subject or changing the buyer blocks startup on a supervised volume. Use [the owner’s invitation controls](WHITE_LABEL.md#invite-or-remove-a-client) to remove or restore access. If the account itself must change, stop and have the host and support review a migration.

**If you have explicit approval for the supervised private agency pilot**, follow the host’s private configuration instructions first. Confirm the two clients, designated buyer and operator workspace with the owner. Leave the offer unset. Managed invitations control access. They do not establish supervision. Keep service traffic closed.

Either client can pass the basic checks. The host must compare the service settings with the independently approved buyer and installation plan **before `agency:verify` and again before `agency:init`**. Stop if either comparison is missing or fails. Initialization records the buyer on the volume.

1. The host runs `npm run agency:doctor` to check the service environment and empty volume locally. Expect `ready` to be true. This check never loads dotenv files.
2. Run `npm run agency:verify` to check operator access for the workspace, creator capabilities and the sign-in provider’s metadata. Expect `operatorVerified` to be true.
3. Only on the approved empty volume, run `npm run agency:init` once. It repeats all three reads before creating storage. Expect `operatorVerified` to be true again.
4. Run `npm run agency:check` to check the original volume locally, then continue with [startup](#each-start-and-restart).

If the first check reports `clean_environment_required` or `production_environment_required`, ask the host to confirm a clean hosted package, production settings and no build directory override. For `first_install_needs_empty_volume`, preserve the contents and have the host check whether initialization already ran. Never empty or replace the volume to retry. After confirmed initialization with no offer, use `agency:check` on the original volume.

Expect exit code zero, `agencyPilot` true and `offerConfigured` false at every step. For `agency_pilot_required` ask the host to verify the private pilot settings. For `agency_pilot_offer_must_be_unset` ask the billing owner to reconcile prior activity. Stop on any error. Preserve existing storage. Never fall back to the generic setup commands to get past a failed check. The first installation does not authorize spending or verify a previous payment.

**Can my clients sign in yet?** Before saving the agency’s sign-in settings to disk, both `agency:verify` and `agency:init` read the approved provider’s public OpenID Connect metadata after the Overskill checks pass. No login, client credentials or customer details are sent. The host still needs to test a real sign-in and callback with an approved account before inviting clients. Local checks and restarts skip this read.

| Sign-in `reason` | What the host checks privately |
| --- | --- |
| `agency_signin_unavailable` | Can the service read the provider’s discovery document directly over HTTPS? Expect a 200 JSON response within five seconds, at most 64 KiB, with no redirect. |
| `agency_signin_mismatch` | Compare the approved issuer with the document’s issuer exactly, including the path and trailing slash. Configure the issuer itself, never the discovery document URL. |
| `agency_signin_incomplete` | Check the issuer and HTTPS addresses for authorization, token exchange and signing keys (`jwks_uri`) with the identity provider. |

Share only the reason code with your agent. Stop setup and keep the original volume. Once the host confirms it is still empty and resolves the issue, repeat verification and obtain fresh approval before initialization. Never use the ordinary installer to skip this check.

**If the plan check stops before Admin opens**, ask the host for just the `reason` and `nextAction` from `npm run --silent agency:verify` or `npm run --silent agency:init`. Both commands exit with a failure if access is inactive or pending. Keep the volume unchanged. A suggested action proves neither payment nor permission.

| Host reports `nextAction` | What the agency owner does |
| --- | --- |
| `review_billing` | Sign in to Overskill, select the original workspace and review Billing. Ask support to check an existing payment before paying again. |
| `confirm_ultra_with_sales` | Ask Sales to confirm the Ultra offer and eligibility for this workspace. Leave checkout to the owner. |
| `confirm_workspace_with_sales` | Ask Sales to confirm the correct workspace and plan. Never guess a checkout link. |
| `wait_for_activation` | The plan is recognized. Ask Sales to confirm activation of this workspace. Do not buy another plan. |

After confirmation, the host repeats **verify** first. If no action is given, use the failure table below. Never pass a key, sign-in link, customer identity or environment file to an agent.

**First invitations.** In **Admin → Creators**, match **Pack review** to the designated buyer and **Quiz only** to the other client. Stop if the roles differ from the agreement. Preview each message before sharing it privately. Both clients can save a shared quiz for free. The buyer can review pack prices. Checkout, building, editing and publishing each need separate approval.

#### Other installation modes

Run `npm run doctor -- --customer --production` with the service environment. Look for **Managed invitations**. If you see **Direct access**, the listed clients can enter without an owner invitation. Before initializing a new agency, use the [named client format](CUSTOMER_AUTH.md#invite-the-first-agency-clients) and check again. Confirm the agreed `OVERSKILL_PARTNER_SLUG` for attribution. An absent, invalid or demo label blocks startup. The original label is required on every restart and restore. The diagnostic checks the configured values locally. You still need to verify the operator, sign-in, storage and permissions.

**Confirm the agency before saving anything.** Ask the agency owner to confirm their existing Overskill workspace number. A demo name, client ID or matching email cannot identify the agency. After approval, run `npm run hosted:verify` as the service user with the same runtime settings. Wait for `"operatorVerified":true`.

This command uses the configured partner key for two read-only requests to Overskill. It checks the workspace number and active white label access first, then asks whether the service supports isolated, zero-credit client onboarding, key recovery and renewal. Overskill can record API usage. The check leaves your data directory untouched. It cannot activate a plan, create a client, place an order, generate an app or confirm sign-in, checkout or publishing.

| If verification stops | Who can resolve it |
| --- | --- |
| `operator_workspace_mismatch` | The owner and host should check the agency number and which workspace issued the key. Keep client keys separate. |
| `operator_plan_inactive` or `operator_activation_pending` | Ask Sales to confirm the plan or pending approval on that workspace. Do not pay again. |
| `operator_access_denied` | Have the host confirm the key is active and authorized for partner access. Never paste it into a support message. |
| `operator_access_unknown` or `creator_identity_unavailable` | The host should check service availability and connectivity. If it persists, send support the reason and time only. |
| `creator_onboarding_unavailable` or `creator_renewal_unavailable` | Ask Overskill to confirm support for paid creator accounts and key renewal before continuing. |

**Initialize once.** With traffic blocked, verify the intended persistent volume is empty and run `npm run hosted:init -- --verify` once as the service user. The installer repeats both remote checks before creating the SQLite database. Stop on any error. Plain `hosted:init` skips the remote checks. Never put initialization in a startup script or run it to repair an existing installation.

The volume is bound to the operator, installation slug, issuer, OIDC client, origin, encryption key and invitation mode. Managed invitations also bind the administrator. Keep the key in separate protected storage. New named accounts stay closed until the administrator chooses **Invite** in **Creators**.

### Each start and restart

```sh
npm run hosted:check && npm run start:hosted
```

The check opens the original volume, checks the binding, required tables, foreign keys and database consistency, then exits. It can open SQLite journal files. Use the separate restore checker for an offline snapshot. The hosted launcher repeats the checks before listening. `GET /healthz` returns an empty 200 on a recognized volume and 503 if the file disappears or is replaced. It does not test writes, free space, plan activation, identity or providers. The builder root redirects to `/workspace`. Use `/admin` to set the brand and `/help` to check the public contact before inviting creators.

**If the host has already set up a supervised step**, keep the server stopped after the regular check and run `npm run hosted:check -- --offer`. This optional check reads the original client volume. Verify that `stage` is the expected step. A result of `localMatch: true` with `remoteChecked: false` means the stored records match locally. It cannot confirm current prices, payment, available credits or live access. It sends no order or build request.

If it fails or names another step, keep new work closed. Give the reason code privately to the host for review. Don’t retry a payment, delete database files or replace a workspace. The ordinary check remains available without a proposed step.

### When a new client needs support

**Workspace setup needs support** is a separate case from an interrupted request. Have the client choose **Copy reference → Contact support**. Match the full reference privately against **Creators → Setup needs support**, confirm the original invitation and ask the service owner to review the request. Retain the original account and hold. Do not retry setup or try to replace a key. See [client setup messages](WHITE_LABEL.md#help-a-client-finish-workspace-setup).

## Recover interrupted setup

Use one service process on a private local volume that supports SQLite locking. On start the launcher holds a writer lock on a separate empty file, `hosted-run.sqlite`. The operating system releases the lock when the process exits. A second launcher on the same disk stops with `hosted_session_unavailable`. Verify that the old process stopped and that the service owns the volume and files. Never delete the lock file to force a start. The customer database is the source of saved state. The empty lock file is unnecessary for restoring a backup.

If the host stopped during setup, the next start marks the unfinished request for review. A configuration check alone leaves it untouched. No team creation, key replacement or payment request runs at startup. Other pending writes retain their locks. For a credential change, the administrator needs fresh confirmation of the original binding.

1. Have the client sign in with the original account. On **Workspace setup needs review**, ask for the account reference and verify the request through a trusted channel.
2. Under **Admin → Creators**, match the full reference. Choose **Locate existing workspace**. A missing result can mean a mismatched identity. Stop and contact support if the lookup fails.
3. Only after matching the client and workspace, choose **Recover lost access** and confirm the reference. The old key becomes invalid. The expiry stays the same. If the result is uncertain, reload settings and check the binding again before considering a new confirmation.
4. Ask the client to choose **Check workspace status**. Check the workspace, saved apps and available balance. Escalate discrepancies before any purchase or build.

## Back up and restore the agency

The hosting administrator runs these commands on a stopped, single-instance installation with at least one ready creator. Have the agency owner record the expected brand, templates, client access and pending work first. Keep traffic closed and prevent automatic restarts. A client should wait for the all-clear, sign in again and check the original app or order before taking any new action.

### Take a backup

1. Use the deployed release and the original private runtime configuration. Keep the encryption key in separate secret storage. Prepare a private parent directory on encrypted storage outside the application and outside the source volume directory. Use real absolute paths. The service account must own the parent with permissions `0700`. The last directory in each example must be new. Replace the example paths with your own.
2. With `OPEN_OVERSKILL_DATA_DIR` pointing at the original volume, run the following command. It takes the same exclusive lease as the server, uses SQLite’s backup API and checks the copy offline.

```sh
npm run hosted:backup -- /private/backups/agency-001
```

3. Require exit code zero and `ok: true`. Record the creation time, SHA-256 and aggregate counts with the release identifier in the private operations log. Retain both `backup.json` and `customers-live.sqlite` together with permissions `0600`. The archive has a separate installation signature and cannot start the builder. Its authentication code detects changes. Protect the entire directory as confidential data because the database also contains personal details, prompts and sessions.

### Choose the right upgrade path

Identify the original installation before changing any files. Keep the old service and its storage intact until the new copy passes verification.

| Starting point | How to proceed |
| --- | --- |
| Local demo with fictional users | Stop the dev server. Preserve the entire private demo data directory, including its key and any SQLite sidecars. Use a private copy with a fresh demo checkout. Verify demo mode, open a saved app with the original account and check that a different account cannot open it. Never move demo identities or keys into live storage. |
| Earlier starter without `hosted:backup` | There is no automatic migration from an unsigned live database. Keep the original installation, encryption key and backups safe. Ask the host to plan and verify a migration before switching. Never run `hosted:init` against an existing database. |
| Signed archive with a missing table or an older database layout | Preserve the original installation and backup. Ask the host to plan and test a separate database migration before switching. |
| Signed archive with the current schema from before the installation label was bound | Use the one-time upgrade below after confirming the original label. |
| Signed archive with the current schema and a bound installation label | Use the [normal restore](#prepare-a-separate-recovery-volume) with the same label. Stop on any mismatch. |

Both restore commands require the current database schema. The attribution upgrade binds the installation label. Neither command creates missing tables or upgrades older columns. For example, a volume missing `operator_templates` or `customer_build_requests` cannot start. If the check reports `hosted_storage_unavailable`, keep traffic closed and investigate on a separate copy. Never initialize over the old data.

### Upgrade a backup made before partner slugs were pinned

Stop the old instance, keep traffic closed and [take a signed backup](#take-a-backup) with the previous release and its original settings. Confirm the installation’s assigned `OVERSKILL_PARTNER_SLUG` with the operator. An older backup cannot tell you which slug to use. Never guess it or use the shared starter name.

On the new release, keep the same installation settings and supply that exact slug through the private runtime configuration. Choose a new destination that does not exist, under a private parent directory. Leave the old volume and backup untouched.

```sh
(
  export OPEN_OVERSKILL_DATA_DIR=/private/recovery/agency-upgraded
  npm run hosted:upgrade-attribution -- /private/backups/agency-001 &&
  npm run hosted:check
)
```

This offline command accepts only signed backups from before slug binding. It runs the recovery checks, clears saved sign-ins and managed invitation grants, and binds the new volume to the configured slug. It cannot change an existing binding. Use ordinary restore for subsequent backups with the same slug. Complete the checks below and follow [Before reopening](#before-reopening). If the old installation cannot make a signed backup, keep it offline and contact support.

### Prepare a separate recovery volume

Use the original host, operator team, administrator subject, identity issuer, client ID and encryption key. Make sure the backup was taken at the intended time. A valid older copy can omit a recent payment, pause or edit. Keep the source and backup untouched. Prevent provider requests and use an isolated destination with a private parent. The subshell leaves the current service configuration unchanged.

```sh
(
  export OPEN_OVERSKILL_DATA_DIR=/private/recovery/agency-001
  npm run hosted:restore -- /private/backups/agency-001 &&
  npm run hosted:check
)
```

The restore command authenticates the copied archive before opening it. It clears saved sign-ins, pending login attempts and credential renewal permissions in the new copy, then checks the result again. It preserves creator bindings, pauses, templates, app history, payment references, usage limits and unresolved requests. Neither command starts the server, provisions a client or submits a payment or build. The digest in the restore report identifies the source archive.

| What to check | When to stop |
| --- | --- |
| Both commands succeeded. The archive time and digest match the private log. | A failure, unexpected release or older snapshot needs investigation. Preserve incomplete output and try a new location after fixing the cause. Never remove a guard file to force startup. |
| The new counts for `activeSessions`, `pendingLogins` and `renewalGrants` are zero. Creator and template counts agree. | A missing account, unexpected permission or unexplained count change requires the owner to reconcile the records. |
| Compare `verifiedOperationReceipts`, `writeLocks`, unsettled apps, creator recovery and active purchases with support. | A hold may still correspond to a successful request. Check the original operation against the service. Never resend to find out. |

### Before reopening

Keep new orders, builds, edits and publication closed after a restore. Ask support to reconcile pending work and restore only the access that is still approved. A restored account or invitation cannot grant a new spending allowance.

On a supervised installation, sign in as the administrator and check for **Restored pilot** in Admin. After reviewing the client list, reinvite only an approved client. Have them sign in again, check the same notice and compare their saved apps, usage and receipt references. Use **Recovery help** for a missing record. If **Check your original workspace** appears, compare the original verified identity with your records privately. The backup may predate setup. **Check workspace status** only reads this copy. A new invitation cannot create a workspace here. Even a confirmed receipt cannot authorize spending or publication on the recovered copy. Keep the original instance offline during recovery.

A prepared restore clears all managed invitations, even when the backup predates a removal. Recover the current list of approved accounts from the owner independently. Confirm an old browser and a new sign-in are both refused. From the restored administrator account, open **Creators** and invite only those clients who should return. Verify each client in a new session. For a legacy direct-access installation, reconcile the exact subject list before restarting. Never run customer data or a backup in local mode.

Reconcile pauses, recent activity and payment exceptions against authoritative records. A local restore cannot reverse a provider charge, renew a key or change an already published app. Keep the previous instance offline. After the release owner approves, point one compatible instance at the restored volume with traffic restricted to testers. Confirm old sessions fail and sign in again as the administrator and each test client. Check the brand, template access, saved apps, confirmed publication, balances, purchases and any held work before opening access. If a check fails, withdraw traffic and preserve both volumes. Never run two writable copies.

If the source is damaged, has no ready creator or predates these commands, keep it isolated. Use the [offline checks](CUSTOMER_AUTH.md#offline-restore-check) on a standalone copy with support. Do not initialize a replacement workspace.

## Optional client domains

Use only an eligible standard installation. Client domains remain unavailable during restricted trials.

Keep `OPEN_OVERSKILL_APP_DOMAINS=0` until the app service confirms the client allowance and the operator approves real routing. Set the server value to `1` and restart only for an approved installation. This switch exposes controls for eligible published apps. It cannot change the subscription, add a slot or edit DNS. Test the existing link and an account with no allowance first. Reopen the dialog to refresh a changed allowance.

Follow the [client domain walkthrough](WHITE_LABEL.md#connect-a-client-domain) with one authorized, unused subdomain per test client. Check each app’s exact publication before connecting. Verify cross-account denial for both viewing and changing domains. Check the saved address after sign-out and restart. Verify the destination from a fresh browser, then rehearse removal with the owner. Keep the operator login, checkout and identity return URLs unchanged.

To stop new requests from this installation, disable the switch and restart. Existing records and routing are separate. A database restore cannot undo provider changes. If a write timed out or the host stopped mid-request, compare the current provider list and original request with support before releasing an operation or retrying. Never copy a customer key into the browser.

## Acceptance and handoff

Before handing over the builder, use a separate browser profile for each role. Start with [the simulated client walkthrough](EXAMPLES.md#take-a-quiz-from-the-preview-to-a-client). For a hosted installation follow the [agency acceptance checks](WHITE_LABEL.md#acceptance-checks-for-the-host) only within the approved scope. Confirm who provides support before inviting anyone.

When the owner saves a brand, use **Check client sign-in → Copy workspace link**. Open it in a private window without the owner’s session. Confirm the saved identity and help address before inviting the first client. Keep the sign-in page separate from the sample quiz. Only the approved account can proceed.

### Supervise the first paid build

Keep checkout and generation closed unless Overskill and the agency have confirmed access and the client has agreed to the purchase. The client should check the workspace, pack, total and currency before leaving the builder. A checkout redirect cannot confirm payment. Wait for a confirmed receipt and available credits in **Credits & account**. Stop on any mismatch, hold or unexpected charge. Purchase approval alone does not grant permission to run a build.

If a payment is processing, failed or expired, use **Refresh purchase** on the original receipt. Keep old payment links closed. Ask the billing responder to reconcile any unresolved payment before the client tries again. A confirmed payment and permission to start a supervised build are separate checks.

### Review one edit and one publication

An edit can spend credits. Publication can make an app public. Treat them as separate decisions. For a rehearsal, use only the local demo and fictional material. Review the latest saved preview before any decision to publish. If the preview changes, access expires or the service cannot confirm the exact version, stop and ask the host for help. A working preview does not prove that publication is available.

### Reuse a client acquisition template

Use [the template guide](WHITE_LABEL.md#move-a-quiz-between-agency-builders) to import the quiz wording. Choose the audience again. Each creator supplies their own brand and booking page. Test every result. A link to HighLevel or ClickFunnels does not connect accounts or send quiz answers to a CRM.

### Rehearse client access

1. Check that an uninvited account cannot enter. With an active plan, the owner opens **Admin → Creators → Client invitations** and chooses **Invite** for one approved client. This grants sign-in access without sending email. The owner can assign a template now.
2. Choose **Preview invitation** on the active client row. To take the client to a free quiz, select a shared version under **Start with a quiz**. This edits the message only. The normal account and reference checks still apply. After setup the client can choose **Try this quiz** with zero credits. If the list is missing, refresh the roster, find the client on the current page and check the published audience, account state and remaining pilot steps. A refresh clears the selection. Copy a new message if the version changes. For a general invitation, leave **Workspace only** selected. Choose **Copy message**. If copying is blocked, copy the selected text manually. Send the message privately yourself. **Copy workspace link** gives you just the address.
3. Have the client sign in with their verified account and create a workspace. Confirm zero starting credits. Repeat for a second approved client if applicable. Verify that neither can open the other’s drafts, receipts or apps.
4. Check **Preview return message** for a linked account. Confirm the same link and account reopen its saved app after sign-out and a restart, without a second setup. Check that a pause blocks new work and removal ends access. See [client access](WHITE_LABEL.md#invite-or-remove-a-client) and [sign-in troubleshooting](CUSTOMER_AUTH.md#resolve-sign-in-problems).

### Recover a build or edit

**Build failed or Build cancelled.** In a supervised pilot, these messages mean the service accepted the request and the job stopped. Ask the client to keep the app, select **Review credits** and note any holds. Use **Check build status** to read that same job again. Buying another pack will not restart it.

Verify the client through the agency’s usual private support channel. Match their account reference in **Admin → Creators**. Record the app reference, the heading and the approximate time with time zone. Ask support to check the accepted job and its credit activity before discussing another attempt. An accepted job has already used that approval. A hold alone does not establish a final charge or refund.

**For a client.** If the connection drops after you choose **Build app**, **Build from template** or **Send app changes**, keep that tab open. The editor checks once for a saved result. If you see **Check your last build**, choose **Check build receipt**. A confirmed result opens the original project. You can return to the same tab after reloading. If you closed the tab or browser storage is off, sign back in with the original account and check **Your apps**. Don’t repeat the request to see whether it worked.

**For support.** Ask for the account reference, the exact reference and heading on the warning, and the approximate time with time zone. Keep them in a private support channel. Never request the prompt, login links or keys. Verify the original account before discussing an app. A reference cannot verify a person or prove a charge.

### Trace a held operation

If the app remains on hold, stop further writes and contact the agency’s support team. A missing receipt is inconclusive. The host should compare the original account, request and service status before advising the creator. Check the saved app, version, credit balance and daily limits separately. Avoid submitting the same operation again, even if the browser has restarted.

### Help a client after publication fails

If the preview no longer matches the approval, have the client choose **Refresh state**. Confirm the current saved version and review it with the client before approving publication.

**Publication failed** means the service reported a failed request. Ask for its reference and approximate time privately. Verify the client, app and request together. Use **Check request again** to read that same request. Check the previous live version separately before advising the client about any existing link. Keep the original request and ask support to verify the outcome before considering another approval. No additional credit pack is needed to check the result.

### Check a campaign update

Compare the current published version with the new draft. Check the client name, each answer and its destination. A saved edit does not replace an existing publication. After an authorized publication, wait for **Open app** and choose **Copy public link**. This checks the saved release again. If verification fails, choose **Refresh app** and confirm the current version before sharing. Paste the address in a fresh signed-out browser. Check every destination there before sharing the link. Stop traffic if a link leads to the wrong business. Follow [the destination checks](WHITE_LABEL.md#verify-where-leads-arrive).

### Rehearse payment support

Rehearse a confirmed pack and a declined first build separately. Have the client keep the original tab open and copy the idea privately from **Your apps → Keep your app idea** before leaving. With clipboard access off, verify that **Copy app idea** selects the text for manual copying. **Review receipt** must lead back to the original order without showing the idea. After reload, the receipt and attempt status should remain, with no idea to copy. An older host may say **Check your first build** when it cannot confirm a decline. Never infer a refund from a missing app or ask the client to pay again.

Use simulated services. Check a pending payment, a confirmed payment and a reversal. Compare the receipt in **Credits & account** with the available balance. A partial refund may leave a confirmed receipt. Ask the billing contact to verify the original payment and any credit adjustment before confirming the outcome. See [help after a reversal](WHITE_LABEL.md#help-a-client-after-a-payment-reversal).

### Trace a pack request without a receipt

**No purchase record in this backup** means there is no local order to refresh. The backup may predate checkout even when the current balance is positive. Do not ask the client to repeat payment. Collect the account reference, approximate time with time zone and any saved request or receipt reference privately. Ask the billing team to reconcile the original transaction and workspace credits. A balance alone cannot prove which order paid for them.

If an order is listed, choose **Refresh purchase** or check **Previous purchases** in the original workspace. Include the pack and quoted total if available. Never share a checkout URL, card details, password or key. Wait for support to reconcile the first request before paying again.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| Sign-in fails or a client cannot enter | Confirm the exact origin, identity provider, verified email and current invitation. Start a new sign-in after invitation. |
| Workspace setup is pending or access needs review | Use **Check workspace status** on the original account. Follow [interrupted setup recovery](#recover-interrupted-setup). Never create a second account to bypass a hold. |
| An app or balance is missing | Confirm the original account, workspace and access state. A blank balance is unknown. Preserve the installation and contact support before any purchase. |
| The server refuses the disk | Keep traffic closed. Verify the mount, ownership, original settings and application version. Use a separate [recovery volume](#prepare-a-separate-recovery-volume) if necessary. |
| A published result differs from the reviewed draft | Stop sharing the link. Preserve the original app reference, reported version and time for the host. Wait for the service owner to verify what visitors received. |
