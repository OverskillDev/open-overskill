# Open Overskill

An example AI app builder powered by the Overskill partner API. Customize the interface for your agency, integrate it into an existing product, or use it as the starting point for your own branded builder.

[**Run your own copy**](#run-the-customer-demo) · [Try the examples](EXAMPLES.md) · [Operator handbook](WHITE_LABEL.md)

The starter interface, examples, admin console and server adapter are open source under MIT. The full demo runs locally. Overskill manages live generation. Hosted white label requires separate approval.

**For a HighLevel or ClickFunnels agency**, [try the two-client quiz](EXAMPLES.md#take-a-quiz-from-the-preview-to-a-client). Edit one client’s copy, brand your local builder and give one creator access to the template. The demo creates no CRM records or domains. [Review template access](WHITE_LABEL.md#share-agency-templates).

## Try three branded builders

[Start the local server](#run-the-customer-demo) before opening these examples. See how [creator accounts](CUSTOMER_AUTH.md), [credit packs](CUSTOMER_AUTH.md#creator-credit-pack-checkout) and [client access](WHITE_LABEL.md#invite-or-remove-a-client) work.

| Open an example | Try it in your browser |
| --- | --- |
| [Baking school](http://127.0.0.1:3577/?example=academy#examples) | Complete a lesson, then add a weekly bake tracker. |
| [Design agency](http://127.0.0.1:3577/?example=agency#examples) | Approve sample artwork and add a delivery checklist. |
| [Coaching practice](http://127.0.0.1:3577/?example=coaching#examples) | Pick a time and prepare for the session. |

Select the pencil to try your own name. Shared links contain only the original example. The examples use sample data. Running them locally requires no account or payment. [Follow the two-person walkthrough](EXAMPLES.md) to configure a brand, manage access and reopen a saved app on your own installation.

## White label preview

See the [operator handbook](WHITE_LABEL.md) for eligibility, setup, billing, access controls, limits, recovery and support. Follow the [agency walkthrough](EXAMPLES.md#run-an-agency-with-two-clients) to share a quiz with two clients and simulate a [custom domain](WHITE_LABEL.md#connect-a-client-domain). Try `/white-label` to compare plans and `/admin` to customize the builder. Creators can use `/help` without signing in. The [hosting and recovery guide](HOSTED_PILOT.md) covers the separate HTTPS service, invitation list and recovery rehearsal. The hosted program requires approval. Do not purchase Ultra solely for this preview.

### Set up with a coding agent

Open the extracted starter folder and [copy its setup prompt](SETUP_WITH_AN_AGENT.md) to configure a local brand, test two independent clients and verify a saved campaign. The agent needs a terminal and a browser. No paid account is required for the demo.

**Let your agent start here** · [Agent index](llms.txt) · [Agent Skill](skills/open-overskill/SKILL.md) · [Local API](openapi.json) · [MCP configuration](SETUP_WITH_AN_AGENT.md#optional-mcp-server)

Give your agent your public builder name, color and initials. It can preview a local brand with `npm run --silent agent:brand`, save it through Admin when requested, and prove that two fictional clients see separate quizzes. The [agent walkthrough](SETUP_WITH_AN_AGENT.md#save-a-local-brand-with-a-terminal) includes sample JSON and a recovery path. Local setup requires no model key, payment or invitation code.

**Starting on the website?** Enter your builder name and edit your quiz. Optionally open **Customize your brand** to set initials, an assistant name, a sign-in headline and an accent color. Leave the initials blank for the builder icon. Choose a task, select **Copy prompt** and paste it into your coding agent. It will [check your brand and quiz together](SETUP_WITH_AN_AGENT.md#check-a-copied-prompt) before saving anything.

- **Files only** gives you `builder-brand.json` and `campaign.quiz.json` without starting a server. You can review them later in **Admin → Builder → Move a brand between builders → Import both files**.
- **Working demo** saves the brand locally and tests every answer in a private draft. The agent gives you both files and the local Admin link. The unsaved quiz stays in the review tab. In a new tab or browser, open Admin, choose **Explore as Alice** if prompted, then **Templates → Import quiz** and select `campaign.quiz.json`. No client sees the draft.

**Preparing files without a website prompt?** [Prepare your builder brand](SETUP_WITH_AN_AGENT.md#prepare-a-brand-file-without-starting-the-builder) with `npm run --silent agent:brand -- --export` or the read-only MCP tool `prepare_agency_brand`. Ask your agent for a new `builder-brand.json` and a separate quiz file. You can review both together in Admin. No running server or sign-in is needed to prepare them.

Already have a client quiz in mind? [Turn your wording into a quiz file](SETUP_WITH_AN_AGENT.md#prepare-a-quiz-from-your-own-wording) with `npm run --silent agent:quiz` or the MCP tool `prepare_agency_quiz`. Review the draft in Admin before you choose who should see it.

## Run the customer demo

Use **Node 22.23 or newer**. Download or clone the starter revision that includes this README and open its root directory. Start without live service settings. Run the full [checks](#checks) in a clean checkout before setup if you want to verify the package.

```sh
npm ci --include=dev
npm run setup
npm run doctor -- --customer
```

Check for `ready: true`, `demo: true` and `target: "customer"` before running `npm run dev`. Use the exact configured origin. `127.0.0.1` and `localhost` are different origins. The included server scripts bind to loopback. `setup` creates a demo `.env.local` without overwriting an existing file or printing secrets.

**Try the agency workflow first.** Open [One template, two client quizzes](http://127.0.0.1:3577/?example=agency#agency). Expand **Edit this client’s quiz** and change Northwind’s headline. Switch to **Cedar Fitness** to check its copy, then return to **Northwind Design**. Both clients are fictional. Reloading clears preview edits.

Choose **Download offline quiz**. Open `northwind-design-first-appointment.html` in a browser to play it. Nothing gets booked. Keep the original file to import the same quiz into this local demo.

**Using a hosted builder?** Check the hint under **Admin → Templates → Import quiz**. If it mentions offline quizzes, use that same original download. If your installation asks for JSON, choose **Need a JSON file? → Download quiz data (JSON)** in the demo editor for `consultation-first-appointment.quiz.json`. Only the wording carries over. Check each answer and the selected client before sharing.

**Changing the sample name won’t rename your saved builder.** To share the quiz with one client in the [local walkthrough](EXAMPLES.md#take-a-quiz-from-the-preview-to-a-client), follow these steps.

1. Choose **Open agency admin** to open [quiz setup](http://127.0.0.1:3577/admin?example=agency&walkthrough=quiz) in a new tab. Your edits stay in the original tab. Nothing transfers automatically. Choose **Explore as Alice**, then **Load Forma Studio → Save changes** or keep your existing brand.
2. In a separate private browser profile, open [the workspace](http://127.0.0.1:3577/workspace). Choose **Continue as Bob → Create demo workspace**. Find Bob’s full account reference in **Credits & account**.
3. In Alice’s Admin tab, choose **Continue to Templates → Import quiz**. Open the original `northwind-design-first-appointment.html`. In **Review imported quiz**, check the template name and headline. Only the quiz wording carries over. Remove any private details you typed. Choose **Selected creators**, match Bob’s full reference and check only **Bob Demo**. Choose **Publish template**.
4. As Bob, open **Your apps → Refresh templates**. Find **First appointment** under **Campaign templates**. If Alice saved a different name, look for that name. Your saved brand and published templates persist locally.

For an existing copy, read the [upgrade notes](HOSTED_PILOT.md#choose-the-right-upgrade-path) before moving any data.

For a simple personal app, open [the workspace](http://127.0.0.1:3577/workspace).

1. Choose **Continue as Bob → Create demo workspace**. If you already have a workspace, choose **Your apps**. Use a separate browser profile if you are signed in as Alice, the agency administrator.
2. Describe an app, follow its simulated build, and open the preview.
3. Edit the app or choose **Publish demo** to exercise the publication UI.
4. Return to **Your apps**, sign out, and sign in again to reopen the saved app.
5. Sign out and choose **Continue as Cara**. Create her demo workspace if needed. Check that Bob’s app is absent.

The demo saves app records and account bindings in SQLite across sign-out and server restart. Previews use curated examples or a generic template. The demo simulates generation, credits and publication without calling a provider, offering credit packs, charging anyone or publishing a website. Demo customers are available only on loopback.

## What's included

| Route | Purpose |
| --- | --- |
| `/workspace` | Customer onboarding: account → isolated workspace → existing credit packs → build; saved apps, edit, preview, publication state and usage/account |
| `/builder` | Original local operator sandbox for inspecting the single-creator API flow |
| `/examples/minimal` | Small component-composition example |
| `/guide` | Operator/API setup, customer onboarding, original components and adapter |
| `/` | Interactive overview with course, client and coaching examples |

The customer flow has persistent app ownership and server-held credentials. The older operator sandbox keeps credentials and app ownership in process memory; its sessions disappear on restart. Do not use its operator token as customer authentication.

See [CUSTOMER_AUTH.md](CUSTOMER_AUTH.md) for verified sign-in, storage, sessions, and operational limits. See [COMPONENTS.md](COMPONENTS.md) for the original reusable builder components.

## Customize the reference

| Surface | File |
| --- | --- |
| Customer dashboard, account pane, and app editor | `components/workspace/Workspace.tsx` |
| Customer layout, theme treatment, and motion | `components/workspace/workspace.module.css` |
| Shared theme and original builder styles | `app/globals.css` |
| Shared brand name, original studio label, page metadata and public docs link | `lib/builder-config.ts` |
| Original operator fixture and starter prompts | `lib/creator-context.ts` |
| Shared preview component | `components/builder/PreviewPanel.tsx` |
| Verified customer identity and sessions | `lib/customer-auth.ts` |
| Persistent customer/app storage | `lib/customer-store.ts` |
| Customer-scoped application operations | `lib/customer-workspace.ts` |
| Customer purchase transport journal and reconciliation | `lib/customer-purchases.ts` |
| Server-to-server Overskill API adapter | `lib/overskill.ts` |

Edit `builderConfig` in `lib/builder-config.ts` to set one installation's public `name`, original sandbox `studioName` label, `tagline`, metadata `description` and header `docsUrl`. These are the static defaults. Rebuild after source changes. Saved settings in `/admin` override the workspace name, accent, initials, headline, assistant label, guidance and help email at runtime. One installation serves one operator.

These settings are public, so never add credentials or private commercial terms. A custom name may appear in app attribution as a display name; it does not change the server's partner slug, customer identity, creator workspace, API destination or payer. Managed **Powered by Overskill** attribution and its `overskillLinks` remain separate from the operator's brand and documentation link. Replace fictional content with authorized customer data before offering a real service.

## Identity, apps, and billing

```text
Customer browser
    → your authenticated Node server
        → that customer's isolated Overskill workspace
            → managed generation, deployment, and credit services
```

Live customer sign-in uses OpenID Connect Authorization Code flow with PKCE. A trusted issuer and subject identify the customer; matching email addresses never merge accounts. Each customer gets an immutable external creator ID. The server holds the partner key for provisioning and an encrypted creator key for that customer's app operations. The browser cannot choose another customer, payer, or backend workspace.

**Stage one starts new live creator workspaces with zero free credits and uses existing Overskill packs.** The customer journey is account → isolated workspace → credits → build. Creating a workspace does not buy a pack. Each customer's builds use that customer's Overskill workspace balance; existing balances are preserved, and a customer with available credits can continue without another purchase. The live adapter reads that creator's effective canonical offers and can request checkout through the gated `creator-credit-packs-v1` core contract. The customer selects only an existing pack; the server determines the creator, offer and idempotency key. The UI presents an explicit Whop checkout link and reads purchase status from Overskill. It does not infer payment from a checkout return or add credits optimistically.

The starter saves a durable purchase intent before its one checkout dispatch. This is a transport journal for recovery and status display, **not a credit ledger**: Overskill remains responsible for payment fulfillment, refunds and available balance. An uncertain result is recovered through authenticated status reads using the saved core purchase ID or idempotency key. Failed status reads preserve the last confirmed facts, hide checkout links and block another purchase until a successful refresh. The starter adds no shared operator wallet, operator-controlled packs, merchant enrollment flow or affiliate commission system. Customers do not supply model API keys.

Whop checkout links can be reused. Preventing duplicate checkout creation in this app is not a guarantee of only one payment through a link. Unknown or abandoned purchases need manual reconciliation; there is no automatic cancellation, expiration recovery or blind retry. See [CUSTOMER_AUTH.md](CUSTOMER_AUTH.md#creator-credit-pack-checkout) for the contract and operational boundaries.

Agency administrators can [start with a booking or funnel quiz and transfer it between builders](WHITE_LABEL.md#move-a-quiz-between-agency-builders). Each imported quiz starts as a draft. The administrator chooses its new audience before publishing. Client accounts, links, billing and application records stay with the original workspace.

Clients can check their own pack balance. Open **Credits & account**. If you see **Usage and billing details**, expand it. Under **Creator workspace credits**, choose **Refresh usage and credits**. The creator usage API reports generation credits spent over the last 30 days, the current spendable balance, pending holds and the balance after holds. The client can still check these figures with a current creator key during an agency plan lapse. A request count can include work in progress. Gross generation usage excludes refunds and other charges. The pack view omits merchant balances and automatic billing settings. On older servers, a missing endpoint (404) allows a partial balance without usage or holds. An access refusal never triggers that fallback.

Balances and recorded gross usage are observations, not invoices, spending caps, or proof of an isolated provider wallet. Before creating app state or dispatching a build, the customer server blocks a zero/negative balance, credits fully reserved for other work, or unknown funding information. The UI distinguishes **add credits**, **refresh after work finishes**, and **balance unavailable**; an unavailable reading never becomes zero. A positive balance is not a promise that a particular build will be admitted. Core remains responsible for every spending decision and existing workspace billing settings.

## Live readiness

The local demo is usable now. A hosted paid pilot still depends on the following integration work and acceptance evidence:

| Area | Implemented in the reference | Remaining for a hosted pilot |
| --- | --- | --- |
| Identity and saved apps | OIDC adapter, encrypted server credentials, SQLite ownership, durable operation locks | Configure and verify a real identity provider, persistent host, backups, rate limits, monitoring, and recovery procedure |
| Creator provisioning | Stable external identity, compare-and-swap key recovery contract, and paid API onboarding-profile checks before creation | Deploy and verify the compatible core contract and configure the authenticated partner for `api_creator_paid_v1` |
| Usage and credits | Creator-scoped reads; zero, reserved or unknown funding stops new generation before app writes | Deploy and verify the core gross-usage/current-balance contract, zero-free-credit onboarding and the pilot's spending limits |
| Existing packs | Gated creator-bound offers, durable checkout intent, read-by-key recovery, purchase/refund status and explicit Whop link | Deploy and review the exact compatible core contract and its stable creator-identity dependency; keep the core feature gate OFF until configured real purchase, fulfillment and refund acceptance passes |
| Publication | Preflight compatibility check, tracked request receipt and exact-deployment status read | Deploy and verify compatible core support and a real production deployment; a request or an old app URL is not publication proof |

Live provisioning requires `GET /api/v1/partner/creators/capabilities` to report `creator_identity.version: 1`, `creator_identity.key_recovery: "compare_and_swap"` and exactly `creator_identity.onboarding_profile: "api_creator_paid_v1"`. A missing or incompatible value blocks creation. The starter sends `expected_onboarding_profile: "api_creator_paid_v1"` with its provisioning request so core can reject a configuration mismatch before creating a workspace. This is an assertion of the authenticated partner's existing configuration, **not a way for the browser or starter to select or change billing policy**. See [CUSTOMER_AUTH.md](CUSTOMER_AUTH.md#core-api-and-billing-requirements) for the complete contract.

The core creator-pack feature gate defaults to OFF. The starter exposes checkout only when the reviewed backend explicitly advertises the exact supported version as available for that creator. Neither a generic catalog endpoint nor an older checkout route is a fallback.

Do not infer production readiness from a successful local demo, fixture checkout, unit test, sign-in or catalog read. Live calls can create workspaces, start real checkout sessions, consume credits and request deployments. Live provisioning can also invoke core account-setup jobs. Confirm the approved customer, spending policy and relevant backend support before enabling live writes. A real end-to-end payment and refund acceptance run remains required; fixture status changes are not payment evidence.

Each creator funds their own workspace. The installation label identifies the agency on generated apps. It cannot change who pays or who receives the credits.

## Configuration

Start from [.env.example](.env.example). All API keys, encryption material, client secrets, and operator tokens stay server-side. Customer identity configuration is described in [CUSTOMER_AUTH.md](CUSTOMER_AUTH.md).

For a live customer adapter, configure the canonical application origin, trusted OIDC issuer/client, stable encryption key, persistent data directory, and approved Overskill partner access. The shared API adapter also requires explicit `OVERSKILL_LIVE_ENABLED=1` and a server-side operator token of at least 32 characters. That compatibility setting does not make the operator token a customer credential.

For the original `/builder` operator sandbox, additionally set `OPEN_OVERSKILL_CREATOR_EMAIL` and a durable `OVERSKILL_CREATOR_ID`. In `/workspace`, both the verified email and immutable creator ID come from the authenticated customer record instead; do not put a shared creator ID into browser requests.

Use `npm run doctor -- --customer` for `/workspace`. It checks configuration shape with the runtime's origin, OIDC and encryption rules, the Node/SQLite runtime requirement, and existing storage permissions without opening a database, contacting providers, creating files, or printing configuration values. Live customer readiness requires an explicit API base and application origin, OIDC issuer/client ID, a canonical 32-byte base64 encryption key, and an existing private writable absolute data directory; hosted HTTPS origins also require explicit opt-in, the numeric operator workspace ID and designated administrator subject. It does not require the operator creator email/ID fixtures.

`npm run doctor -- --customer --production` selects production environment-file precedence. A passing report cannot prove provider registration, credentials/scopes, real sign-in, persistent-volume durability, backups, deployed core support, approved funding/caps or checkout acceptance. Without `--customer`, `doctor` retains the original operator checks. Neither mode certifies a production release.

## Hosting and data boundaries

The customer backend targets **one Node process with persistent disk**. It uses `node:sqlite`, which is experimental in Node 22. It is not an edge-worker or ephemeral-filesystem deployment. Several instances require a shared transactional store that preserves identity, ownership, locking, and credential protections.

Customer state defaults to `.data/`, with separate demo and live databases. Creator keys and pending OIDC secrets are encrypted; profiles, prompts, transcripts and purchase journal entries still require protected disk and backups. Never publish databases, environment files, encryption keys, backups, private briefs, or old Git history with a source release.

Public customer sign-in requires an explicitly configured HTTPS origin and reverse proxy. The original operator routes remain loopback-only. Incoming webhook routes remain disabled. The builder polls authenticated status endpoints.

Embedded previews require an approved HTTPS origin. Anyone with a standard hosted preview link may be able to open it. For [private drafts of static apps](HOSTED_PILOT.md#private-drafts-for-static-apps), sign in as the creator, open the latest completed build and choose **View private draft**. A copied link alone does not grant access. After an edit, reopen the latest draft from the project. Share only the confirmed public URL after publishing.

**If a build response gets lost**, keep the same tab and signed-in account open. The editor checks the original request once. Choose **Check build receipt** to check again. The builder never sends another prompt during those checks. If the reference stays unresolved, share the reference and approximate time privately with support. Opening another app won’t resolve the request.

The tab saves only an opaque reference and, for edits, the local app ID under the signed-in customer’s ID in session storage. Where tab storage is unavailable, reloading removes the local reminder. Check **Your apps** and ask support to confirm the outcome before sending anything again. The server keeps its own record on the persistent volume. See [the recovery drill](HOSTED_PILOT.md#recover-a-build-or-edit).

Ambiguous build or publication submissions remain held for reconciliation. Restarting the server does not clear those locks or justify repeating a potentially accepted operation. The UI labels unresolved app submissions **Needs review** and does not automatically retry writes. Purchase intent state also persists across restart; pending or uncertain checkout requests prevent another checkout and offer read-only status refresh. Automatic purchase checks stop after two minutes; manual refresh remains available.

## Checks

Use a separate clean checkout, or run these checks **before** `npm run setup`. The hosted tests refuse to start if they find a local environment file. Keep any configured installation and its data intact. Use a POSIX shell, Node.js 22.23 or later, npm and OpenSSL with `-addext` support. Keep live credentials out of the test environment.

```sh
npm ci --include=dev
npm run typecheck
npm test
npm run build
npx playwright install chromium webkit
npm run test:e2e
```

Tests use local fixtures and temporary stores. Customer tests cover identity verification, session boundaries, restart persistence, customer isolation, encrypted credentials, pending-operation locks, app-state concurrency and purchase-intent recovery. Browser fixture acceptance also exercises catalog selection, checkout status, simulated completion/refund balance reads and recovery after a lost checkout response, without following a real Whop checkout link. These checks are not evidence of real identity-provider onboarding, paid generation, payment settlement or public deployment. Exercise the configured customer journey in a browser as well.

## License and service boundary

The original starter code and documentation use the [MIT license](LICENSE). Third-party dependencies retain their own [licenses and notices](THIRD_PARTY_NOTICES.md).

API access, hosted generation pipelines, credits and other managed Overskill services are separate from the source license. Brand and trademark permissions are separate as well. The MIT release does not provide access to private core code or imply that the hosted paid service has launched.
