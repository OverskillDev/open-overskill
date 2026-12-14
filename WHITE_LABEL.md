# White label operator handbook

[Start with a guided example](EXAMPLES.md) to try a baking school, client portal or coaching calendar as an operator and a separate creator.

Use Open Overskill to run one branded builder with individual creator workspaces. You host the interface, manage customer access and provide first-line support. Overskill runs generation, app hosting and credit accounting. Creators pay for their own builds through existing packs.

## Availability
The downloadable starter and local demo are available now. Hosted white label is in preparation. Ultra and Enterprise are the intended operator plans. Approval, a compatible server and an enabled operator workspace are required. Buying a plan or downloading this repository alone grants no reseller rights. Confirm access with [Sales](mailto:sales@overskill.com?subject=White%20label%20eligibility) before paying specifically for this feature.

## Where to go

| I need to | Open |
| --- | --- |
| Review the offer, setup and operator questions | `/white-label` |
| Check access, preview branding, review usage or pause a creator | `/admin` |
| Build, edit, preview, publish, buy credits or check a receipt | `/workspace` |
| Find customer answers or contact the operator | `/help` |
| Connect to an existing product | `/guide` and [partner API](https://www.overskill.com/developers/partners) |
| Check live configuration | [Customer authentication and storage](CUSTOMER_AUTH.md) |
| Change an operator subscription | [Billing](https://www.overskill.com/account/billing) for the correct workspace |

## 1. Try the full local demo first

For a guided setup, [give a coding agent this prompt](SETUP_WITH_AN_AGENT.md). To set up manually, use Node 22.23 or newer with SQLite support. Run these commands from a clean clone.

```sh
npm ci
npm run setup
npm run doctor -- --customer
npm run dev
```

1. Visit [White label](http://127.0.0.1:3577/white-label). Choose **Explore the console** and **Explore as Alice**. Alice is the local administrator.
2. Choose **Start with a template** for a client portal, internal tool or creative studio, or enter your own settings. Review the builder and assistant names, initials, sign-in headline, accent color and help address. Add a design instruction such as “Use readable labels and wide margins.” Check the preview and choose **Save changes**.
3. In another browser profile visit [the workspace](http://127.0.0.1:3577/workspace). Choose Bob and create a demo workspace. Build an app, inspect the preview, request an edit and select **Publish demo**. Sign out and return as Bob. The saved app should still be there.
4. Refresh Alice’s console. Open **Creators** and match Bob’s account reference from **Credits & account**. Pause Bob, check that new builds stop, then resume. Look under **Activity** to see both changes.

Demo accounts and credits work only on loopback. No demo identity, saved app or balance is promoted into a live account. The demo makes no charges or model calls and publishes no website.

## 2. Choose the operator plan

Ask Sales to confirm that your intended use, creator count, domain, identity provider, support process and launch date are supported. Ask for the approved operator workspace, activation steps, attribution requirements and any additional terms. Keep the confirmation.

- **Ultra** starts at $199 monthly in the current catalog. Check [current pricing](https://www.overskill.com/pricing). After approval, select Ultra and review the billing period, amount due, renewal and workspace before placing an order. Existing subscribers should use **Manage plan** in Billing. A new subscription can create a separate workspace.
- **Enterprise** is quoted. Arrange access, limits and renewal with your representative. Confirm which workspace is covered. A discretionary waiver or old capability label alone does not unlock the program.
- **Existing customers** should check Admin before buying again. An Enterprise-named credit pack funds usage only. It does not change an operator subscription.

Return to Billing and confirm a successful subscription in the intended workspace. Open Admin to check access again. A checkout redirect does not activate the builder. Keep the workspace number and receipt for support.

| Admin state | What to do |
| --- | --- |
| Choose an eligible operator plan | Verify the correct workspace and current paid plan. Check with Sales before upgrading. |
| Activation pending | The plan qualifies. Request activation for this workspace and confirm the approved creator capacity. Avoid a second purchase. |
| Builder, Creators and Activity tabs visible | Administration is enabled. Test the separate setup, pack, generation and publication capabilities before inviting customers. |
| Cannot verify access | Check the administrator identity, workspace number, API URL, key scope and server version. New hosted actions fail closed. Existing records remain on disk. |

## 3. Connect the installation

A host administrator completes these steps once. Use a separate domain, data directory, issuer configuration and operator workspace for each independent installation. Never point a new operator at another operator’s data.

1. Run one Node process with a persistent, encrypted disk and restricted service account. Create an absolute data directory owned by that account with mode `0700`. Use a managed secret store. Keep database backups and the key in separate protected locations. The local database includes personal information, app prompts and messages.
2. Configure a hostname you control, for example `build.example.com`. Point DNS at your HTTPS reverse proxy according to the host’s instructions. Install a certificate covering that hostname. Forward only the configured host to the loopback process on port 3577. Preserve the original Host and Origin, disable caching of authenticated pages and APIs, and prevent untrusted clients from reaching the backend directly. Keep the operator sandbox, examples and local diagnostics private. The starter does not buy domains or issue certificates.
3. Create an OpenID Connect web application. Use authorization code flow with PKCE and scopes `openid profile email`. Register exactly `https://build.example.com/api/customer/callback`. Require verified email. Record the exact issuer and the administrator’s stable subject for this client. Use the provider’s account security controls and multifactor authentication.
4. Obtain the approved operator’s server-side full-access partner key. Keep it in the secret store. The browser never receives this key. Use the following values with [.env.example](.env.example). Omit demo defaults in production.

| Server setting | Value |
| --- | --- |
| `OPEN_OVERSKILL_ORIGIN`, `OPEN_OVERSKILL_HOSTED` | Exact HTTPS origin with no path, and `1` |
| `OPEN_OVERSKILL_DATA_DIR`, `OPEN_OVERSKILL_ENCRYPTION_KEY` | Private persistent path and a stable, random 32-byte key encoded as base64 |
| `OPEN_OVERSKILL_OIDC_ISSUER`, `OPEN_OVERSKILL_OIDC_CLIENT_ID`, `OPEN_OVERSKILL_OIDC_CLIENT_SECRET` | Trusted HTTPS issuer, application ID and provider secret when required |
| `OPEN_OVERSKILL_ADMIN_SUBJECT` | Exact OIDC subject for the single administrator. An email or display name cannot confer access. |
| `OPEN_OVERSKILL_PARENT_TEAM_ID` | Numeric ID of the approved operator workspace, never a customer workspace |
| `OVERSKILL_API_BASE`, `OVERSKILL_PARTNER_SLUG`, `OVERSKILL_PARTNER_API_KEY` | Approved API origin, assigned operator slug and server credential |
| `OVERSKILL_PARTNER_EMBED_ORIGINS` | Approved HTTPS origins for displaying app previews. Include the exact builder origin. Ask support to register the same HTTPS origin for checkout returns. |
| `OPEN_OVERSKILL_OPERATOR_TOKEN` | Separate random value of at least 32 characters for the local adapter. Never use this for customer sign-in. |
| `OVERSKILL_MOCK`, `OVERSKILL_LIVE_ENABLED` | Use `0` and `1` only in an approved environment. Live operations can spend real credits. |

5. Run the following checks. The doctor reads local configuration without verifying a subscription or contacting providers. Resolve every missing or invalid setting before startup.

```sh
npm run doctor -- --customer --production
npm run typecheck
npm run build
npm run start
```

6. Open `/admin`, sign in with the designated identity, and check the workspace number. The first active preflight binds this database to its operator and issuer. A mismatch stops access. Restore the original configuration if it changed accidentally. Changing the issuer or moving tenants requires a reviewed migration.
7. Save the brand and verify it at `/workspace` and `/help`. On hosted installations the root opens the workspace once settings have been saved. When moving domains, update DNS, TLS, origin, callback and preview permissions together. Finish open sessions and verify fresh sign-in from the new host.

## 4. Run the builder

**Brand and assistant.** The sign-in headline, initials, accent, support address and names are public. Design instructions travel with new builds and edits. Keep them free of sensitive information. They guide the builder without replacing its system instructions. Managed attribution remains visible. Provider sign-in, payments, generated apps and service email can retain their own branding. For deeper customization see [components](COMPONENTS.md).

**Limits.** Set a saved-app limit of 1–100 and a daily build limit of 1–1,000 per creator. On first save the suggested values are 100 and 50. The app limit blocks creation while allowing edits to existing apps. Edits and new builds both count toward the daily limit, which resets at midnight UTC. A definitively rejected submission releases its slot. Uncertain submissions stay counted to prevent retries. These counters measure actions inside this installation. They do not represent money or cap spend. Operator capacity is a separate service limit.

**Access.** Creators lists signed-in accounts in pages of 25, including people who have yet to create a workspace. Match the full account reference before acting. Pause prevents new workspace creation, checkout, generation and publishing here. It preserves reads, balances and saved work. It cannot recall an issued checkout, stop queued work or unpublish an app. Resume to allow new actions. For a security incident restrict access at the identity provider and host immediately, revoke affected sessions and contact support.

**Changes.** Activity shows the latest ten administrator actions. The database records actor, action, target and time. It does not store a restore point with each action. Save known-good brand settings separately. If another tab saved first, reload and review the current values before saving. To transfer administration, change the administrator subject in the secret store, restart and verify both identities. Use the same issuer. Revoke the departing administrator’s sessions separately.

**Billing and continuity.** Use Billing to review renewal, receipts and the effective date before changing or canceling a plan. Contact the account representative for negotiated plans. Ineligible or suspended operators lose new hosted actions. Preserve records, communicate service changes and arrange customer access with support before canceling. Cancellation does not automatically refund packs, transfer ownership, delete customer data or take published apps offline. Check the applicable agreement with Sales.

**Lost setup response.** If the existing account shows “recovery required,” verify the creator and account reference first. In **Creators** use **Locate existing workspace**. This reads the verified account binding without creating a workspace. **Recover lost access** appears only when the binding is known and the credential is missing. Confirming rotates the key once and invalidates the previous one. The key stays encrypted on the server. The original expiration remains. If lookup fails, the key expired, or rotation was interrupted, stop and contact support. Never reset the account to force another signup.

**Interrupted renewal.** Ask the creator to refresh the workspace. If it still shows expired, verify the account reference and open **Creators → Check interrupted renewal**. This option requires a recorded renewal request. It checks for a newer, unexpired key on that same workspace. Only if that lookup succeeds, confirm **Recover lost access** and have the creator refresh again. An operator cannot grant a new term this way. Escalate mismatches to support.

**Host stopped during a credential change.** A restart can leave a pending operation locked. Preserve the database and log timestamps. Ask support to reconcile the original request with the current workspace and key identifier before clearing any lock. Do not repeat the request or reset the account.

**Integration.** An existing product can link to the workspace and share an approved OIDC provider. For a custom frontend, follow `/guide` and use your own authenticated server. The workspace and console block framing. The app preview uses an isolated frame. This version does not include a drop-in embedded agent, workspace tool marketplace or managed multi-tenant hosting.

## 5. Help a creator

1. Sign in using the original provider account, verify email and choose **Create workspace**. A matching email cannot claim an older account. A new live workspace starts with zero credits. Returning creators keep existing balances.
2. Under **Credits & account**, review a pack and select **Buy existing pack**. Review the amount again on Whop. Return and choose **Refresh purchase**, then **Refresh balance** if needed. Only a confirmed grant affects the balance. A changed quote requires a new review. No operator markups or model keys are supported.
3. Choose **New app**, describe the result and select **Build app**. Inspect the preview. Ask for a specific edit and wait for completion. Under **Your apps**, reopen the saved app after signing out and back in.
4. Choose **Publish** only when ready for a public site. Share the confirmed published link. Pending, verifying and preview states are not confirmation. A terminal publication issue can be refreshed against the same receipt.
5. Use **Credits & account** to check available usage data. When only a balance is reported, detailed usage can be unavailable. Reserved or unavailable funds can prevent a new build. For a refund review, include the receipt reference and time. Never send card numbers, authentication cookies, private keys, passwords or login links.

## Troubleshooting and maintenance

| Symptom | Next action |
| --- | --- |
| Sign-in loops or secure login is missing | Check the exact hostname, HTTPS, issuer, client, verified email and callback. Start from a fresh browser tab. Keep one login attempt per browser. |
| Setup refused, duplicate account or capacity reached | Check the approved operator and capacity. Ask support to reconcile the original identity. Never create a second account to recover an existing workspace. |
| No packs or no balance | Check activation and creator access. Confirm pack support with the service. A blank balance is unknown. Do not manually grant credits. |
| Pending, failed, expired or duplicate payment | Refresh the saved purchase. If unresolved, ask support to reconcile it before paying again. Include time, amount and receipt. A refund updates the service ledger. |
| Build interrupted or uncertain | Refresh the existing app. Keep the operation record. Do not repeat a potentially accepted request. |
| Empty preview | Confirm the exact HTTPS origin is approved for previews and the current job completed. Check frame permissions with the host. |
| Publication stalled, failed or superseded | Refresh the original app. Contact support with the publication reference before reissuing a request. Never substitute another deployment’s URL. |
| Access worked previously but now fails | Check eligibility, identity and credential expiry. A Free workspace credential expires within 30 days, even with paid credits. After expiry, use **Verify your account** and **Confirm renewal** within five minutes. Escalate unresolved, revoked or unavailable access to support. |
| Lost credentials or corrupted storage | Stop writes, retain current files, and restore a consistent backup with the matching key in isolation. Contact support for reviewed key recovery. Do not edit the ledger, rotate a lost key blindly or recreate the creator. |

Use a SQLite-aware online backup or take a consistent offline snapshot including WAL data. Verify restore regularly in an isolated environment with provider access disabled. Before starting the restored service, follow the [offline restore check](CUSTOMER_AUTH.md#offline-restore-check) on a standalone copy. Confirm the original key can decrypt creator records, review pending writes and reconcile restored sessions and pauses before reopening access. Preserve the original installation identity. Restrict and audit backup access. For deletion, export, domain changes or offboarding, agree on data handling with the operator and Overskill support. This release has no automated account portability or deletion workflow.

Creators can contact the configured operator at `/help`. Operators can contact [support@overskill.com](mailto:support@overskill.com) with the workspace number, account reference, affected app or receipt, UTC time and sanitized error. Use [sales@overskill.com](mailto:sales@overskill.com) for plans, agreements and capacity.

## Acceptance checks for the host

Run in a clean checkout with no live secrets or environment files. The browser suite needs Chromium and OpenSSL with `-addext` support.

```sh
npm ci
npm run typecheck
node --test tests/*.cjs
npm run build
npx playwright install chromium
npm run test:e2e
```

The tests use temporary local storage, two isolated browser sessions, signed OIDC responses and simulated operator, credit, generation and publication endpoints. They intercept the preview and never visit payment checkout. A pass establishes starter behavior only.

Before inviting customers, verify the deployed server versions, administrator approval and identity configuration. Run an authorized provider sandbox purchase and renewal, cancellation, duplicate notification, refund, and an isolated creator pack purchase. Confirm exactly one grant, no change to another workspace, safe recovery after interruption, a real build and edit, an accessible published URL for the exact request, and continuity after restart. Verify downgrade and customer support access. Keep the service closed while any required capability is unavailable.
