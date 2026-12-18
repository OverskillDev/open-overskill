# White label operator handbook

[Start with the agency walkthrough](EXAMPLES.md#run-an-agency-with-two-clients) to publish a qualification quiz for two independent clients. Other examples cover a client portal, baking school and coaching calendar.

Use Open Overskill to run one branded builder with individual creator workspaces. You host the interface, manage customer access and provide first-line support. Overskill runs generation, app hosting and credit accounting. Creators pay for their own builds through existing packs.

## Availability
The downloadable starter and local demo are available now. Hosted white label is in preparation. Ultra and Enterprise are the intended operator plans. Approval, a compatible server and an enabled operator workspace are required. Buying a plan or downloading this repository alone grants no reseller rights. Confirm access with [Sales](mailto:sales@overskill.com?subject=White%20label%20eligibility) before paying specifically for this feature.

## Where to go

| I need to | Open |
| --- | --- |
| Review the offer, setup and operator questions | `/white-label` |
| Check access, preview branding, manage invitations, review usage or pause a creator | `/admin` |
| Build, edit, preview, publish, buy credits or check a receipt | `/workspace` |
| Find customer answers or contact the operator | `/help` |
| Connect to an existing product | `/guide` and [partner API](https://www.overskill.com/developers/partners) |
| Check live configuration | [Customer authentication and storage](CUSTOMER_AUTH.md) |
| Change an operator subscription | [Billing](https://www.overskill.com/account/billing) for the correct workspace |

## 1. Try the full local demo first

For a guided setup, [give a coding agent this prompt](SETUP_WITH_AN_AGENT.md). To set up manually, use Node 22.23 or newer with SQLite support. Run these commands from a clean checkout of the starter version that includes this handbook.

```sh
npm ci --include=dev
npm run setup
npm run doctor -- --customer
```

Check for `ready: true`, `demo: true` and `target: "customer"` before running `npm run dev`.

1. Visit [White label](http://127.0.0.1:3577/white-label). Choose **Explore the console** and **Explore as Alice**. Alice is the local administrator.
2. Choose **Start with a template** for a client portal, internal tool or creative studio, or enter your own settings. [Add a logo and color](#brand-your-builder), check the names, sign-in headline and help address, then add a design instruction such as “Use readable labels and wide margins.” Check the preview and choose **Save changes**.
3. In another browser profile visit [the workspace](http://127.0.0.1:3577/workspace). Choose Bob and create a demo workspace. Build an app, inspect the preview, request an edit and select **Publish demo**. Sign out and return as Bob. The saved app should still be there.
4. Refresh Alice’s console. Open **Creators**, paste Bob’s full account reference from **Credits & account** and choose **Find client**. Pause Bob, check that new builds stop, then resume. Look under **Activity** to see both changes.

Demo accounts and credits work only on loopback. No demo identity, saved app or balance is promoted into a live account. The demo makes no charges or model calls and publishes no website.

### Show the agency owner what happens next month

Open [Setup guide](http://127.0.0.1:3577/white-label#setup) on a fresh demo. The agency sells a campaign service to gyms. **Forma Studio runs the builder.** The two gym managers each manage one app. A prospective member takes the quiz.

1. **Agency owner.** As Alice, save Forma Studio in **Builder**. In **Templates**, open **Gym trial**. Preview the class, tour and coaching answers. Publish this fictional template to **All active creators**, which includes future clients. For client-specific work, use **Selected creators** and verify each account reference.
2. **Two client managers.** Use separate browser profiles for Bob at Cedar Fitness and Cara at Peak Athletics. Open the workspace in each, choose **Gym trial**, add a different question and use the guide’s practice addresses. In both profiles, choose **Build from template → Publish demo**. Open each demo and choose **Try a class** to see the 10 am offer.
3. **Agency owner.** Edit the same template and change **Result 1** to 12:30 pm. Check the audience, publish version 2 and copy its quiz link. Each published demo still shows 10 am.
4. **Cedar manager.** Open the new link in a fresh tab in Bob’s profile. Choose **Open existing quiz → Review template update → Use my saved question**. Check each answer and destination, confirm and apply. Preview the change before publishing it. Leave Cara’s app untouched.
5. **Verify independently.** In each profile, open the original demo address and try the class again. Cedar should say 12:30 pm and Peak should say 10 am. Confirm the local questions and practice addresses stayed with the right gym. No booking or CRM update occurs.

Ask the owner and the person running campaigns who would do that work for the next ten clients. If every manager would simply request a finished link, check whether branded access adds enough value to justify operating a builder.

**Where will clients see my name?** Save the builder name and initials in Admin. A name you type on the example page stays in that tab. In the local starter, the next build or edit uses the saved name. The artwork portal displays it in the header with your initials. A quiz keeps the client’s business name at the top and credits your builder beside “Powered by Overskill” at the bottom. Previously published demos keep their original branding until the client edits the app and chooses **Publish demo** again.

## 2. Choose the operator plan

### Which address do I need?

| Your situation | Where to go |
| --- | --- |
| An agency invited me to build an app | Use the agency’s workspace link and the account it invited. Ask the agency to resend a missing link. You don’t need an agency subscription. |
| I paid for the builder or my payment is pending | Check the original agency workspace in [Overskill Billing](https://www.overskill.com/account/billing). Keep the original order open. Ask [Sales](mailto:sales@overskill.com) to confirm the workspace and activation before buying anything else. |
| My host installed the builder | Open the builder on your agency’s domain as the owner. Choose **Admin → Check activation** before inviting clients. |

The sample page can’t check a subscription or sign anyone into a client account. A quiz download is a standalone file. It contains no workspace access.

### Before your first installation

You can ask about hosting before you have an Admin account. Open `/white-label` in the starter and choose **Ask about hosting**. Select **I’m comparing plans** or **I already subscribe to Overskill**, then choose one or two clients. These choices only change the wording on this page.

1. Review the request. Choose **Open email draft** or **Copy message**. If copying is unavailable, select the text manually. Send it yourself to [Sales](mailto:sales@overskill.com). Leave out keys, payment details and client information.
2. Ask Sales for the exact agency workspace number in their reply. Give your host that number after activation. If you already subscribe or have a pending payment, check that workspace in [Billing](https://www.overskill.com/account/billing) before ordering anything. Ask Sales to confirm availability, the price, renewal and cancellation terms, approved client count and activation steps in writing. Check your domain, login provider and support arrangements too.
3. If a purchase is needed, use the path Sales confirms for that workspace. Stop if another workspace appears. Your agency pays for the plan and provides hosting. Each client starts at zero and buys their own credits. **Powered by Overskill** stays visible.
4. Wait for confirmation that Overskill has activated the approved workspace. Give your host the workspace number and [hosting guide](HOSTED_PILOT.md). The host verifies access before installation. Once the builder is available, use **Admin → Check activation** on its own address. The local demo cannot verify a subscription.

### If you already have a hosted builder

- **Ultra** is a subscription. Check [current pricing](https://www.overskill.com/pricing). After approval, select Ultra and review the billing period, amount due, renewal and workspace before placing an order. Existing subscribers should use **Manage plan** in Billing. A new subscription can create a separate workspace.
- **Enterprise** is quoted. Arrange access, limits and renewal with your representative. Confirm which workspace is covered. A discretionary waiver or old capability label alone does not unlock the program.
- **Existing customers** should check Admin before buying again. An Enterprise-named credit pack funds usage only. It does not change an operator subscription.

### Review Ultra for the right workspace

1. On an existing hosted builder, copy the agency workspace number from **Admin**. If your builder is still being set up, follow [Before your first installation](#before-your-first-installation) instead.
2. In the same browser, sign in to Overskill as the administrator of that workspace and select it. Signing in to the branded builder alone does not sign you in to Overskill.
3. Return to **Admin** and choose **Check activation**. If Sales has confirmed eligibility and **Review Ultra** is available, open it. Confirm the existing workspace, plan, billing interval, amount due and renewal terms. Stop if the page names another workspace, asks to create one or shows an unexpected offer.
4. If checkout stops, check that you selected the correct workspace. Review earlier orders and pending payments in Billing before trying again. If you used a different account, return to Admin after switching accounts. Never pay twice to fix access. If no verified link is available, ask Sales to check the original workspace. Do not substitute a generic checkout link.
5. Return to Billing and confirm a successful subscription in the intended workspace. In the agency’s builder, choose **Admin → Check activation**. **Operator access confirmed** means the workspace has permission to run the builder. Use Billing to verify a specific order. Keep the workspace number and receipt for support.

| Admin state | What to do |
| --- | --- |
| Check this workspace’s billing | Choose **Review billing**. Select the original workspace and check the subscription and pending payments. If the plan ended, confirm current terms with Sales and use the same workspace. Never reuse a first-purchase link. Once Billing confirms the plan, return to **Admin → Check activation**. Clients can then refresh their access. |
| Choose an eligible operator plan | Check the workspace and any existing subscription. Review the eligibility request in Admin and confirm terms with Sales before upgrading. |
| Activation pending | The plan qualifies. Review the activation request in Admin, confirm the approved creator capacity with Sales and check again after approval. Avoid a second purchase. |
| Builder, Creators and Activity tabs visible | Administration is enabled. Test the separate setup, pack, generation and publication capabilities before inviting customers. |
| We couldn’t verify your plan | Check the administrator identity, workspace number, API URL, key scope and server version. Existing records remain on disk. You can still [remove access](#invite-or-remove-a-client) on a builder with managed invitations. |

When Admin verifies your workspace, it can prepare a message for Sales. Check the number in the draft against your billing account. **Copy message** copies the wording. **Open email draft** opens your mail app so you can review it before sending. Neither button purchases a plan or activates a workspace. If verification fails, retry or contact support before making another purchase.

## 3. Connect the installation

For the first agency pilot, use the [hosting and recovery checklist](HOSTED_PILOT.md). This pilot admits a separate administrator and up to two invited creators.

A host administrator completes these steps once. Use a separate domain, data directory, issuer configuration and operator workspace for each independent installation. Never point a new operator at another operator’s data.

1. Run one Node process with a persistent, encrypted disk and restricted service account. Create an absolute data directory owned by that account with mode `0700`. Use a managed secret store. Keep database backups and the key in separate protected locations. The local database includes personal information, app prompts and messages.
2. Configure a hostname you control, for example `build.example.com`. Point DNS at your HTTPS reverse proxy according to the host’s instructions. Install a certificate covering that hostname. Forward only the configured host to the loopback process on port 3577. Preserve the original Host and Origin, disable caching of authenticated pages and APIs, and prevent untrusted clients from reaching the backend directly. Keep the operator sandbox, examples and local diagnostics private. The starter does not buy domains or issue certificates.
3. Create an OpenID Connect web application. Use authorization code flow with PKCE and scopes `openid profile email`. Register exactly `https://build.example.com/api/customer/callback`. Require verified email. Record the exact issuer and the administrator’s stable subject for this client. Use the provider’s account security controls and multifactor authentication.
4. Obtain the approved operator’s server-side full-access partner key. Keep it in the secret store. The browser never receives this key. Confirm the client accounts with the agency owner and [verify each identity with the provider](CUSTOMER_AUTH.md#invite-the-first-agency-clients). Use the following values with [.env.example](.env.example). Omit demo defaults in production.

| Server setting | Value |
| --- | --- |
| `OPEN_OVERSKILL_ORIGIN`, `OPEN_OVERSKILL_HOSTED` | Exact HTTPS origin with no path, and `1` |
| `OPEN_OVERSKILL_DATA_DIR`, `OPEN_OVERSKILL_ENCRYPTION_KEY` | Private persistent path and a stable, random 32-byte key encoded as base64 |
| `OPEN_OVERSKILL_OIDC_ISSUER`, `OPEN_OVERSKILL_OIDC_CLIENT_ID`, `OPEN_OVERSKILL_OIDC_CLIENT_SECRET` | Trusted HTTPS issuer, application ID and provider secret when required |
| `OPEN_OVERSKILL_ADMIN_SUBJECT` | Exact OIDC subject for the single administrator. An email or display name cannot confer access. |
| `OPEN_OVERSKILL_CREATOR_SUBJECTS` | Private JSON list of one or two distinct creator accounts. Supervised pilots require exactly two. [Choose the format before first setup](#invite-or-remove-a-client). Exclude the administrator. |
| `OPEN_OVERSKILL_PARENT_TEAM_ID` | Numeric ID of the approved operator workspace, never a customer workspace |
| `OVERSKILL_API_BASE`, `OVERSKILL_PARTNER_SLUG`, `OVERSKILL_PARTNER_API_KEY` | Approved API origin, agreed installation slug and server credential |
| `OVERSKILL_PARTNER_EMBED_ORIGINS` | Set only the exact HTTPS builder origin for app previews. Ask support to register the same HTTPS origin for checkout returns. |
| `OPEN_OVERSKILL_OPERATOR_TOKEN` | Separate random value of at least 32 characters for the local adapter. Never use this for customer sign-in. |
| `OVERSKILL_MOCK`, `OVERSKILL_LIVE_ENABLED` | Use `0` and `1` only in an approved environment. Live operations can spend real credits. |

**Choose a permanent app attribution label with your host before initialization.** Use a distinct, non-personal `OVERSKILL_PARTNER_SLUG` for this installation. Use 2–64 lowercase ASCII letters and digits with single hyphens between words. The example `forma-studio` is fictional. The shared `open-overskill` label is reserved for demos. Avoid emails, secrets, customer names and billing identifiers. Record the agreed value alongside the installation configuration. Doctor checks syntax. The hosted launcher checks the storage binding. It cannot verify uniqueness across installations.

The builder sends the same label in `partner_attribution.partner` and `metadata.partner` on each build and edit. Your display name can change independently. Overskill attribution stays visible. The label grants no account access, billing rights or referral credit. Keep it unchanged on restart and restore. If you have a volume from before this check, follow the [host’s upgrade instructions](HOSTED_PILOT.md#upgrade-a-backup-made-before-partner-slugs-were-pinned) before switching versions.

5. Build a clean package without live credentials and run `npm run test:hosted`. After approval, supply settings through the service’s secret store. Follow the [first installation guide](HOSTED_PILOT.md#first-installation-only). Stop on any error.
   - **Supervised private agency pilot.** Confirm the two clients and leave the offer unset. Have the host compare the service settings with the independently approved buyer and installation plan **before `agency:verify` and again before `agency:init`**. Stop if either comparison is missing or fails. Run `npm run agency:doctor` locally, then `npm run agency:verify` to check the agency workspace and sign-in provider. Only on the approved empty volume, run `npm run agency:init` once, then `npm run agency:check`. All four results must show `agencyPilot` true and `offerConfigured` false. Managed invitations alone do not establish supervision.
   - **Other modes.** Use `npm run doctor -- --customer --production`, then `npm run hosted:verify` and, only on a fresh empty volume, `npm run hosted:init -- --verify` once. These commands allow ordinary installations without a designated buyer.
   - **Every boot.** Run `npm run hosted:check` and `npm run start:hosted`. Keep ordinary `npm run start` for local use.
6. Open `/admin`, sign in with the designated identity and check the operator number. The volume is bound to the operator, installation slug, issuer, client ID, origin, encryption key and invitation mode. Managed invitations also bind the administrator identity. Supervised pilots bind both client subjects and the buyer. A mismatch stops startup. Restore the original configuration if it changed accidentally. Changing a binding requires a reviewed migration.
7. Save the brand and verify it at `/workspace` and `/help`. The dedicated host sends visitors directly to the workspace. For a domain move plan the data migration, DNS, TLS, OIDC callback, preview permissions and checkout return together. Verify fresh sign-in before admitting clients.

## 4. Run the builder

### Brand your builder

1. In **Admin → Builder**, enter up to three initials as a fallback. Choose **Upload logo** or **Replace logo**. Use a visible PNG or JPEG up to 2 MB, 4,096 pixels per side and 16 megapixels total. A simple square icon works best. The browser centers the full image inside a 128 × 128 square and sends only the resized pixels when you save. Keep the original file separately.
2. Choose a preset for new campaigns. For a custom builder accent, use the color picker or enter six hex digits with a leading `#` in **Brand hex color**, such as `#341C72`. Labels and links adjust for contrast. Clear the field or select a preset to reset the accent. Clients can choose their own campaign colors.
3. Set **Support email** to a monitored public mailbox. **Brand preview** shows your edits as you type. Choose **Save changes** to apply them to the builder.
4. On a hosted installation, find **Check client sign-in → Copy workspace link**. Paste the address into a private window where you’re signed out. Your usual window keeps your administrator account. Check the sign-in headline, logo, tab icon and colors in both themes. Open **Help** and verify the email link under **Still stuck?**.
5. In the administrator window, choose **Go to Creators** to check the invitation and any pause. If your host manages the list, ask them to confirm the account. Send the link privately after that check. Copying the address grants no access and sends no email.

Use **Discard** to undo unsaved edits. To return to initials, choose **Remove logo → Save changes**. The brand is public across this installation. Managed attribution remains visible. Provider sign-in, checkout, generated apps and service email can retain their own branding. Design instructions travel with new builds and edits. Keep them free of sensitive information. For deeper customization see [components](COMPONENTS.md).

**Before sharing a client app**, agree on its name with that client. If a custom phone icon is essential, raise it before launch. The supervised builder has no setting for that icon. After approved publication, open the public link while signed out. Check the page and tab titles, then try **Add to Home Screen** on a phone. Verify the saved name and icon for each client. The icon can still show Overskill even when the builder shows your agency logo.

### Move a brand between builders

If your agent set up a demo, keep the brand you liked. Use this method for another local builder or an approved installation where you already have administrator access.

**Already have two files from an agent?** In the destination builder, open `/admin` and check your workspace. Go to **Builder → Move a brand between builders → Import both files**. Select `builder-brand.json` and the `.quiz.json` file together. File order doesn’t matter. The browser checks both before it shows a preview.

- **Check the proposal.** Match the quiz title, question and answer count to the right client. Compare the brand fields. Choose **Cancel import** if either file is wrong.
- **Choose what clients see.** Select **Use in preview**, check the logo, help address and limits, then choose **Save changes** for the builder. Only the brand settings change. If the brand already matches, skip the save.
- **Review the private quiz.** Choose **Review quiz**. Test every answer in **Visitor preview**. The audience starts empty. Choose **Cancel** to leave the quiz unshared, or [share it with an approved client](#share-agency-templates). Publishing a template leaves the visitor app unpublished.

**No clients yet?** If your host has set up invitations, choose **Selected creators → Open Creators in a new tab**. Keep your quiz open. Check the business name and choose **Invite** for the approved client. This grants sign-in access. You send the message privately. Back in the quiz tab, choose **Refresh accounts**. Check only that business, even if it says **Awaiting first sign-in**. For a returning client, match the full account reference too. Review the audience before choosing **Publish template**. If the client is missing, ask your host to confirm their account. Choosing **All active creators** would also include future clients.

Keep both original files. On a hosted builder, you can choose **Check activation** after saving the brand. If the same workspace stays active, choose **Review quiz** in that tab. The check leaves the quiz private. If access changes, confirm the original workspace and activation before continuing. If the tab closes after saving the brand, import the quiz alone in **Templates**. If your device only selects one file at a time, use the steps below. If your library is full, make room before importing a quiz.

**Moving only the brand**

**If Download brand flags a field**, check the saved wording with the owner. Use one line of public text without @ signs, links, markup or private details. Put the help address under **Support email**. Changing the saved brand also changes what clients see on this builder. To keep the original wording here, enter the approved brand manually in the other builder.

1. In the original builder, open **Admin → Builder → Move a brand between builders**. Save or discard any edits first. Choose **Download brand**. The file contains the saved builder name, initials, headline, assistant name, palette and optional hex color. Read the text before sharing it.
2. In the destination, check the workspace and choose **Import brand** in the same section. Open `builder-brand.json`. Compare the current and proposed values. **Cancel import** leaves the form alone. **Use in preview** fills in the form for review.
3. Keep or replace the destination logo. A saved logo takes precedence over initials. Check the support mailbox, limits and design instructions separately. Choose **Save changes** when ready, or **Discard**. If another administrator saved changes, compare their values before continuing.
4. In a signed-out window, check the sign-in page and Help. Confirm that the destination support link works. Import the [quiz template](#share-agency-templates) separately and choose its audience.

The browser reads the file locally. It carries no logo, support mailbox, design instructions, clients, limits, templates, apps, balances, access or domain settings. Only use public brand copy. If a file is refused, download a fresh copy from the original installation. The file must be at most 4 KB. Keep links, email addresses, markup and private information out of these fields. Older versions may require entering these fields by hand.

### Who can see a generated app?

Use only fictional projects in the hosted pilot. A builder login and selected audience protect the library and the client's workspace. Anyone with a standard hosted preview link can see the draft. For installations with [private drafts](HOSTED_PILOT.md#private-drafts-for-static-apps), choose **View private draft** in the signed-in client workspace. Check the quiz in both desktop and mobile views. This mode supports static app files. Live integrations and submissions stay off during preview. Other creators may be able to copy the implementation, including code, endpoints and example records. Publishing or withdrawing a template does not close that access. Keep links internal. Never include customer data, proprietary work, credentials or private integration URLs.

In the local demo, saved app previews require the owner’s demo session. That behavior is specific to the demo. A hosted app must enforce permissions for its own records independently of builder access.

### Share agency templates

**One client or everyone?** If a quiz is for Northwind Design alone, use a selected audience. Never switch to **All active creators** to clear a warning. That shares the template with every eligible client, including future clients.

1. In **Admin → Templates → New template**, replace the sample with your own marketing quiz. Name it, write the headline and question, then pair each of two to five answers with a recommendation. Choose the button text. Click each answer in the preview to review it. Use only public copy you control. Omit client information, links, tracking codes and credentials.
2. **All active creators** includes future eligible creators on this installation. Use **Selected creators** for client-specific material. For [managed invitations](#invite-or-remove-a-client), select the business labeled **Awaiting first sign-in** to prepare a quiz before the client arrives. Check the exact approved business first. On a verified sign-in, the selection follows that account. Match the full reference for returning clients against **Credits & account**. Two people may have the same display name. A paused client can stay selected but needs active access and a provisioned workspace to start a copy. On direct installations the list supports up to 100 selected accounts.
3. **Publish template** adds it to the private builder library. If a client signs in while you are editing and the audience changes, download the draft, reload and check the latest audience before publishing. This creates no customer app or public URL. The library holds 25 current templates. **Edit** lets you share the same version with more clients or publish a replacement. **Withdraw** removes the template from the picker. Apps already built keep their own copy.
4. Next to the published version, choose **Copy quiz link**. Send the complete address privately to the intended client. For example, send **Funnel health check** to the ClickFunnels client and **First appointment** to the HighLevel client. The link selects a specific template in this builder. It grants no access, sends no email and contains no client name or login details. The normal invitation and account checks still apply.
5. For version 2 or later, **Copy update message** gives you the link and short instructions for clients who may have saved or built different versions. Read it before sharing it privately. The same message works for the whole selected audience. It contains no client edits, booking addresses or account references. If clipboard access is blocked, copy the selected text manually. In the local demo, use the link on the same computer in each client’s browser profile.
6. Open the link in a new tab with the invited account. Check the title and version in **Shared quiz**. Opening a link does not spend credits, replace a save or publish a change.

| What the client sees | Next step |
| --- | --- |
| **Try this quiz** | Start a first copy for free. A save from another template stays separate. |
| **Resume quiz** or **Review updated quiz** | Continue the matching save or compare the new version with the saved one. Cancel to keep the original. |
| **Open existing quiz** | Check the business, version and question. Open that app. If it already uses this version, the same link opens the same choice again. **Start a new copy** is for a separate project. |
| No matching app or an unavailable link | Check the signed-in account and **Your apps**. Ask the agency for the current link before rebuilding. A used pilot approval still requires the normal review. |

6. Clients who already have the builder open can choose **Refresh templates** under **Your apps** without losing an unsent idea. A first-time client with zero credits can check for a shared template in **Credits & account** before buying. If none appear, confirm the selected account and audience. Clients personalize their own business name, question, color and destination. Use a plain HTTPS link to a calendar or funnel. Remove tracking parameters, credentials, ports and fragments. Review the destination for each client. The local preview reveals the address without navigating. No answers are sent to HighLevel or ClickFunnels by this demo.
7. In an approved live installation, **Build conversation** shows the business, accent, question and destination chosen for each template request. Older requests keep their original links. Open **Review quiz links** to see your saved results, buttons and addresses, even when editing is closed. [Check the buttons in the preview](#check-the-buttons-in-your-quiz) before publishing. Chat edits can change the app without changing these saved settings. **Edit campaign** uses the saved copy and costs a build in live mode.

**Why did the quiz link open a different screen?** Finish any payment or account checks first. If sign-in took more than 15 minutes, opened in a different tab or couldn’t use tab storage, reopen the full link after sign-in. Keep the part beginning with `#quiz=`. If the link is unavailable, check the account and current audience. A replacement version needs a new link. Withdrawing a quiz removes it from the library.

**Running a monthly review for one client?** Use a separate template for each client whose follow-up may change independently. Under **Monthly membership review**, enter the new counts. Use **Quiz to revise → Prepare revision** to update that quiz with the suggested wording while keeping its name. **Prepare follow-up quiz** starts a separate template. It cannot update a client’s existing save.

Check the proposed wording, match the business and account reference, then check **Keep this client**. Review the current and proposed answers side by side. **Publish version 2** updates the library for this client only. Send the client a fresh quiz link. They can choose **Refresh templates → Review updated quiz** and assign saved links to the right answers before replacing their save. Cancel keeps the saved details for later review. Earlier apps stay unchanged. If the client list changes while you edit, review it again before publishing.

**No quiz to revise?** A template shared with several clients or all active creators belongs in the regular editor. Use **Edit** when everyone should receive new wording. To help one client without changing the shared version, prepare a new quiz for that client alone. They can save only one unbuilt quiz at a time.

**Adding a second client while the first is still working?** In **Admin → Templates**, edit the current template. Keep the wording and every existing recipient. Select the additional approved account and check the full audience. On version 1 the button reads **Share version 1**. Only the agency owner should confirm sharing. The first client can still choose **Resume quiz**, even after leaving to buy credits. The second starts from the template without the first client’s answers, links or payment history.

If you see **Publish version 2**, stop and check the wording and audience. Clients who still have access can review a newer version before replacing an unfinished quiz. Withdrawing the template stops them from resuming it. Removing someone also requires a replacement.

### Tailor a copy for another client

Your agency has a routine inspection quiz for Summit Roofing. Valley Roofing needs a storm damage quiz. Keep Summit’s wording, link and customers’ work intact.

1. In **Admin → Templates**, find the inspection quiz and choose **Make a copy**. This opens an unsaved draft. Only the template wording carries over. The audience, client edits, brand, booking links and responses stay separate.
2. Give it a distinct name such as **Storm damage inspection**. Check every answer and result for names or details that belong to Summit. Tailor the question for Valley.
3. Choose **Selected creators** and check Valley’s account reference. Check **Ready to share** before choosing **Publish template**. If settings changed, review the latest settings and choose the audience again. Cancel discards this draft.
4. Choose **Copy quiz link** on the new template. Send that link privately to Valley. It opens a separate version 1 for eligible clients. Valley adds its own brand and destination before building. Opening a link neither grants access nor spends credits.

Templates evolve independently. Use **Edit** on the one you intend to update. Each copy takes one of 25 library slots once published. If the library is full, check for unfinished client work before withdrawing anything.

This editor supports a single-question qualifier. It cannot import arbitrary app source, copy an existing client’s records, authorize a CRM, verify destination ownership or assign a domain on a client’s behalf. The admin console does not grant access to a client’s saved campaign or billing details. Back up the database with the rest of the installation. Restoring an older backup can restore withdrawn templates and earlier audiences. Check sharing before allowing sign-ins again.

### Check the buttons in your quiz

1. Open your completed app under **Your apps**. Check the business name, then choose **Review quiz links → Check a button address**. Compare the **Preview** first. If the check is unavailable, wait for the current build or publication to finish and resolve any warning in the workspace.
2. Select a quiz answer and choose the same answer in the preview. Check the result and button text. Copy the button’s public destination by right-clicking or long-pressing it. In the demo, open the button and copy the address shown as text.
3. Paste only the button destination and choose **Compare address**. Keep private preview URLs, credentials and personal details out of this field. Use a public HTTPS address without a query or fragment. If a link contains tracking parameters, ask the agency to confirm it. Never trim a link to force a match.
4. Choose **Next unchecked answer**. Check each answer separately, even when several use the same calendar. **Checked** counts answers you compared. **Matched** counts non-example addresses that agree with the saved settings. **Need review** means the format or address differs. Check the client, answer and version, then compare again to replace that answer’s result. When every answer has a result, **Recheck flagged answer** takes you to the first problem if it isn’t already selected. **Practice** means a matching example address. Replace it before sending real visitors.
5. After publication, choose **Copy public link**. Open that link in a separate signed-out browser. Choose **Published app** in the checklist and repeat each comparison. In a demo, use **Open demo** and **Published demo**. Only the signed-in creator can open that local example. After an edit, the previous publication may still show the older buttons. Check the new preview and wait for its own publication before checking the visitor page again.

If another tab reports a change, choose **Refresh quiz links**. After editing on another device or in another browser, use **Refresh app** and start a new check.

The comparison runs in your browser and clears the pasted text without visiting the address. It keeps separate results for the preview and publication while you stay in the app. You can close and reopen the panel. Leaving the app, refreshing, editing or publishing resets the checklist. Even a full set of matches leaves one job for the client. Test the buttons and confirm where each lead or booking arrives.

### Verify where leads arrive

**Practicing locally?** Start with a fresh three-answer quiz whose main button says *Check appointment times*. Enter the business name and choose **Use sample buttons**. This fills the main calendar link and adds intake, calendar and offer buttons in answer order. Check the choices under **Links by answer** before building. The shortcut stays out of saved quizzes and existing apps.

For **Funnel health check**, choose **Use sample checklist**. Try all three answers and confirm each opens the checklist. For a different quiz, choose the main **Sample destination** first. The four built-in button labels each have one matching sample. A custom main label lets you choose any sample. Check the match yourself.

If a saved campaign or pasted link pairs a built-in label with the wrong sample, open **Edit campaign** and choose the matching sample. This changes the local copy only. Check the preview before publishing the demo again.

Under **Links by answer**, check the answers that need their own destination. A new sample button suggests matching text until you edit either field. Saved and personalized wording stays intact when you switch samples. Choose **Use sample wording** to replace it. Rehearse each client separately. [Try the three-answer walkthrough](EXAMPLES.md#practice-a-lead-handoff-without-connecting-accounts).

**Preparing for real visitors?** Replace every example address, including the main link. The local practice pages use `sample.example`. A free draft can retain those links, but a live build, edit or publication will stop until you replace them. Other example addresses, including `book.example.com`, carry a reminder in the editor. A matching address proves only that the two URLs agree. It does not verify the page, its owner or form delivery.

**On the published app**, compare the visitor’s button with the saved address. For a matching, non-example link, **What did you confirm?** lets you record your own check. Choose **Still to check** until you try the button signed out. Select the answer again to update it. The preview, demo and example addresses cannot record a delivery check.

| What you observed | What to select |
| --- | --- |
| The final ClickFunnels page or offer belongs to the right client. You haven’t confirmed a form submission or booking. | **Right page only** |
| The client found an authorized fictional submission in the expected HighLevel location or intake inbox. | **Client saw test lead** |
| The client found the approved test appointment on the right calendar at the expected time. | **Client saw test booking** |
| The page, client account or result was wrong or missing. Hold traffic and check with the client before repeating the test. | **Needs follow-up** |

**Your check** shows what you reported for each answer. The address counts track URLs alone. Comparing a published button again clears a successful observation. **Needs follow-up** stays flagged in this tab, even after another match. Confirm the result with the client before changing it. The warning asks you to hold traffic. It cannot pause a campaign. Switching to the preview keeps the published notes separate. Closing the app, refreshing, editing or publishing clears them. No test data or notes go to the builder server. Get the client’s permission before submitting anything and agree how to suppress follow-up messages and remove test records. Use fictional details only. Never place a real order for this check.

**Send a progress note to your agency.** Compare at least one address under **Published app** or **Published demo**. Below the form, select **Review agency note**. Read the note, then choose **Copy note** and paste it into a private message to your agency outside the builder. Keep it out of **Build conversation**. Submitting an edit there can spend credits. If copying fails, copy the selected text manually. Nothing goes to the agency automatically. The note includes the template version and numbered outcomes in saved answer order. It omits names, answer text, links and contact details.

**For the agency reviewing the note**, match the client, app and publication together first. Two apps can share a template version. A client can edit an app without changing that number. Check the numbered answers against the client's saved list. For example, a match on answer 2 with **Right page only** still leaves a booking unconfirmed. A **Needs follow-up** on answer 3 means hold traffic and check that destination together. A note reports what the client saw. It cannot approve a launch or prove a CRM write. Ask for a fresh check after any change. An earlier copy on the clipboard or in a message stays unchanged.

Have the client verify the booking page or form in the account they control. Keep a short checklist for each published version with the client, public address, answer, expected destination, test time and outcome. Check the main link as well as every override on desktop and phone. Verify the final business name and calendar after any redirects.

The standard quiz sends visitors to the link. The destination can see the path you chose. A path like `/lunchtime` can reveal a visitor’s interest. Use neutral paths for sensitive choices. The quiz does not collect contacts, sync answers to a CRM or count conversions. A successful publication or a click alone tells you nothing about a completed booking. [Check each answer’s destination](#send-each-answer-to-the-right-place) before running traffic. Arrange an approved test destination or suppress follow-up messages with the client before a test submission.

If a link crosses client accounts, stop traffic and alert the client. Protect any visitor information. Have the creator correct the existing app, publish the edit and repeat the signed-out checks. Changing the agency template or removing builder access leaves a published app in place.

### Review an update from a file

**Have an agent revise a quiz.** In **Admin → Templates**, find the original quiz and choose **Download**. Check that all wording is safe to share. Give your agent only public text and the [file instructions](SETUP_WITH_AN_AGENT.md#revise-an-existing-quiz). Keep the original file. No credentials, account references, links or customer data are needed.

1. In the original template’s row, choose **Update from file**. Select the revised quiz JSON up to 16 KB. The browser checks it locally. This works even when all 25 slots are full. Use **Import quiz** for a separate template or an original offline HTML example.
2. Check the library name and the file’s title. The row you chose determines which template changes. The file supplies wording only. Check the proposed changes beside the published wording and try every answer in **Visitor preview**.
3. Verify the current audience. **All active creators** includes future clients. If the audience is wrong, cancel and review sharing separately in **Edit**. For different wording for just one client, create a separate template. If the wording already matches, no new version is needed.
4. Only the owner should confirm **Keep current audience** and choose **Publish version 2** or the next number shown. Editing the text clears confirmation. If anything changed elsewhere, choose **Review latest template**. A changed template or audience requires a fresh review. Save your wording with **Download draft** before canceling.
5. Choose **Copy quiz link**. Share it privately with the intended clients. The link grants no access. The new version goes to the library. Each client decides whether to edit and publish an app.

**Returning as a client?** Open the new link in your signed-in workspace. Choose **Open existing quiz** for the business, question and version you recognize, then **Review template update**. If you pasted the link over an editor, finish your work first and return to **Your apps**. **Start a new copy** opens a separate draft. If your existing quiz is missing, check the account and refresh templates before building anything. A pilot with a used build approval keeps the existing supervised review process. Hosted edits need available credits and applicable approvals. Opening a quiz spends no credits.

### Move a quiz between agency builders

**Starting with the [local agency demo](EXAMPLES.md#take-a-quiz-from-the-preview-to-a-client)?** Choose **Download offline quiz** to play the quiz in a browser. In this version, an agency admin can also open that original, unmodified HTML file in **Admin → Templates → Import quiz**. Check the name and headline in **Review imported quiz**, remove private details and choose an audience before publishing. Import creates a separate draft and leaves the original file and quiz alone.

The HTML shows the builder and client names. Import copies only the quiz wording. It leaves out branding, client names, the visitor’s answer selection, domains, booking or CRM links and signed-in accounts. Anything typed into the wording itself carries over.

**Using the hosted pilot?** In **Admin → Templates → Import quiz**, select the same original file from **Download offline quiz**. The browser checks it locally. No file is uploaded. Check the headline, question, button and every answer. Choose **Selected creators**, match the intended client’s account and publish. Ask the client to open **Your apps → Refresh templates**. This shares a template. The client still has to build and publish an app separately.

**If the file doesn’t open**, check whether the import hint mentions offline quizzes. An older builder may require quiz JSON. Use the original download, up to 16 KB. A browser’s saved copy or a hand-edited file may fail the format check. In the quiz editor, choose **Need a JSON file?** or **Developer export · Quiz JSON**. Confirm the client and headline, then choose **Download quiz data (JSON)**. In Admin, open the JSON file and review the wording again. A file can contain someone else’s wording, even if it passes the format check.

**Moving a published quiz between libraries?** Keep a private copy before withdrawing a template or closing the old builder.

1. In **Admin → Templates**, choose **First appointment** for a booking flow or **Funnel health check** for an offer. Change the wording, preview each result, select an audience and publish. You can also use an existing quiz.
2. In **Your library**, choose **Download** on the published version. The `.quiz.json` file contains its name, headline, question, answer and recommendation pairs, and button text. It excludes the source identifiers, recipient list, revision history, client styling, booking destinations, connections and account records. Anything typed into the quiz wording remains part of the file.
3. In the other builder, choose **Import quiz** and open that file. Review the draft, especially when somebody else wrote the copy. Import runs in your browser. No template is saved until you publish. Each quiz needs a distinct name. Reusing a starter or importing a matching name adds a copy label. **Cancel** discards the draft.
4. Choose a new audience. To test privately, select a single verified creator and match their account reference. **Publish template** creates an independent version 1. Confirm the invited creator sees it and another creator does not. Updating or withdrawing either template leaves the other one intact.
5. Have each client add their own business name, color and public HTTPS destination. Test the correct destination on desktop and mobile. A quiz file does not carry client apps, visitor records, custom domains, integrations, receipts or credits.

**If a client signs in or another administrator saves while you edit**, stay in the same tab. A first sign-in can replace a pending invitation with the client’s verified account.

1. Choose **Review latest template** or, for a new quiz, **Review latest settings**. This checks the current library without publishing. If you need to leave, choose **Download draft** before closing or reloading. The file preserves the wording only.
2. If the original version still matches, keep your edits. Choose **Selected creators** again and match each intended client’s current account reference. Publish once. An existing quiz keeps its place in the library even when all 25 slots are in use.
3. If the original changed or was withdrawn, download your wording and choose **Cancel**. Compare the newer version before applying edits. If you want a separate quiz and a slot is free, import the saved file and explicitly choose its audience.

For JSON imports, use a UTF-8 file up to 16 KB in `open-overskill-quiz` version 1 format. If the offline file won’t open in Admin, download quiz data from the original demo tab or choose **Download** in the template library. Extra or duplicate fields, unknown versions, embedded links, markup and common credential patterns are rejected. Automated checks cannot recognize every confidential phrase. Keep a separate installation backup for recovery. Downloading a file does not revoke copies that somebody else already holds.

### Invite or remove a client

**New hosted builders.** First [enroll the administrator and approved clients](CUSTOMER_AUTH.md#invite-the-first-agency-clients) with the sign-in provider. Have the provider administrator confirm each verified account’s subject for this exact application. Keep identifiers and account references out of agent chats and tools.

Before initialization, the host sets `OPEN_OVERSKILL_CREATOR_SUBJECTS` privately. Replace the examples with approved client subjects and distinct business labels of up to 64 characters. Start each label with a letter or number. Labels appear in Admin and Activity, so leave out emails and private identifiers. Use internal testers and fictional businesses during the pilot.

```json
[
  {"subject":"client-a","label":"Northwind Design"},
  {"subject":"client-b","label":"Cedar Fitness"}
]
```

**Existing builders with direct access** keep their list of subject strings such as `["client-a","client-b"]`. Those accounts already have permission to sign in. The host edits the list and restarts on the original volume to change access. The local demo and direct installations have no **Client invitations** panel. Never mix formats, switch modes on an existing volume or initialize a new database to change access.

**Who can change the list?** On ordinary managed installations the host can configure one or two clients. Replacing a subject withdraws that invitation on restart. A supervised pilot requires two clients from the start. Changing either subject or the buyer blocks startup. Keep the original volume and settings and ask the host and support to review a migration. In either managed mode a label correction requires a fresh invitation after restart. A label cannot transfer a workspace.

**Agency approval.** On an active hosted plan, the designated administrator can invite clients from the host’s approved list one at a time. In **Creators**, check the saved builder name, use **Copy workspace link** in a signed-out window and open **Client help**. Confirm the email reaches your support team. To change it, go to **Builder → Support email**, save, then check again. The imported brand file leaves the destination inbox unchanged.

**In the supervised agency pilot**, check each role before inviting. **Pack review** lets the designated buyer see prices in **Credits & account**. The agency plan grants no client credits. **Quiz only** opens **Your apps** so the other client can try a template, choose **Save for later** and return with **Resume quiz**. If the roles look wrong, stop and ask the host to check them. Use each client’s own message. An invitation never approves a purchase or a build.

1. Open **Admin → Creators → Client invitations**. Check the client name and choose **Invite**. If a name is missing or incorrect, stop and ask the host to verify the account before granting access.
2. **Invite** grants sign-in access. The builder sends no email. You can [assign a template](#share-agency-templates) now. In that client’s active row, choose **Preview invitation**. Leave **Workspace only** for a general introduction or use **Start with a quiz** to include a version already shared with the client. For example, select **First appointment** for a gym or **Funnel health check** for a funnel client. Check the message and choose **Copy message**. If copying is blocked, copy the selected text manually. Use **Copy workspace link** for just the address. Send the message or link privately to the client.
3. **Awaiting first sign-in** means the client can start a fresh sign-in with their approved, verified account. The link alone grants no access. Choose **Refresh creators** after they sign in. **Sign-in allowed** confirms the account is linked. A paused client can still sign in to review saved work. For a supervised pilot, ask the client to use **Copy reference** before setup. Privately compare it with the full reference under their approved business name. If it differs, stop and check the invited account. Two clients can share a profile name. The client [creates a workspace](#5-help-a-creator) separately and starts with zero credits.
   If the link opens an existing workspace, ask the client to choose **Check account** under their name before editing or buying credits. They can privately confirm the full reference without leaving an open draft. If the email differs from the invitation, have them sign out and use the invited account in a private window.
4. Choose **Remove access** and confirm the client name to withdraw an invitation before or after the first sign-in. This ends that client’s builder sessions and blocks new sign-ins. Existing accounts remain listed as **Sign-in removed**. Saved work, receipts, balances and published sites remain in place. Pending work and open checkouts can still finish.
   Connected client workspaces check for removal every 15 seconds while timers run. The old app view, embedded preview and receipt close when the builder confirms the session ended. An offline or sleeping browser can keep showing the old screen. Removal cannot recall downloaded content or revoke a separate preview link. Handle preview access and published pages separately.
5. If you withdraw an invitation before first sign-in, its quiz selection becomes **Unavailable**. Reinviting creates a new invitation. Edit the template, remove the expired selection and explicitly select the new one. The same rule applies after a backup restore clears invitations. For clients who already signed in, check **Templates** for quizzes shared with the removed account. Previous selections remain recorded. If access should end permanently, edit the quiz, explicitly remove the unavailable recipient, and publish the next version for the remaining recipients. Withdraw the quiz if nobody should receive it. This leaves existing copies unchanged.
6. To restore access, choose **Reinvite**. For a client who has signed in before, choose **Preview return message → Copy message** on their active row and send it privately. They use the same `/workspace` link and verified account to finish setup or reopen saved work. If work is missing, contact support before starting over. A paused client still needs **Resume** separately. If you don’t see the quiz selector, check the current audience and client status. A used pilot build or a full daily or app limit can remove this shortcut. A missing app does not prove a build is available. Check the original request before anyone tries again.

**Does the client see an access warning?** Refresh **Creators** and check the intended business and reference. **Sign-in allowed** only confirms the invitation. If the row shows **New actions paused**, **Client needs to renew access** or **Check interrupted renewal**, use **Preview support message**. A pause requires a separate decision to resume. For expired access the client verifies the same account and confirms a free renewal. Check an interrupted renewal before retrying it. No credit purchase is needed to restore access.

**If the plan is inactive, activation is pending or the plan check is unavailable**, sign in to `/admin`. The limited view shows only current invitations and still allows **Remove access**. Inviting, reinviting and other changes require active access. If a request times out, reload and check the list before trying again. If the builder is unreachable or an account is at risk, restrict access at the host and identity provider, revoke affected sessions and contact support.

### Manage the installation

**Limits.** In **Admin → Builder**, set saved apps (1–100) and build requests per day (1–1,000). The same settings apply separately to each creator. This version enforces **100 saved apps and 50 requests per day** even before the first save. If you upgrade an installation with no saved settings, tell your clients about the daily limit. Existing saved settings, counts, apps and credits carry over.

**Read the counts.** In **Admin → Creators**, choose **Refresh creators**. At the app limit, a client can still edit a saved app. At the daily limit, new builds and edits wait until midnight UTC or a limit increase. Each build or edit takes one request. A definite rejection frees it. Pending and uncertain submissions keep their place. Lowering a limit preserves past work and usage. Raising one leaves paused accounts paused. These counts cover this installation only. They cannot tell you the cost of a build, set a spending ceiling or change how many creator accounts your plan allows.

**Pause or resume.** Creators lists accounts that have signed in, including people who have yet to create a workspace. Match the full account reference before acting. **Pause** prevents new workspace creation, checkout, generation and publishing here. A paused client can still sign in, open saved work and check a balance or receipt. The builder hides the payment link on refresh. Pause cannot recall an issued checkout, stop queued work or unpublish an app. Choose **Resume** to allow new actions. Ask the client to select **Refresh limits** in **Credits & account** and check the existing receipt before paying.

**Changes.** Activity shows the latest ten administrator actions. The database records actor, action, target and time. It does not store a restore point with each action. Save known-good brand settings separately. If a client signs in while you edit the brand, the list may change before you save. Keep the tab open. If the builder refreshes the list, check your fields and choose **Save changes** again.

**Two people edited the brand.** If both tabs changed the same setting, compare the saved value with your edit under **Review newer settings**. Choose **Keep my edits** or **Use saved values** for the conflicting fields. Other changes stay in the form. Check the logo, support email and limits, then choose **Save changes** if needed. **Discard** resets the entire form to the latest values you loaded. If access changed or the save was uncertain, reopen Admin to check the actual settings.

**Change the administrator.** If the builder uses managed invitations, arrange the transfer with support. For direct access, change the administrator subject in the secret store, restart and verify both identities. Use the same issuer. Revoke the departing administrator’s sessions separately.

**Billing and continuity.** Use Billing to review renewal, receipts and the effective date before changing or canceling a plan. Contact the account representative for negotiated plans. If eligibility ends, clients with current workspace credentials and sign-in access can review saved work and receipts. New setup, builds, publishing and purchases are blocked. Preserve records, communicate service changes and arrange customer access with support before canceling. Cancellation does not automatically refund packs, transfer ownership, delete customer data or take published apps offline. Check the applicable agreement with Sales.

**A client paid just before the plan expired.** An earlier payment can still add credits to that client’s workspace while the agency plan is inactive. Ask the buyer to check the original receipt and balance in **Credits & account**. For a pending order, choose **Refresh purchase**. Avoid old checkout links and duplicate payments. A pause does not confirm a refund. Send mismatches privately to the billing contact. Client credits cannot renew the agency plan. Builds and edits stay paused until access returns.

**After the agency regains access.** In Admin choose **Check activation** for the original operator workspace. Ask each client to select **Refresh access** in their own tab. Check the available balance and any holds before resuming work. A client whose credential also expired needs to [verify their original account](CUSTOMER_AUTH.md#renew-expired-access). A separate client pause stays in effect until an administrator lifts it.

**If you see Restored pilot**, your host recovered this installation from a backup. Compare the current list of approved clients and pauses with your own records before reinviting anyone. Ask support to reconcile payments and unfinished work. Sign in again and check the original invitation, app and receipt references. Recent work may be missing. A new invitation or a plan change cannot authorize a purchase, build, edit or publication on this copy. Use **Recovery help** for the client instructions.

**Lost setup response.** If the existing account shows “recovery required,” verify the creator and account reference first. In **Creators** use **Locate existing workspace**. This reads the verified account binding without creating a workspace. **Recover lost access** appears only when the binding is known and the credential is missing. Confirming rotates the key once and invalidates the previous one. The key stays encrypted on the server. The original expiration remains. If lookup fails, the key expired, or rotation was interrupted, stop and contact support. Never reset the account to force another signup.

**Interrupted renewal.** Ask the creator to refresh the workspace. If it still shows expired, verify the account reference and open **Creators → Check interrupted renewal**. This option requires a recorded renewal request. It checks for a newer, unexpired key on that same workspace. Only if that lookup succeeds, confirm **Recover lost access** and have the creator refresh again. An operator cannot grant a new term this way. Escalate mismatches to support.

**Host stopped during setup or recovery.** Preserve the original volume. Follow the [restart and recovery steps](HOSTED_PILOT.md#recover-interrupted-setup). The client can use **Check workspace status** without submitting another setup request. If **Setup failed** appears without a lookup option, check the invitation and operator eligibility with support. Never clear a pending request manually.

**Integration.** Link your client portal to `/workspace` and `/help` on the builder domain. On the hosted builder, `/guide` opens the setup section at `/white-label#setup`. In the local starter it opens the operator and API walkthrough. For shared sign-in or a custom frontend, follow [customer authentication and durable workspaces](CUSTOMER_AUTH.md) from the same release and use your own authenticated server. The workspace and console block framing. The app preview uses an isolated frame. This version does not include a drop-in embedded agent, workspace tool marketplace or managed multi-tenant hosting.

## 5. Help a creator

**Can I give customers my own onboarding steps?** In the full local demo, [try a progress tracker in two client workspaces](EXAMPLES.md#reuse-an-agency-progress-tracker). Use **Admin → Trackers** to create a checklist or import a neutral `.tracker.txt` file. Choose existing demo clients and share. Each recipient can choose **Refresh templates → Use tracker** in their own workspace. Sharing a new version or withdrawing one leaves previously built copies intact. The demo does not track member activity, publish to the public web, or enable resale. The restricted hosted pilot does not offer this demo.

**Before spending credits**, [check what the host has enabled](HOSTED_PILOT.md#supervise-the-first-paid-build). A restricted trial can end at the first preview. Confirm who can make a purchase, which actions are available and who handles billing questions. Client domains stay off during restricted trials.

**To practice without spending**, [review one edit and one publication](HOSTED_PILOT.md#review-one-edit-and-one-publication) in the local demo. This simulates both steps. A working draft alone cannot confirm that live publication is available. Stop if the preview changes, the account differs or the service cannot verify the result.

1. After the agency confirms access, open its `/workspace` address, choose **Continue securely** and sign in with the approved provider account and verified email. In a supervised pilot, use **Copy reference** and match it privately with your agency before first setup. Choose **Create workspace**. A matching email cannot claim an older account. A new live workspace starts with zero credits. Returning creators keep existing balances.
2. Under **Credits & account**, review a pack and select **Buy existing pack**. Review the amount again on Whop. Return and choose **Refresh purchase**. To see the updated balance, expand **Usage and billing details** if shown, then choose **Refresh usage and credits**. Only a confirmed grant affects the balance. A changed quote requires a new review. No operator markups or model keys are supported.
3. Choose **New app**, describe the result and select **Build app**. Inspect the preview. Ask for a specific edit and wait for completion. Under **Your apps**, reopen the saved app after signing out and back in.
4. Choose **Publish** only when ready for a public site. Share the confirmed published link. Pending, verifying and preview states are not confirmation. A terminal publication issue can be refreshed against the same receipt.
5. In **Credits & account → Workspace limits**, check saved apps and today’s requests. Choose **Refresh limits** after your agency makes a change. Returning to the tab also checks your access. Check available credits separately. When only a balance is reported, detailed usage can be unavailable. Reserved or unavailable funds can prevent a new build. For a refund review, include the receipt reference and time. Never send card numbers, authentication cookies, private keys, passwords or login links.

**My publishing approval was used. Can I try again?** Keep the saved app. A used approval alone does not tell you whether the request went through. If you see **Check publication receipt**, use it to check the original request. Hold off on paying again or publishing again. Wait for **Open app** and check the result in a signed-out browser before you share the public link.

Choose **What to send your agency** for help. Send the app name, message, approximate time with time zone and any app or publication reference privately. Leave out private links, passwords, sign-in codes and payment details. The agency should check the original request before considering a new approval.

### Find a client by account reference

Two clients can have the same name. Use this when someone reports a pause or needs help with a saved app.

1. **Client.** Open **Credits & account** in the agency builder. Share the full account reference privately with your agency. If **Check account** is available in the editor, choose **Copy reference** there to stay in your app.
2. **Agency owner.** In **Admin → Creators**, paste the reference into **Account reference** and choose **Find client**. One match shows access, workspace status, saved app count and today’s requests. The search leaves access, credits and apps unchanged. **Sign-in allowed** and **Agency access · Paused** can appear together. The client can review saved work while new actions are on hold. **Show all** returns to that page of the list.
3. **No match?** Confirm the builder address and ask the client to copy the full reference again from the account they used. A pending invitation has no account until first sign-in. Never pick someone by name or create a replacement account.
4. **If paused**, verify the client’s identity through your usual private channel. A reference alone proves no ownership. Choose **Resume** only if you intend to restore access. Ask the client to choose **Refresh limits** and reopen the same app. Leave removed sign-ins and recovery decisions with the owner.

**AI agents** can explain these steps. Keep real references out of chat, prompts, URLs and tool calls. Only the agency administrator should perform the search or change access.

### Help a client finish workspace setup

**Before creating a workspace**, confirm the agency name and the verified account. **Copy reference** copies only the account reference. If copying is blocked, select the reference and copy it manually. In a supervised pilot, match it privately with the agency through a trusted channel. Keep references out of agent prompts and invitation messages. An invitation grants sign-in access. Creating the workspace is a separate step.

| What the client sees | What to do |
| --- | --- |
| Workspace setup needs support | Choose **Contact support**. Send the reference, the message and the approximate time privately to the address shown in Help. Keep the original account. The agency can match **Setup needs support** under **Creators** and ask the host to review the original request. Don’t reset the account, change the email, recover access or buy credits to fix setup. |
| Checking workspace setup | Wait a moment, then choose **Check workspace status**. This reads the original result without creating anything. |
| Workspace setup needs review | The outcome is uncertain. Match the reference and follow [lost response recovery](#manage-the-installation) only if **Locate existing workspace** is available. If the lookup fails, stop and contact support. |
| The workspace limit was reached | Ask the agency to confirm space is available before choosing **Create workspace** again. |
| Too many workspace requests | Wait one minute before choosing **Create workspace** again. |

For a managed invitation, choose **Refresh creators → Preview support message** while setup is on hold. The message uses the saved workspace link and support address. Review it before sending it privately. It includes no client details or payment instructions.

A support notice does not reveal the reason. An email match alone can never connect a client to another workspace. Keep real client data out of AI chats and agent tools.

### I left the editor while a build was running. What happened?

Open **Your apps → Refresh**. Each check reads the original jobs for up to four pending builds or publications and refreshes your balance. If more are pending, refresh again. A status check uses no build credits and starts no new request. Open the app to see the latest preview or check the public link before sharing it.

**Status unavailable** means the check failed. Keep the saved app and try Refresh again. **Needs review** means a submission needs its own receipt check. Follow the instructions on that request before trying to build, pay or publish again.

### Can I get help without losing my edits?

**Checking credits mid-edit?** Open **Credits & account**, then choose **Return to** with your app’s name. This reopens the exact app, even if two apps have the same name. Check the latest preview before sending. Returning costs no credits and sends no edits. Under **Your apps**, look for **Unsent edit · this tab** to find any other unfinished edits.

With an unsent idea or edit, **Help** opens in a separate tab. Return to the original workspace tab to finish. Text you haven’t sent stays in that tab. Closing it, reloading it or signing out discards that text. Your saved apps remain available.

### What if a second tab changed the app?

If you see **This app changed**, choose **Refresh state** in the editor. Your unsent text stays in the box. Check the latest preview, revise your request if needed, then choose **Send app changes** once. Refreshing does not submit the edit. The rejected edit uses no credits or daily build slot. The other tab’s accepted work can still use credits.

### I saw an error. Did my request go through?

An error can arrive after work has started. If the builder shows a pending or unconfirmed request, stay in the same workspace. Choose **Check build receipt**, **Check edit receipt** or **Check publication receipt** when offered. This checks the original request without submitting another one.

If the client already has a publication reference, ask them to open that app in **Your apps**. For **Publication unconfirmed**, choose **Check link again**. The app may already be live. For **Publication failed**, choose **Check request again**. Both actions read the existing request. Record the reference and approximate time privately. Wait for **Open app** and check that version before sharing. Avoid a second publication or a new purchase while investigating.

- **Still waiting** means the outcome is unclear. A build or edit can still count against today's limit. Keep the app reference and approximate time for support. Avoid submitting a second request, even after signing back in.
- **Accepted** means work started. Wait for the updated preview or **Open app**. Check the result before sharing a link.
- **Rejected** means this attempt did not start. Check the reason and the latest saved version before trying again. In a supervised trial, ask the host whether another attempt is approved.

### Send each answer to the right place

A marketing agency can give several businesses one quiz. Each creator sets their own links. The template file contains no client links or custom routing.

1. Select **Try a template before buying** on the empty balance screen or choose **New app → Campaign templates**. Pick a quiz. You can try the answers in the editor even at zero credits.
2. Enter the business name and question. Set **Main button text** to match the next step, such as “Choose a time” for a HighLevel calendar or “See membership options” for a ClickFunnels offer. Replace any sample wording on your copy. If your calendar is still being set up, leave **Booking or funnel URL** blank and save your quiz. Before building, add a public HTTPS address here, even if every answer has its own link. Use a fictional business and example URLs in the pilot.
3. Open **Links by answer**. Each checked answer needs button text and a valid link before you save. Uncheck it to use your main button and the default URL. Try this example.

| Visitor answer | Button | Destination |
| --- | --- | --- |
| Just exploring | Explore packages | A ClickFunnels offer page |
| Ready to talk | The default booking button | A HighLevel calendar |
| Existing customer | Contact support | A help page |

4. Try each answer and check the displayed button and address. No link opens from the editor. To pause, choose **Save & review credits** or, if funded, **Save for later**. Wait for **Quiz saved** before closing. Saving is free. It creates no app, checkout or public preview.
5. Sign back in with the same account and choose **Resume quiz** under **Your apps** or **Credits & account**. Confirm your available balance after any purchase. Review every link, then choose **Build from template**. An accepted build moves your work into **Your apps**. If the outcome is uncertain, check the receipt before doing anything else.
6. A live build or edit uses credits. Review every generated button and verify the exact URL in the resulting app. Recheck after publishing. To remove a custom link, open **Edit campaign**, uncheck that answer and select **Apply changes**. Confirm that the default now appears before republishing.

**Waiting for your first quiz?** In the supervised pilot, a client with quiz-only access can try **Sample quiz** under **Your apps** while waiting for an assignment. Choose an answer to see a recommendation. The example uses fictional wording and sends and saves nothing. Once the agency shares a template, choose **Refresh templates**. Start the assigned quiz with your own selections. With quiz-only access, **Save for later** returns you to **Your apps**. Choose **Resume quiz** to continue or **Refresh templates** to check for changes from your agency.

**Saving and access.** Each creator can save one unbuilt quiz. If you left the main link blank, the saved quiz shows a reminder until you add it and save again or build. Resume it to save changes or choose **Discard quiz** and confirm before saving another. Cancel leaves the last save intact. An older tab cannot overwrite a newer save. Adding recipients to the same version keeps your save available. If the agency changed the template, look for **Review updated quiz**. If the save is unavailable, confirm access with the agency before discarding it. Unsaved form changes, prompts and edits to existing apps still need their original tab.

**Which quiz will use my approved build?** In a supervised pilot, choose **Resume quiz** to start from your saved answers and links. Check the question and each button, then choose **Build from template**. Opening the same template from the library starts a fresh copy. If you choose a fresh copy or a new prompt while a quiz is saved, the builder asks you to confirm. Choose **Cancel** to keep both options open. Once you use your one approval on a different project, you can no longer resume that saved quiz in the pilot.

If another tab changes the save, the builder stops before starting work. Review **Your apps → Refresh templates** and check the saved quiz before submitting again. If the request is pending or its outcome is unclear, check the original build receipt with your agency.

**Before changing a shared template.** In **Admin → Templates**, open **Edit** and make your changes. Compare the published and proposed wording, including answers that changed position. If both versions use **Selected creators**, check **Added**, **Kept** and **Removed**. The counts include selections on other pages. If either version uses **All active creators**, read the access summary instead. Sharing with all active creators includes future eligible clients. Switching back to selected clients removes the template from everyone else.

* To add a client while keeping everyone’s saved work available, leave the wording and current clients unchanged. Choose **Share version**. The new client receives the template with no one else’s edits.
* Changing the wording or removing a recipient publishes a new version. Review every answer before confirming. Send a fresh quiz link. Clients who keep access can review the update. Removed clients cannot resume a saved quiz. Existing built apps stay unchanged.

**The agency changed the quiz before I built it.** Choose **Refresh templates** and then **Review updated quiz**. Your business name, accent and main link carry over. The updated agency question and button appear first. If you customized the main button, compare the labels and choose **Use my saved button** to restore your wording. Check that it still matches the main link. If your saved wording differs, compare the two and choose **Use my saved question** or **Use agency question**. You can also edit the question directly. Check the preview and try each answer. Answers can change order, so each one starts with the main link.

For example, your free consultation might move from the first answer to the second. Open **Links by answer**, check the new consultation answer and choose your calendar under **Reuse a saved button**. Verify its text, address and preview. Repeat for each custom link you want to keep. **Cancel** leaves your old save intact. **Replace saved quiz** saves the new wording and only the links shown. Unused buttons are dropped. No credits are used. Choose **Resume quiz** separately when you’re ready to build.

If the agency releases another update during review, refresh and check the latest answers again. A withdrawn quiz, a different template with the same title or a restored pilot cannot replace this save. Existing apps keep their own copies.

**I already built the quiz. How do I use a newer version?** Sign in to your agency’s builder. When your quiz is eligible for an update, choose **Open existing quiz** near the top of your workspace. Match the business name, question and version change (for example, v1 → v2). Opening and comparing use no credits and leave the published page alone. Starting a new copy gives you a separate app.

If you don’t see the update, open the existing app in **Your apps** and choose **Refresh templates**. Check that your agency shared a newer version with this account. A supervised workspace needs an available edit for that exact draft. To make your own changes to the current version, use **Edit campaign**. To try the agency’s newer version of this same template, choose **Review template update**. The agency cannot push changes into your app.

1. Check the proposed question, answers and main button. Your business name, color and main destination carry over. You can restore your own question and button. A new answer order can change which link belongs where.
2. Under **Links by answer**, check each answer that needs its own destination and choose a saved button or enter a new one. All other answers use the main button. Confirm the list under **Where each answer goes**. Cancel to leave the app alone.
3. **Apply changes** requests an edit on this app. Hosted edits use workspace credits. A matching result needs no edit. If the template changes or sharing ends during review, refresh the app and templates before trying again.
4. Check the actual preview, including every result and destination. Publication is separate. In the local demo, the existing demo URL continues to show the previous release until you choose **Publish demo**. In the supervised pilot, only one separately approved edit before first publication is available. Once published, that pilot app cannot be edited again.

**Why does an older chat message show a different button?** Hosted quiz conversations summarize the question and links you submitted at the time. If a template changes the answer order, earlier messages keep the original pairings. Open **Edit campaign** to check the current links. Check the published app separately to see what visitors can use. If the builder cannot match an older request, you may see its original instructions.

**Two tabs changed the quiz.** Keep the older tab open. In the quiz dialog choose **Refresh workspace** for a saved quiz or **Refresh app** for a finished build. Use the button in the dialog. Reloading the browser loses unsent changes.

For example, you reworded the question on your phone and changed the calendar on your laptop. Under **Compare your edits**, check **Question** and leave the calendar unchecked. Choose **Review selected edits**. The form now uses your question and the newer calendar. Check each answer, then save or apply once. **Keep latest version** drops your unsent edits. Comparing uses no credits. A live build or edit does.

If another tab changes template versions or you lose access to an update, look for **Keep your edits before closing**. Copy your unsent details before choosing **Close and refresh**. Open the current quiz and match each destination again. Answers can move between versions. A different template or a removed quiz cannot be combined with the older form. Check the current quiz before closing the older tab. If a request has a pending receipt, check its status before trying another change.

**For the host.** The builder stores the saved fields encrypted on its private volume until discarded or used in a confirmed submission. Volume backups can retain earlier saves. Use a version of the restore checker that supports a blank main link for unfinished quizzes. Earlier versions reject these backups. Restoring an older backup can bring back an older version. Check access and reconcile any subsequent orders and builds before resuming. The administrator’s template download omits client answers and destinations. After a build the hosted preview has separate visibility rules. Keep using fictional data in this pilot.

These buttons direct visitors to other sites. They do not authorize a CRM, sync a contact or send quiz answers to the destination. Check the external site’s own access and data collection rules separately.

### Change a campaign after publication

Suppose your agency gives you a quiz that books consultations. You want to point it at a new HighLevel calendar or ClickFunnels offer.

1. Reopen the original app under **Your apps**. Choose **Edit campaign**, change the destination and select **Apply changes**. This edit uses workspace credits on a live installation.
2. When **Unpublished changes** appears, check the question, every result and the exact booking or funnel address in the new preview. Use **Check live site → Open live site** to compare the previous release in a new tab. The check also shows DNS and HTTPS status where enabled. It cannot change a domain or publish an edit. In the local demo, **Check demo site** shows the simulated domain status and **Previous demo** opens the owner-only copy.
3. If the edit fails or you cancel it, there’s no new preview. The old booking link may still be live. Use **Check live site** if available. If the builder can’t confirm the release, keep the link private and ask your agency for help. If another tab changed the app, choose **Refresh state** and check the latest preview again. Refreshing never publishes the update.
4. Select **Publish** once. Choose **Open app** to check the live result in a new tab. If the new tab can’t confirm it, close that tab and reopen the saved app under **Your apps**. Use **Copy public link** for the visitor address. Both actions check the publication again. If the link can’t be confirmed, choose **Check link again**. This won’t publish or copy anything. Wait for **Open app** and choose **Copy public link** again. If the warning persists, keep the link private and give support the reference shown. If your browser blocks copying, copy the selected address manually. Open it in a signed-out browser and check every answer. The URL can stay the same across updates. Confirm the new question and destination before sending visitors to the page. In the demo, choose **Publish demo** and reload the owner-only demo link.

If publication remains unconfirmed, refresh the same request and contact support with the app name and time. Avoid submitting a second request based on an older working link. A booking link alone does not send quiz answers or connect a CRM.

### Review activity or find an earlier payment

**No purchase record in this backup** means the restored builder has no order for this account. The workspace balance may be newer. It cannot identify which payment succeeded. If the client paid, ask them to keep their confirmation and contact you privately with the approximate payment time, account reference and any original request or receipt reference. Have the billing team compare the original order and credit history before any further purchase. Don’t ask for another payment, a checkout link or card details.

Under **Credits & account → Workspace limits**, the client can choose a day on the chart or focus it and use the arrow keys. **Last 30 days** includes today and the preceding 29 UTC dates. A day is active when it has at least one request here. New apps, edits and pending requests count toward activity. A confirmed rejection releases the original request. Check the separate balance for available credits. These counts cannot tell you how many credits a job consumed.

For the current order choose **Refresh purchase**. Once the receipt shows **Payment confirmed**, choose **View balance** to jump to the workspace credits. This does not start a build. For a prior pack, expand **Previous purchases** and use **Older** or **Newer**. Find the original date, price, pack size and receipt reference. **Check status** asks Overskill about that one purchase, then refreshes the workspace balance. It cannot start or resume a payment. Earlier receipts cover this client's confirmed orders in this installation, including reversals. A failed check leaves the saved state visible with a warning. Keep the Whop confirmation for anything missing and contact the billing responder.

**Keep an unsent idea before checkout.** In the supervised pilot, Whop opens in this tab. If you see **Keep your unsent work**, choose **Copy app idea** and paste the wording somewhere private. If copying fails, go to **Your apps** and copy it there. For unsent edits, open each app and copy its text separately. A saved quiz stays in your workspace.

**Keep your idea if the first build is declined.** Return to **Your apps** in the original tab. Under **Keep your app idea**, choose **Copy app idea** and paste it somewhere private. If copying is unavailable, choose **Show text**, copy the selected text yourself, then **Hide text**. This is what you typed in this tab. A different tab or a quiz may have used the request. The receipt cannot restore this text after you reload, leave or sign out.

**First build declined** means no app was created. **Check your first build** means the outcome is still unknown. In either case, use **Refresh saved apps**, then **Review receipt** or **Review credits** and **Get billing help**. Ask the agency to check your original order and balance. Don’t submit again or buy another pack.

Return to **Credits & account**. Confirm that you’re ready to leave only after keeping what you need. Copying text does not send a build, start a payment or confirm that an order is unpaid. If you already paid or you’re unsure, choose **Refresh purchase** on the original receipt. Don’t pay again.

**The first payment check failed after returning from Whop.** Keep the original workspace tab open. Choose **Check original order** to read the existing receipt. This never opens a checkout. If the page says **Check your payment reference**, confirm the original buyer’s account. If the receipt is missing or still unavailable, give your agency the time of the attempt privately. Leave old payment links closed.

**A client came back before payment was confirmed.** Ask the client to sign in with the account that started the purchase. **Waiting for payment confirmation** means the original order is still pending. **Refresh purchase** checks the same receipt. If the order stays pending or the client left checkout unfinished, have the billing responder check the original order before suggesting any next payment step. Leave the saved quiz and workspace intact. Never ask the client to pay a second time as a test.

**My payment is confirmed but I see zero available.** In **Credits & account**, choose **View balance** on the receipt. Look for **Your workspace balance**. When a hold reduces what you can use, the heading changes to **Available after holds**. If the amount is unavailable, refresh before deciding what to do. For example, if your balance is 1,000 credits and all 1,000 are reserved for work in progress, zero are available. Wait for that work to finish and choose **Refresh balance**. If the numbers still look wrong, contact the agency with the receipt reference. Don’t buy the pack again.

In the supervised pilot, a confirmed receipt, usable credits and approval to build are separate checks. When credits are available but approval is pending, ask your agency, then open **Workspace limits → Refresh limits**. **Build your first app** opens **Your apps**. Describe a new idea there, or choose **Resume quiz** to continue a saved quiz. Check the request before submitting it. A balance change alone cannot confirm a refund.

**Have a quiz open after payment?** With a confirmed payment and available credits, choose **Refresh approval** in the quiz. This checks workspace access, the original receipt and your balance without closing the form. Unsaved wording and links stay in the form. Refreshing won’t save the quiz, buy another pack or start a build. If a check fails, retry or contact the agency about the original order. Don’t pay again. After approval, review your links before choosing **Build from template**.

**Two tabs disagree about a payment.** Ask the client to close any old payment page, keep one workspace tab open and refresh the original receipt. Compare the receipt reference, workspace and available balance. Check **Previous purchases** for older orders. If the status is unclear, escalate privately to the payment team before the client tries again.

**Payment processing**, **Payment failed** or **Checkout expired** all mean the client should leave the old payment link closed. Use **Refresh purchase** on the same order. While the page is open it checks a processing payment for up to two minutes. A late confirmation can still appear on the original receipt. For a failure, an expired order or a status that stays unclear, ask the billing responder to check the receipt before another attempt. A payment confirmation alone cannot authorize a supervised build.

### Help a client after a payment reversal

Ask the client to keep unsaved work open and [check available credits and holds](CUSTOMER_AUTH.md#funding-before-a-build) in a separate tab under **Credits & account**. They can read their saved work when new builds pause. A refund can remove the remaining credits from a pack. A dispute can reverse the full grant after some credits were used. Both can show **Payment reversed**. A pending or partial refund can still show **Payment confirmed**.

Ask the client to find the original order under **Credits & account** or **Previous purchases**. If it matches their confirmation, choose **Billing support details → Copy support details**. If copying fails, copy the selected text manually. This copies the account and request references, the time in UTC and any available receipt reference and original quote. Nothing is sent.

The client can share those details privately with the agency contact under **Help**. If the order doesn’t match, ask for the time of the payment attempt instead. Never ask for a payment link, card details or credentials. Keep real client data out of AI chats and agent tools.

Have the authorized payment responder check the original payer, settlement and ledger entries for that workspace. Do not ask the client to pay again to investigate a missing payment. Do not infer a cash refund, amount owed or resolution date from a negative credit balance. The agency cannot move credits between clients or issue refunds through this console.

### Connect a client domain

Your **builder** address is where the agency and clients sign in. An **app** address is where visitors use one published campaign. A **booking or funnel link** is where the campaign sends a prospect. A HighLevel calendar or ClickFunnels funnel link does not grant the app permission to read contacts, save answers or sync form submissions.

| Address | Who manages it | Example |
| --- | --- | --- |
| Builder | Agency and host | `build.youragency.example` |
| Campaign | Signed-in client and DNS administrator | `quiz.client.example` |
| Next step | Client’s booking or funnel administrator | `https://book.client.example/intro` |

The examples above illustrate the roles. Use your actual addresses for live service. A client needs an enabled installation, an active operator, a confirmed publication and room for another domain on that app or workspace. **Buying credits adds no domains.** A client without an allowance can keep using **Open app**. The builder cannot buy or renew a domain, grant an allowance, edit a DNS zone or change the agency login address.

1. In the client’s account open **Your apps**, pick the published campaign, and verify the existing link. Start with a dedicated, unused subdomain. Get the owner’s consent. Record the previous DNS settings privately. Avoid a name used for a website, mail, login or the builder itself.
2. Choose **Custom domains**. Enter the hostname alone without `https://`, `www.`, a port or a path. Confirm **I manage this domain** and choose **Connect domain**. The first working address may become primary automatically. Registration with the app service does not prove ownership.
3. Open **DNS records**. In the DNS provider, copy each record’s type, name, value and TTL. For a subdomain the name displayed is complete. If the provider adds the zone suffix, enter only the portion before it. Set the routing CNAME to DNS only. Stop if a record conflicts. Ask your DNS administrator to review it before replacing anything.
4. Root domains need a provider that supports a root CNAME or equivalent flattening. The displayed `@` and `www` records can affect both sites. DNS ownership and certificate records may arrive later. Follow the current records and use only one validation method for each name. If your host cannot support them, use an unused subdomain. Keep verification records in place for renewal.
5. Choose **Check status** after the records propagate. DNS verification and HTTPS activation are separate. If you switch tabs while checking DNS, choose **Refresh domains** when you return. A working app can outlast a domain removed by a teammate. Once **Visit site** appears, open the exact address in a signed-out browser on desktop and mobile. Verify this client’s brand, every quiz result and the booking destination. Confirm that a visitor cannot open drafts, billing or another client’s data. Only then share it. Use **Make primary** on a working address if needed.
6. To retire an address, arrange an alternate working link and update campaign traffic first. Select **Remove domain**, type the full hostname and choose **Confirm removal**. Verify the address is detached, have the DNS administrator remove stale routing and validation records, and confirm the replacement works. The app and its balance remain. Do not hand off a name with stale records.

If setup stalls, reopen **Custom domains** to read the provider’s current list. An unconfirmed change can block another request. Avoid repeated submissions. Send the agency the app reference, affected hostname, time and current DNS and HTTPS labels through a private channel. Omit cookies, validation values and private keys. Before cancelling access, agree who will maintain each active address and who can remove it. A paused account or suspended installation may need operator help.

## Troubleshooting and maintenance

**A build, edit or publication stops responding.** Return to the same account and open **Your apps**. If offered, use **Check build receipt**, **Check edit receipt** or **Check publication receipt**. Checking looks up the earlier request. It never submits the work again. A confirmed build can still fail later. For publication, wait for **Open app** and verify the result before sharing it.

If a request stays on hold, give support the app or build reference and approximate time with time zone. Keep prompts, passwords and keys private. An explicit decline removes an unfinished first app or restores the previous version. In a supervised trial, stop and contact support. A decline does not renew the trial allowance. On a standard installation, review your access and balance before choosing whether to send a new request. See [operator recovery](HOSTED_PILOT.md#recover-a-build-or-edit) for service requirements.

| Symptom | Next action |
| --- | --- |
| Sign-in loops or secure login is missing | Check the exact hostname, HTTPS, issuer, client, verified email and callback. Start from a fresh browser tab. Keep one login attempt per browser. |
| Client sees the guest list message | [Check the invitation](#invite-or-remove-a-client) and the exact provider account. Ask the client to open a fresh workspace tab and sign in again. Avoid reusing a sign-in attempt started before the invitation. |
| The agency has reached its workspace limit | Confirm available capacity with support. Once confirmed, have the client return with the same verified account and choose **Create workspace** again. Removing an invitation does not delete a workspace. |
| Too many workspaces requested at once | Have the client wait one minute before choosing **Create workspace** again with the same account. Refreshing the page never retries setup. |
| Setup pending, needs review or duplicate account | Choose **Check workspace status**. Ask support to reconcile the original identity, including failures recorded by an older installation. Never clear a hold or create a second account. |
| No packs or no balance | Check activation and creator access. Confirm pack support with the service. A blank balance is unknown. Do not manually grant credits. |
| Paid and approved but unable to send a build or edit | The supervised pilot also checks available credits. Other work can reserve them. Keep the tab open and choose **Refresh credits** below your text. This preserves the unsent text and checks the balance without charging or starting work. If the balance stays unavailable or at zero or below, review **Credits & account** with the agency before doing anything else. Don’t pay again. |
| Pending, failed, expired or duplicate payment | In **Credits & account**, choose **Refresh purchase**. Give support the account reference, receipt reference, UTC time, pack size and original price privately. If there is no receipt, share the request reference privately and [ask the host to check the original request](HOSTED_PILOT.md#trace-a-pack-request-without-a-receipt). Resolve any uncertainty before another payment. |
| Return link differs from the latest receipt | Check the account and workspace. Choose **Return to workspace** and open **Credits & account → Previous purchases**. If the receipt is missing, use the original payment confirmation for support. Avoid rebuying or sharing the checkout link. |
| Payment reversed or partial reversal | Check the balance separately. A dispute or refund can cause a reversal. The receipt shows original totals. A pending or partial refund can still show **Payment confirmed**. Have the billing responder verify the payer, refund amount, credit adjustment and remaining usage before confirming the outcome. |
| App or daily limit reached | Check **Workspace limits**. At the app limit, open an existing app. At the daily limit, wait for the displayed reset or ask the administrator to change the limit. Buying credits won’t raise either limit. |
| New actions paused or limits unavailable | Refresh limits. For a pause, ask the agency to [find your account](#find-a-client-by-account-reference) and review access. If limits still won’t load, contact support before submitting anything. |
| Supervised build failed or cancelled | Keep the saved app and choose **Review credits**. **Check build status** reads the same job. [Contact support](HOSTED_PILOT.md#recover-a-build-or-edit) with the app reference and time before trying again. |
| Build interrupted or uncertain | Refresh the existing app. Keep the operation record. Do not repeat a potentially accepted request. |
| Empty preview | Confirm the exact HTTPS origin is approved for previews and the current job completed. Check frame permissions with the host. |
| Publication stalled, failed or superseded | Refresh the original app. Contact support with the publication reference before reissuing a request. Never substitute another deployment’s URL. |
| Access worked previously but now fails | Check eligibility, identity and credential expiry. A Free workspace credential expires within 30 days, even with paid credits. After expiry, use **Verify your account** and **Confirm renewal** within five minutes. Escalate unresolved, revoked or unavailable access to support. |
| Lost credentials or corrupted storage | Stop writes, retain current files, and restore a consistent backup with the matching key in isolation. Contact support for reviewed key recovery. Do not edit the ledger, rotate a lost key blindly or recreate the creator. |

Hosted administrators can [back up and restore the agency](HOSTED_PILOT.md#back-up-and-restore-the-agency) to a separate private volume. Restored users must sign in again. A hosted restore clears all managed invitations. Check current approvals and pause settings before inviting anyone back. Verify client access, interrupted work and payments with the operator before reopening. For other installations, follow the [offline restore check](CUSTOMER_AUTH.md#offline-restore-check) on a consistent, standalone SQLite snapshot. Preserve the original installation identity. Restrict and audit backup access. For deletion, export, domain changes or offboarding, agree on data handling with the operator and Overskill support. This release has no automated account portability or deletion workflow.

Creators can contact the configured operator at `/help`. Operators can contact [support@overskill.com](mailto:support@overskill.com) with the workspace number, account reference, affected app or receipt, UTC time and sanitized error. Use [sales@overskill.com](mailto:sales@overskill.com) for plans, agreements and capacity.

## Acceptance checks for the host

Use a clean checkout in a POSIX shell before running `npm run setup`. Leave any existing environment files and customer storage in their original checkout. Keep the test environment free of live credentials. The browser suite needs Chromium, WebKit and OpenSSL with `-addext` support.

```sh
npm ci --include=dev
npm run typecheck
npm test
npm run build
npx playwright install chromium webkit
npm run test:e2e
```

The tests use temporary local storage, two isolated browser sessions, signed OIDC responses and simulated operator, credit, generation and publication endpoints. They intercept the preview and never visit payment checkout. A pass establishes starter behavior only.

Before inviting customers, verify the deployed server versions, administrator approval and identity configuration. Run an authorized provider sandbox purchase and renewal, cancellation, duplicate notification, refund, and an isolated creator pack purchase. Confirm exactly one grant, no change to another workspace, safe recovery after interruption, a real build and edit, an accessible published URL for the exact request, and continuity after restart. Verify downgrade and customer support access. Keep the service closed while any required capability is unavailable.
