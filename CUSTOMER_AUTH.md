# Customer authentication and durable workspaces

The `/workspace` reference is the primary customer flow: **account → isolated workspace → credits → build**. Customers verify their account, create a workspace, fund it with an existing credit pack when needed, then create or reopen apps, edit, preview and request publication. Stage-one live onboarding starts new creator workspaces with zero free credits. Existing balances stay intact; customers with available credits do not have to buy another pack. Its accounts are separate from the older `/builder` operator sandbox. The customer APIs run on Node, persist identity, app metadata and purchase transport records to SQLite, and retain each creator key on the server. They do not create another credit ledger.

## Local demonstration

Use Node 22.23 or newer. Node's `node:sqlite` is experimental on Node 22; this reference deliberately targets one instance with persistent local disk, not an edge worker or ephemeral serverless filesystem.

Set `OVERSKILL_MOCK=1` and open the configured loopback origin (default `http://127.0.0.1:3577`). Alice is the fictional operator. Bob and Cara are independent demo clients. Their customer IDs and app lists persist across sign-out and server restart. The demo never creates real provider accounts or calls an identity provider. Their example.invalid email addresses are unverified and must stay in the demo.

Demo mode is unavailable on a public host. Switching into live mode uses a separate database and cannot turn a simulated session into a live session.

The demo balance is illustrative and does not fund generation. Demo mode offers no credit-pack catalog, prices or purchases. **Publish demo** saves local publication state and opens an authenticated local preview; it does not create a public website. The original `/builder` simulator still uses process-local state, so its restart behavior differs from `/workspace`.

## Configuring verified sign-in

The live adapter uses standard OpenID Connect Authorization Code flow with PKCE. Configure an identity provider separately and register this exact callback:

```text
https://your-builder.example/api/customer/callback
```

Configure these server-only variables:

| Variable | Purpose |
| --- | --- |
| `OVERSKILL_MOCK=0` | Select live identity storage. This alone does not authorize generation or charges. |
| `OPEN_OVERSKILL_ORIGIN` | Exact application origin; no path, query or credentials. |
| `OPEN_OVERSKILL_HOSTED=1` | Explicit opt-in for a non-loopback HTTPS origin. |
| `OPEN_OVERSKILL_CREATOR_SUBJECTS` | Hosted only. Use one or two [named client entries](#invite-the-first-agency-clients) for ordinary managed invitations and exactly two for a supervised pilot. Each needs a distinct approved OIDC subject. Keep the administrator separate. |
| `OPEN_OVERSKILL_OIDC_ISSUER` | Exact trusted HTTPS OIDC issuer, matching the provider's issuer metadata. |
| `OPEN_OVERSKILL_OIDC_CLIENT_ID` | Registered OIDC application ID. |
| `OPEN_OVERSKILL_OIDC_CLIENT_SECRET` | Client secret when required; the default client authentication uses client_secret_post. |
| `OPEN_OVERSKILL_ENCRYPTION_KEY` | A stable, securely generated 32-byte key encoded as base64. Required for live storage. |
| `OPEN_OVERSKILL_DATA_DIR` | Absolute directory on persistent private disk, mode 0700. Defaults to `.data` in the project directory. |

The identity provider must issue an ID token containing `sub`, `email`, and `email_verified: true`. The OIDC library verifies issuer, audience, expiry, nonce and signature. Identity is keyed by **trusted issuer plus subject**. Email is profile data; accounts are never merged or relinked because their emails match. An immutable random `externalCreatorId` maps that customer to the partner API.

### Invite the first agency clients

In the hosted pilot, the provider verifies identity and the builder checks a separate invitation list. For a new installation the host defines which clients the owner may invite. The agency owner chooses when to give or remove access. The code for the marketing preview opens only that preview.

1. **Enroll with the agency.** Use the provider’s private enrollment process for one administrator and each approved client. Have everyone verify their email. The administrator needs a separate creator account to build apps. Use fresh approved client identities for the pilot. An existing Overskill email cannot transfer a workspace.
2. **Confirm the exact accounts before the host sets the list.** Have the provider administrator obtain each person’s subject (`sub`) for this specific OIDC application from a trusted directory or verified sign-in. The same person can have different subjects in different applications. If the provider assigns subjects at first login, arrange that login privately with the provider administrator first. Never infer a subject from an email or ask a client to forward a token, callback link or password. Keep identifiers and account references out of agent chats and tools.
3. **Have the host set up the client list before initialization.** In private runtime settings put the administrator’s subject in `OPEN_OVERSKILL_ADMIN_SUBJECT`. Replace the fictional entries below in `OPEN_OVERSKILL_CREATOR_SUBJECTS`. An ordinary managed installation can start with one or two clients. A supervised pilot requires both clients and a designated buyer, even if the owner invites only one client today. Use unique business labels of at most 64 characters. They appear in Admin and Activity. Leave out private identifiers, personal details and credentials.

   ```json
   [
     {"subject":"northwind-subject","label":"Northwind Design"},
     {"subject":"cedar-subject","label":"Cedar Fitness"}
   ]
   ```

4. **Check that access starts closed.** Follow the [hosting instructions](HOSTED_PILOT.md#first-installation-only). Sign in at `/admin` as the designated owner on your agency’s HTTPS domain. Check your saved brand and support email in a signed-out window. In **Creators → Client invitations**, confirm the right businesses appear as **Not invited**.
5. **Grant access.** With an active plan, choose **Invite** beside one business. This lets its approved account sign in. It sends no email. You can [assign a quiz](WHITE_LABEL.md#share-agency-templates) before sending the message. Removing the invitation or restoring a backup before first sign-in cancels that selection.
6. **Send the invitation privately.** On that client’s active row, choose **Preview invitation → Copy message**. If the browser blocks copying, copy the selected text manually. For just the address, choose **Copy workspace link**. Send it yourself to the approved client. Everyone uses the same `/workspace` address. Forwarding it grants no access.
7. **Verify the client.** Ask the client to start a fresh sign-in with **Continue securely** and their verified account. A sign-in begun before the invitation will fail. Choose **Refresh creators**. **Awaiting first sign-in** changes to **Sign-in allowed** once the account is linked. A paused client can still sign in to review saved work. Have the client choose **Copy reference** on the setup screen and match it privately with the full reference in Creators. The client separately chooses **Create workspace** and starts with zero credits. Invite the second client only when ready.

**Returning clients.** The same workspace link may take someone directly to an open session. Have them choose **Check account** under their name to verify the email without leaving the editor. If two people share a display name, compare their full references privately. If the account is wrong, stop before any changes or payment. Sign out and open the link in a private window with the invited account. Signing out can discard unsent text.

#### When access changes

- **Temporary hold.** Pause an existing creator to block new purchases, builds and publishing while keeping sign-in and review available. **Resume** lifts a pause. It cannot restore a removed invitation.
- **End access.** In **Client invitations**, select **Remove access** and confirm. Check **Activity** and verify that an old browser and a fresh sign-in both lose access. The other client keeps working. Previously downloaded or displayed content cannot be recalled. Apps, credits and public sites stay in place, and an accepted build or checkout may still finish. Handle unpublishing, domains, integrations and billing exceptions separately.
- **Open tabs.** A signed-in live workspace requests `GET /api/workspace?view=session` every 15 seconds while its timers run, when it becomes visible and on page restoration. The builder checks the cookie, invitation and expected customer locally. It returns no account data and never refreshes the session lifetime. A confirmed end or account change replaces the old page to clear the preview, receipt and any checkout reference in the original page data. An interrupted check preserves unsent edits and retries on the next interval. This is a screen update. Server access checks apply to each request independently. Background throttling, offline devices and suspended tabs can delay screen updates. A standalone preview address and previously delivered material remain separate.
- **Welcome someone back.** If access was removed, verify the original account is still approved and choose **Reinvite**. For a linked account, use **Preview return message → Copy message** and send it privately. The same link and verified account reopen existing work without a second setup. Old sessions and pending sign-ins stay invalid. Any separate pause stays in effect.
- **Plan pending or unreachable.** A signed-in owner can still remove access from the status page in Admin. Only active invitations are shown there. A confirmed active plan is required to grant access or make other changes. If the owner cannot sign in, restrict access at the identity provider and have the host take the service offline until existing sessions can be revoked.
- **Ordinary managed installation.** Only the host can change the approved list. To add a second client, keep the first entry intact and [restart on the existing volume](HOSTED_PILOT.md#each-start-and-restart). Replacing a subject withdraws that invitation. The new account needs its own invitation and cannot inherit the previous workspace.
- **Supervised pilot.** Initialization fixes both client subjects and the buyer on the volume. Changing any of them blocks startup. For an access change, use **Admin → Creators → Client invitations → Remove access** or **Reinvite**. If a subject or buyer must change, keep the original volume and settings and ask the host and support to review a migration.
- **Business labels and restores.** In either managed mode, correcting a label invalidates that invitation on restart. Verify the original account and invite it again. Renaming a business cannot transfer ownership. Never reuse someone else’s identity. Keep the issuer, client ID, administrator, encryption key, origin and operator workspace unchanged. A [prepared restore](HOSTED_PILOT.md#before-reopening) closes all managed invitations. Reconcile the records before inviting anyone back.

**Existing direct-access installations.** A list of subject strings such as `["client-a","client-b"]` grants those verified accounts direct admission. This format has no owner invitation step. Keep the original format for those volumes. Never mix the formats, switch a running installation between them or initialize another database to fix access. Have the host plan a migration separately.

### Resolve sign-in problems

| What you see | What to do |
| --- | --- |
| The account isn't on the guest list | Check the agency's address and the account selected by the sign-in provider. If your browser keeps choosing a different account, sign out at the provider or use a fresh browser profile. Start again from the agency's workspace link. Signing out of the builder can leave the provider session active. |
| Verify your email | Complete verification with the sign-in provider. Return to the agency workspace and choose **Continue securely** with that account. If already verified, have the host confirm the provider returns a verified email for this application. |
| Start a fresh sign-in | Use the latest link in the same browser tab. Finish within ten minutes. Opening an old callback in another tab cannot complete a new login. |
| Sign-in didn’t finish | Try **Continue securely** once. Contact the agency if it persists. The host can check the issuer, exact callback and provider availability. Keep credentials, callback URLs and verification codes out of support tickets. |
| Workspace setup needs support | Choose **Copy reference** and **Contact support**. Share the reference privately with the agency. Keep the same account. [Check the setup message](WHITE_LABEL.md#help-a-client-finish-workspace-setup) before taking further action. |
| Returning from checkout | Use the account that started the purchase. Check the [original receipt and balance](WHITE_LABEL.md#review-activity-or-find-an-earlier-payment) before paying again. If another account is selected, stop and contact the agency. |
| The provider accepts the client but they cannot enter | Check the agency address, exact issuer and application-specific subject with the host. Confirm the owner has selected **Invite**. Start a fresh sign-in, then refresh **Creators**. An approved list entry is separate from a signed-in account. |
| A client leaves the agency | Use **Remove access** and restrict provider access. On a direct-access installation have the host remove the subject and restart. If removing the last approved identity, take the service offline. Never replace it with a placeholder. |

In a browser, these sign-in failures return to a fixed workspace screen. A failed attempt linked to checkout carries only an empty return marker. If the attempt has expired, the same tab can also remember that checkout was in progress. This reminder holds checkout and contains no receipt or identity. It cannot prove a payment or follow the buyer to a different device. API callers still receive an error status. Neither path creates a session on failure.

A client can check credits without losing an unsent edit in this tab. The draft stays in memory for that app and clears on sign-out or reload. A changed offer requires a fresh click after the client sees the updated total. For a pending or uncertain payment, check the original receipt.

Before accepting a hosted installation, test verification, an invited account, rejection of a verified but uninvited account and revocation of an existing session. Verify workspace provisioning, checkout and a funded build separately. The automated protocol fixtures alone cannot certify a deployed provider.

### Read-only configuration check

For a hosted builder, the customer diagnostic runs the same configuration validator as the launcher. **Managed invitations** means a named client needs an invitation from the owner. **Direct access** means an existing installation admits the listed subjects immediately after verified sign-in. The diagnostic reports the mode without printing identities. A hosted configuration cannot use local simulated identities. The launcher requires the agreed public operator label in `OVERSKILL_PARTNER_SLUG`. An invalid label blocks startup. A different valid label cannot open the original database. Restore the original setting before restarting.

Run `npm run doctor -- --customer` for the customer workspace, or `npm run doctor -- --customer --production` to use production environment-file precedence. This mode uses the runtime's pure origin, OIDC and encryption validators, checks the Node/SQLite runtime requirement, and inspects existing directory/database metadata as the current OS user. It does not open SQLite, contact an identity provider or core API, write files, create directories, change permissions or print configuration values.

In live mode, this diagnostic requires an explicit `OVERSKILL_API_BASE`, `OPEN_OVERSKILL_ORIGIN` and `OPEN_OVERSKILL_DATA_DIR`, plus the live API settings and identity/encryption settings above. The data directory must already exist, be private and writable, and use an absolute path; the directory and any existing database must not be symlinks. This is deliberately stricter than the runtime's default data path. An absent default demo directory is allowed and left absent. Legacy `OPEN_OVERSKILL_CREATOR_EMAIL` and `OVERSKILL_CREATOR_ID` are not customer requirements; omit `--customer` to check the original operator sandbox instead.

Passing means the inspected local configuration is shaped correctly. It does not prove issuer ownership, provider registration/callback/scopes, client-secret requirements, real sign-in, encryption-key entropy or recovery, durable volumes/backups, database integrity, deployed core capabilities, approved customers, spending caps or paid acceptance. Complete those operational checks separately before enabling real operations.

## Core API and billing requirements

**Checking the prior publication.** Use `GET /api/workspace/apps/{id}/domains?previousFor={jobId}` with the local app ID and current completed draft’s job ID. The builder uses its saved publication reference and the creator’s credentials to verify the previous release. This read cannot accept a deployment ID, publish a draft or modify the domains. It returns a separate URL and the list of domain summaries. An empty list means no domains. A null list means domain checks are disabled or, when `domainsUnavailable` is true, the domain service could not confirm the list. Discard the result on a failed check, sign-out, account switch or revision change. Never treat this URL as proof that the draft was published.

The shared API adapter needs approved server-side partner credentials, `OVERSKILL_LIVE_ENABLED=1`, and a server-side `OPEN_OVERSKILL_OPERATOR_TOKEN` of at least 32 characters. This token is a compatibility requirement of the shared live guard; customer authentication uses the OIDC session. `/workspace` gets the verified email and immutable creator ID from its authenticated record, so the original operator fixture variables do not select its customer or payer.

Before creating a live creator workspace, the adapter reads `GET /api/v1/partner/creators/capabilities`. It requires these exact fields:

```json
{
  "creator_identity": {
    "version": 1,
    "key_recovery": "compare_and_swap",
    "onboarding_profile": "api_creator_paid_v1"
  }
}
```

Stable identity and compare-and-swap key recovery remain required alongside the onboarding profile. A missing, failed or incompatible capability response blocks provisioning before any creation request. The authenticated partner must already be configured by core for `api_creator_paid_v1`; no customer input, sign-in or starter environment setting grants that configuration.

Only two explicit capacity refusals on the setup POST let the customer retry. A `403 creator_limit_reached` requires the administrator to confirm capacity. A `429 creator_rate_limited` means wait one minute. The server recognizes only the matching status and error code in an error-only response with an optional text message. Both checks happen before any new workspace is created. The server releases only that empty setup claim. The same verified creator must choose **Create workspace** again. A status check, reload or sign-in never repeats the request. Other refusals, conflicting data, lost responses and existing holds still require review.

**When setup needs support.** An exact HTTP 409 `creator_account_link_required` with only an error code and an optional text message means Core refused to create a binding. The builder records a generic failed setup. It does not store the reason, expose the upstream message, allow another creation request or offer key recovery. A different or contradictory 409 stays on the interrupted setup path. Earlier holds retain their original status. A failed lookup needs support. Never infer ownership from an email address or reset a record to repeat signup.

**If access changes during setup.** The starter checks the original sign-in, verified identity and client access again after the capability read, immediately before requesting the workspace. Removing and reinviting a client ends the previous session. Ask the client to sign in again. If the read failed before any workspace request, the client can retry after the host resolves the issue. Once a request has been sent, removing access cannot cancel it. If its result is unknown, keep the setup on hold and reconcile the original account before any new attempt.

The provisioning request to `POST /api/v1/partner/teams` carries `expected_onboarding_profile: "api_creator_paid_v1"` alongside the server-derived verified email and immutable external creator ID. This field is an **assertion, not a policy selector**. Core must compare it with the authenticated partner's current configuration under the provisioning lock and reject a mismatch before creation. The earlier capability read alone is not sufficient if configuration changes before the POST.

This onboarding contract starts new live creator workspaces with zero free credits; it must not reset, transfer or replace an existing customer's balance. Workspace creation itself does not purchase a pack. Core support for stable identity, this onboarding profile and the gross-usage/current-balance meter must be deployed and verified for the intended pilot. A local capability fixture does not establish live support.

Each customer's app operations use that customer's creator key and Overskill Team. Generation debits that workspace under existing core billing settings. The reference supports existing-pack checkout and purchase-status reconciliation through the gated creator-bound core contract described below. Payment fulfillment, refund handling and balance accounting remain in Overskill's existing core services. The reference does not automatically enroll merchants, create affiliate arrangements or move usage to the operator's wallet.

### Funding before a build

The customer UI and server use the same funding classification. Before saving app state or dispatching generation, the server checks the authenticated creator's current credit snapshot:

| Observed funding | Customer behavior | Generation response |
| --- | --- | --- |
| Known zero or negative balance | Offer the existing canonical Overskill packs | `402 credits_required`; no build requested |
| Positive balance fully reserved for other work | Refresh after that work changes state; do not assume a new purchase is needed | `409 credits_reserved`; no build requested |
| Unavailable balance or unknown available-after-holds metric | Show unavailable and refresh; never display it as zero | `503 credits_unavailable`; no build requested |
| Positive available balance, or a positive supported legacy balance | Continue to the builder without another purchase | Core still decides whether each specific build can be admitted |

The legacy balance is partial and does not report pending holds. A ready UI state is not a quote, sufficient-funds guarantee, spending cap or substitute for core's billing enforcement. A reservation may ultimately be consumed; its completion does not guarantee that credits will become available. Existing billing settings continue to apply. The local demo's fictional balance is clearly labeled and never funds real work.

Publication remains a separate compatibility and acceptance gate. The customer adapter requires the `request-v1` deployment-tracking capability before dispatch, records the tracked deployment ID and must see that exact deployment reported as deployed in production, with a production URL, before it says **Published**. Deploy and verify that compatible contract against core before enabling a hosted pilot; sign-in or a prior production URL cannot substitute for it.

## Editing the version a client reviewed

For a new app, omit both `appId` and `expectedJobId` from `POST /api/workspace/generate`. For an edit, send the saved local `appId` and the `expectedJobId` from the preview the client saw. This applies to text edits and campaign forms. Keep these values together. Never fetch a newer job ID just to retry a failed edit.

An older text edit receives `409 workspace_changed`. A campaign form receives `409 stale_campaign`. The server checks the client’s saved revision before reading credits and checks the snapshot again when reserving the edit. A rejected stale edit never reaches generation. Keep the client's text in the editor, refresh the app, and let the client review the result and decide whether to submit a new request. A lost response requires receipt recovery instead.

An explicit version conflict lets the editor compare changes in memory. For an existing app, **Refresh app** checks the same app, a newer completed job and the same template version. For a saved quiz, **Refresh workspace** reads the current library and resumes the current saved revision under the signed-in creator. Both start from the latest saved values. Only edits the creator selects return to the form. A custom button and its destination stay together. Closing the editor or reloading the page loses unsent edits. Comparison never resumes an uncertain write.

Ship the workspace UI with its server. After an upgrade, clients with the old UI open should copy unsent text before reloading that tab.

## Agency limits and access

The signed-in customer can read `GET /api/workspace?view=limits` for a snapshot of their own `limits`. The server uses the session identity and ignores any supplied account ID. The response contains `apps`, `appLimit`, `builds`, `dailyLimit`, `paused` and `resetsAt` (next midnight UTC). The full workspace and accepted `POST /api/workspace/generate` responses also include limits. A refresh of the counts alone requires no provider call.

Defaults are 100 saved apps and 50 daily requests per creator even before saving settings. Each new app or edit reserves a request in the same local transaction as the pending app and write lock. A definitive refusal restores the prior app or removes the pending new app and releases the reservation for its original UTC day. An uncertain result stays reserved for reconciliation. The server checks limits on submission even for a stale tab. Credit balances and payments stay with the creator’s Overskill workspace. Request counts cannot determine model usage, credit debits or cost.

## Creator credit-pack checkout

The core creator-pack feature gate defaults to OFF. Checkout requires the reviewed `creator-credit-packs-v1` contract, its stable creator-identity dependency, approved partner configuration and an existing authenticated creator workspace. A live host must also meet the identity, gross-usage/current-balance and operational acceptance requirements above. Local fixtures do not establish that any of those backend capabilities are deployed or enabled.

The server adapter uses these creator-authenticated core endpoints:

| Method and path | Purpose |
| --- | --- |
| `GET /api/v1/creator_credit_pack_checkouts/capabilities` | Require the exact contract version and `available: true`; read the creator's effective canonical offers |
| `POST /api/v1/creator_credit_pack_checkouts` | Submit an existing `pack_id` with the server's durable `Idempotency-Key` |
| `GET /api/v1/creator_credit_pack_checkouts/by_key/:key` | Recover the existing purchase when a checkout response was lost |
| `GET /api/v1/creator_credit_pack_checkouts/:id` | Read the known purchase's authoritative status |

Read `GET /api/workspace/purchases` before displaying a buy action. Send `{ packId, priceCents, credits, previousPurchaseId }` to `POST /api/workspace/purchases`. Both quote fields are required and must match the current offer. Use the latest local `purchase.id` as `previousPurchaseId`, or explicit `null` if the GET returned no purchase. Do not substitute the provider reference, a return parameter or another client’s ID. On `409 purchase_changed`, read the latest order and balance, show them to the buyer and wait for a fresh choice. Never resubmit automatically. Older browser sessions should reload after an upgrade.

On `409 quote_changed`, remove the old price and checkout link. A change detected before submission creates no local order. If the final price check in Core rejects the request, the local history shows a rejected attempt. Read purchases and packs again. Show the new credit amount and price, then wait for the buyer to choose again. In a supervised installation an attempt sent to Core uses the approval even if checkout never opened. Contact support with the request reference. A missing response or conflicting receipt needs reconciliation before any new attempt.

The browser supplies only a comparison value for the previous order. The client cannot set the price, quantity, payer, redirect URL or idempotency key. The server first checks the creator-scoped capability and offer, saves a customer-owned intent and random key, and only then dispatches the checkout request once. `GET /api/workspace/purchases` reads that customer's latest local intent and refreshes it from core by saved purchase ID or key. It does not create or repeat checkout. Before dispatch, the local workspace binding must match the signed-in creator and provisioned team. The service can omit the team number from a receipt. If supplied, it must match that same team on both the initial response and later reads. A conflicting response cannot supply a payment link or mark the purchase complete. Resolve the existing request with support.

The signed-in client can list up to five earlier settled receipts at a time with `GET /api/workspace/purchases?view=history`. The optional `before` cursor is the previous page’s last local order ID. To refresh one row use `?view=history&id=<local-order-id>`. The server requires that earlier local order to belong to the current user and uses its saved Core reference. The list contains last-known statuses. The single refresh validates the stored quote and identity, checks access again after the upstream call and preserves known facts on failure. Neither path returns a checkout link, idempotency key or provider metadata. The default latest-order read and the checkout return stay separate.

`GET /api/workspace?view=activity` returns this account’s daily request counts for the current UTC date and the previous 29 dates, their sum and the number of dates with positive counts. It reads the same local reservations that enforce daily limits, including pending edits. No billing call, prompt or other customer data is required. Use the separate credit service for monetary and usage questions.

The local intent table is a **durable transport journal**. Overskill owns the ledger. It tracks request identity and last observed purchase state so sign-out, lost responses and restart do not cause blind retries. A pending or uncertain intent holds further checkout creation. A definite pre-submission rejection can be shown as rejected. Unknown outcomes, failed or expired payments, and abandoned checkouts require manual reconciliation; there is no automatic cancellation or operator recovery screen. Preserve the journal and reconcile with core before releasing a held intent.

The UI presents only an explicit HTTPS `whop.com` checkout link. It does not open checkout automatically or treat a `purchase_id` return query as a purchase selector, proof of payment or permission to grant credits. The return opens the account pane. A signed-out buyer can carry a validated receipt reference through a single sign-in attempt. It stays in the encrypted local store during sign-in and never goes to the identity provider. The callback always returns to the configured workspace. The starter compares the reference to the signed-in customer’s latest receipt from the server. An invalid, duplicate, older or mismatched reference hides checkout and receipt details until the customer returns to the workspace. If an invitation check fails or the customer changes during that check, the return loses its receipt ID. A warning remains through sign-in so the next account cannot accidentally resume an unrelated checkout. Automatic read-only polling lasts at most two minutes, followed by manual **Refresh purchase**. Whop checkout links can be reused: one starter dispatch does not guarantee only one payment through the resulting link.

When a matching receipt is still open and pending, the buyer sees **Waiting for payment confirmation**, their original reference and **Refresh purchase**. The page hides payment controls. The tab session remembers only an opaque local order reference for this check. When tab storage is unavailable, the page keeps this reminder in the current history entry instead. Browsers that support BroadcastChannel also notify open tabs showing that same order. These reminders only hide prompts. They cannot grant credit, select an order or invalidate a payment link. Another browser or device may still offer the original checkout. Leave old payment links closed and have support verify any unresolved order.

Purchase state and read availability are separate. A failed status read preserves the last confirmed payment/refund facts and exposes `readAvailable: false`, hides the checkout link and blocks another purchase until a successful refresh. A grant, reversal or manual receipt refresh triggers a separate balance read. The latest request for the signed-in customer takes precedence. The receipt shows the original order, its reference and the time the request began. Only core can report a full or partial reversal. Credit status alone cannot confirm the amount or arrival of a cash refund. Refer those questions to payment support. This starter does not implement a second fulfillment or refund writer.

Before a hosted paid pilot, review and configure the exact core contract, then verify a real customer checkout through payment, authoritative status, existing-core fulfillment, balance change and refund handling. Reusable-link behavior and manual recovery also need acceptance. Browser fixtures for completed/refunded states are not real payment evidence. Availability of the MIT-licensed reference source does not establish readiness for a hosted paid service.

## Browser and session boundaries

- Mutating customer APIs require the exact configured `Origin`. Cross-site and sibling-site requests fail closed.
- Workspace mutations also require `X-Open-Overskill-Customer` to match the authenticated customer. Reads enforce the same assertion when supplied. This detects a stale tab after another tab changes accounts; it never replaces session authentication, and the UI reloads without replaying the rejected action.
- Request host validation uses the canonical configured origin. Forwarded headers do not choose the origin. A reverse proxy must preserve the public Host header; the Node service should not be directly exposed.
- Login uses ten-minute, single-use state encrypted at rest and bound to an independent HttpOnly browser cookie. The state is consumed atomically before exchanging the code. PKCE and nonce are mandatory.
- The callback accepts the expected cross-site top-level GET but still validates host, browser binding, state, PKCE and nonce. It redirects only to `/workspace`.
- In [private draft mode](HOSTED_PILOT.md#private-drafts-for-static-apps) the builder uses Secure, host-only cookies with the `__Host-` prefix. The draft host never receives the builder session. It gets its own temporary HttpOnly cookie. Each file requires a current builder session, a continuing invitation, the same creator credential and a new provider authorization for the exact app and build. A stale login cookie may require clearing site data on the builder and signing in again. Do not issue parent-domain cookies.
- Customer sessions are random, stored only as SHA-256 hashes, and have an absolute eight-hour expiry. Cookies are host-only, HttpOnly and SameSite=Lax, with Secure for HTTPS origins. Login rotates the browser's previous session; logout deletes the server session and clears cookies.
- Live and demo sessions use separate databases. Invalid origins, credentials and upstream errors are never echoed with provider secrets.

## Durable data and credentials

Hosted quiz conversations keep up to 100 request hashes and their quiz titles in the private app record. When a later edit starts, the builder can associate earlier requests with observed user message IDs. These references follow the same backup and deletion rules as the app. They contain no additional copies of prompts or destinations and stay out of the client response. Existing transcripts retain their original text. An older turn that no longer matches the saved quiz cannot be reconstructed reliably.

SQLite stores identity profiles, session hashes, app metadata, operation records and customer-scoped purchase journal entries. Creator credentials and pending OIDC secrets use AES-256-GCM, with authenticated context binding encrypted records to their owner. Database files use mode 0600. The `.data` directory, database files, encryption material, environment files, backups and identity records must be excluded from Git and public exports.

The demo generates its own private local key under `.data`; live mode refuses to generate one automatically. Back up the database and live key securely as separate secrets. Losing the key requires explicit credential recovery. Replacing it without a migration fails decryption; it does not safely rotate existing records. Profile information, prompts and app transcripts are database content, not field-encrypted secrets, so storage/backups also need access controls and appropriate disk encryption.

The app table scopes every lookup by customer ID, keeps backend app bindings immutable after their first assignment, and rejects a backend app ID assigned to two customers. A compare-and-swap write prevents stale network polling from overwriting newer build/deploy state.

Provisioning and mutation locks persist across restart. An ambiguous provider outcome remains held for explicit reconciliation; restarting the process is never a reason to resend a possibly successful paid operation. A pending app row can exist before it receives its backend app ID. The API layer is responsible for explaining the held state and using the provider's authoritative status before resuming.

This reference does not include shared multi-instance database support, automated key rotation, account deletion/export operations, or provider-specific account-linking and recovery UX. Configure perimeter rate limits and monitoring before a public pilot. Moving to several instances requires a shared transactional store and retaining the same identity, locking, encryption and ownership invariants.

### Offline restore check

Hosted administrators should use the [backup and recovery commands](HOSTED_PILOT.md#back-up-and-restore-the-agency) to produce a separate volume with fresh sign-in required. The standalone checker below only inspects data. It leaves all sessions untouched and does not authenticate the archive manifest.

For pending operations with saved receipts, the checker authenticates each encrypted request key against the creator, workspace, operation, payload digest, quota day and write lock. It also checks the request journal and prior app state. New protected locks identify missing receipts independently. Older manual holds have no reference to check. A legacy record that lost its entire unmarked receipt can look like a manual hold. Reconcile unresolved work even if every available reference verifies.

1. Keep the restored instance stopped and isolated. Use the SQLite backup API or another SQLite-aware tool to produce a consistent, standalone snapshot. Restore it into a new private directory. Never copy a running database file alone or discard a WAL to make the check pass. Verify the backup source and timestamp separately. A stale snapshot can still pass.
2. Use the service account as the owner of the directory (0700) and its files (0600). Use the real absolute path, with no symlinks or hard-linked files. For live storage restore `customers-live.sqlite` and inject the original `OPEN_OVERSKILL_ENCRYPTION_KEY` from separate secret storage into the checker’s environment. Never pass secrets as arguments. Run from a trusted checkout after `npm ci --include=dev`.

```sh
npm run check:restore -- --live /absolute/private/restore
```

For a local drill use `--demo` with `customers-demo.sqlite` and its original private `demo-encryption-key` file. An explicitly supplied encryption environment variable takes precedence in either mode. The command never reads dotenv files, generates keys, starts the service or contacts a provider. It opens the database as immutable and rejects adjacent SQLite journals and sidecars.

3. Require exit code 0 and `verified: true`. This checks database integrity, foreign keys, mode and decryption of saved creator records. At least one ready creator is required to prove the key. If verification fails, keep the service isolated and confirm the snapshot and its corresponding key with support.
4. Review the reported counts before allowing traffic. Write locks, unsettled work and open purchases can overlap. Reconcile against upstream receipts without resending requests. Older backups may revive sessions, renewal grants or stale permissions. Reconcile suspensions and revoke stale access before allowing fresh sign-in. Verify login and reads for an operator and a separate creator on the intended installation. A successful check alone cannot establish production readiness.

## Verification

Run:

```sh
npm run test:customers
```

The identity tests use real `openid-client` validation with an intercepted HTTPS protocol fixture and signed test ID tokens. They check PKCE, issuer/audience/nonce/expiry/signature rejection, verified email, browser binding, callback replay, same-origin and stale-tab mutation guards, session revocation, identity isolation, encrypted secrets, restart persistence, pending-operation locks and stale-write rejection. Workspace and purchase tests exercise customer-scoped app/credit adapters, durable intent identity, lost-response recovery, and unavailable reads that must not reactivate settled purchases. These suites use local fixtures rather than creating real provider accounts or payments.

The browser fixture flow covers catalog selection, a single checkout dispatch, an explicit checkout link, synthetic completion and refund with separately read balances, and GET recovery of an intent after a lost response. No real Whop link is followed during that fixture flow. Real end-to-end identity, generation, payment and deployment acceptance remains separate.

References: [openid-client Authorization Code Grant](https://github.com/panva/openid-client/blob/main/docs/functions/authorizationCodeGrant.md), [discovery](https://github.com/panva/openid-client/blob/main/docs/functions/discovery.md), [ID-token signature validation](https://github.com/panva/openid-client/blob/main/docs/functions/enableNonRepudiationChecks.md).

## White label administration

For a dedicated host, follow the [hosting and recovery guide](HOSTED_PILOT.md). The launcher requires an explicitly initialized volume with the original origin, issuer, client ID, operator number and key. It rejects missing storage and uninvited creators. The local sandbox and the hosted pilot have separate entry points. The ordinary doctor cannot check a volume binding or sign-in permissions.

See the [operator handbook](WHITE_LABEL.md) for purchase, activation, hosting, support and troubleshooting. In hosted mode the application checks the exact operator workspace on every new creator action. Admin requires the configured issuer and verified administrator subject. Full administration requires an active operator. The designated owner can still remove existing managed invitations during a plan outage or lapse. The saved brand is public. Member summaries, usage counts and the recent activity log require admin access.

A missing setup response can be reconciled by an authenticated operator through a metadata-only lookup. The server supplies the immutable external ID and verified email from the original identity. Explicit recovery uses the previously verified key identifier, preserves scope and expiry, and saves the new secret encrypted. Sign-in by email alone cannot create a binding or restore a lost credential.

In hosted mode the operator must still be active and the creator must still be invited and unpaused. After a [host interruption](HOSTED_PILOT.md#recover-interrupted-setup), only the launcher holding the exclusive session lock can reopen unfinished setup for lookup. An interrupted or unconfirmed credential replacement requires another lookup. Each verified lookup advances the operator revision, invalidating old confirmation screens. Neither a browser refresh nor a missing lookup can authorize a second creation request.

### Renew expired access

Save your quiz before access expires. The workspace uses the server’s time to close the old view, hide the balance and remove checkout controls when access ends. A returning tab checks access again. Unsaved edits may be lost. If you were paying or building, check the original receipt and app after renewal before taking another action. Nothing is automatically resubmitted.

When a bound credential has expired, the original creator can choose **Verify your account** and then **Confirm renewal**. Configure the identity provider to honor `prompt=login` and `max_age=0` and include the signed `auth_time` claim. The callback checks the originating session, issuer, subject, verified email and authentication time. A one-use confirmation is valid for five minutes in the new browser session. Sign-in alone never renews access.

The service must advertise `key_renewal: expired_only`. The operator and creator must still be authorized. The server asks for a replacement scoped key on the same binding, valid for up to 30 days. This makes no purchase, adds no credit and does not renew an operator subscription. The activity log records requests and confirmations. If a response is lost, refresh once and contact support with the account reference and time to check the binding and access logs before any further action. Never delete the workspace or create another account as a workaround.
