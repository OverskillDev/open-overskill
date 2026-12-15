# Set up a branded builder with a coding agent

Unzip the starter and open the `open-overskill` folder containing `package.json` and this guide. If you have no copy yet, open an empty folder instead. Give the following prompt to a coding agent with a terminal and browser.

> Set up the Open Overskill white label demo from my supplied starter. Only if the folder is empty and I supplied no copy, clone https://github.com/OverskillDev/open-overskill.git and enter the new folder. Check for the bundled SETUP_WITH_AN_AGENT.md, agency demo and quiz importer. If anything is missing, stop and report the gap. Never replace my copy or switch branches. Follow the bundled guide to run the checks, customize the builder in Admin and try a quiz with two isolated clients. Use sample data. Leave the demo open on loopback. Stop before any live connection, account change, enrollment, payment, message or public launch. Report what passed, what was simulated and what remains for launch.

You can add your builder name, initials, a public PNG or JPEG logo, hex color, assistant name, support email, audience and design instructions. Use public brand information only. Keep credentials out of the conversation.

## Tools for agents

**Start with the free demo.** You can save a brand and assign the working quiz to sample clients. Sign-in, generation, billing and publication are simulated. The paid pilot is closed. The agency would host the builder on its own domain with Powered by Overskill attribution. Each client would fund its own workspace. Overskill would run generation and host published apps.

Use the [agent index](llms.txt), [repository instructions](AGENTS.md) and [Open Overskill skill](skills/open-overskill/SKILL.md) from this checkout. The skill folder can also be loaded in an Agent Skills client. If you install it away from the source, start your agent in the matching starter folder. No invitation code is needed for this repository.

### Check the running demo

After **Prepare a private demo** below, read [the local API contract](openapi.json). Run this in another terminal against the same loopback port.

```sh
curl --fail --silent --show-error http://127.0.0.1:3577/api/agent/setup
```

Expect version 1, mode `demo`, `liveActions: false`, and paths to the example, Admin, workspace and Help. Stop if the status, origin or mode differs. A 404 can mean the wrong origin or version. This check reads no accounts. It cannot establish who has access or what is saved. Use `/llms.txt` and `/openapi.json` on the same local origin for discovery. There is no public account-management API on the invitation site.

### Save a local brand with a terminal

Use the normal setup steps first. With the demo running, preview a configuration. Replace the fictional details with public brand information only.

```sh
brand='{"name":"Summit Studio","mark":"SS","assistant":"Fern","customColor":"#341c72","support":"team@example.invalid","appLimit":5,"dailyLimit":10}'
printf '%s' "$brand" | npm run --silent agent:brand
```

The JSON report lists the supplied and defaulted fields. Use `{}` to preview the full Forma Studio example. Optional fields are `name` (36 characters), `mark` (3), `assistant` (28), `welcome` (80), `customColor` (six-digit hex with #), `support` (public email), `instructions` (500), `appLimit` (1–100) and `dailyLimit` (1–1000). Design instructions can accompany a future build. Use single-line public text. Keep logos out of JSON. A public PNG or JPEG can be uploaded in Admin.

When the user requested local setup and the plan is correct, save it once. The command uses Playwright Chromium and the same Admin form as Alice.

```sh
printf '%s' "$brand" | npm run --silent agent:brand -- --apply
```

For a different local port, append `-- --port 3578` to the preview or `--port 3578` after `--apply`. A successful save reports `saved`. A matching saved brand reports `unchanged`. If the installation has other saved changes, `preserve` means leave it intact and review Admin. On `error`, inspect the form before retrying. Both of these last outcomes return a nonzero exit code. The tool never accepts a remote URL. Reopen the returned workspace and Help links. Confirm the name, support link, color and attribution before proceeding to the quiz.

### Give the owner a reusable brand

After confirming the brand in the local demo, open **Admin → Builder → Move a brand between builders → Download brand** as Alice. Keep the resulting `builder-brand.json` with the offline quiz. Give the owner the file locations and list the appearance fields you verified. Use only public text. Keep the original artwork separate.

The owner can [preview that brand in another builder](WHITE_LABEL.md#move-a-brand-between-builders). The file leaves the destination logo, support mailbox, design instructions, limits, client data and access unchanged. Never copy the demo database, configuration or credentials into an installation. Stop before any hosted change.

For an approved private agency pilot, give the owner the [host’s first installation checklist](HOSTED_PILOT.md#first-installation-only). The service operator runs the four agency checks. Ask them to confirm that the two named clients and supervised buyer are configured with no offer. A managed invitation alone does not confirm a spending limit. Leave the runtime settings, customer identifiers and credentials with the host.

If the host reports a failed plan check, ask only for `reason` and `nextAction`. Use the [first installation table](HOSTED_PILOT.md#first-installation-only) to explain who can resolve it. Stop there. Never retry a purchase or assume an agency plan funds a client. For approved pilots, prepare separate instructions for **Pack review** and **Quiz only**. Both can save a quiz for free. Only the named buyer can review prices. Leave invitations, verification and paid actions to people.

### Optional MCP server

A client with local stdio support can start the installed server with `npm run --silent mcp` from the starter folder. Alternatively, replace the example absolute path in the following client configuration. No key, remote connection, shell plugin or paid subscription is needed.

```json
{
  "mcpServers": {
    "open-overskill": {
      "command": "node",
      "args": ["/absolute/path/to/open-overskill/scripts/agency-mcp.mjs"]
    }
  }
}
```

| Tool | Sample arguments | Result |
| --- | --- | --- |
| `agency_capabilities` | `{}` | What works locally, what is simulated and which guides are available |
| `read_agency_guide` | `{"guide":"SETUP_WITH_AN_AGENT.md","section":"Prepare a private demo"}` | A section of a bundled guide. For a long guide, omit the section to get its outline. |
| `plan_agency_setup` | `{"name":"Summit Studio","mark":"SS"}` | A proposed brand, commands and acceptance checks. Pass only its `settings` object to the CLI. |

Use `read_agency_guide` to follow the handoff from the agency to its host. Ask for `agency_capabilities` first to see which guides your copy includes.

| Task | `guide` | `section` |
| --- | --- | --- |
| Test the quiz with two sample clients | `EXAMPLES.md` | `Run an agency with two clients` |
| Explain who can sign in and who can invite clients | `CUSTOMER_AUTH.md` | `Invite the first agency clients` |
| Give the host the public checklist for an approved installation | `HOSTED_PILOT.md` | `First installation only` |

The MCP server cannot execute commands, open a customer account or save a brand. Stop it by disconnecting the client. If it fails to start, check the absolute script path, Node version and installation of development dependencies. Use the terminal or browser walkthrough if your agent has no MCP client.

## Instructions for the coding agent

### Prepare a private demo

1. Work from the same revision as this guide. Confirm `components/AgencyExample.tsx`, `app/admin/TemplateEditor.tsx` and the `setup` and `dev` scripts in `package.json` are present. If anything is missing, report the gap and request the full starter. Never switch to `main` to fill gaps. For an existing installation, use a fresh extraction of the same release. Leave its edits, configuration and databases untouched.
2. Use Node 22.23 or newer, npm and a shell without inherited service credentials or live overrides. Check that port 3577 is available. If another app owns it, leave that app running and choose a free loopback port.
3. Use a clean checkout and a POSIX shell. Run the checks before setup creates `.env.local`. If you already configured a demo, run the checks in a separate clean copy. The browser suite requires Chromium, WebKit and OpenSSL with support for `-addext`.

```sh
npm ci --include=dev
npm run typecheck
npm test
npm run build
npx playwright install chromium webkit
npm run test:e2e
npm run setup
```

4. If using an alternate port such as 3578, first run `export OPEN_OVERSKILL_ORIGIN=http://127.0.0.1:3578`. Run `npm run doctor -- --customer` and check for `ready: true`, `demo: true` and `target: "customer"`. Stop on a mismatch and report the missing or invalid setting by name. Never print credentials.
5. Start the server in that same shell with `npm run dev` for port 3577 or `npx next dev --hostname 127.0.0.1 -p 3578` for the example alternate port. Use the chosen port in every local link. Check [the agency demo](http://127.0.0.1:3577/?example=agency#agency) for **One template, two client quizzes** and [the offer](http://127.0.0.1:3577/white-label) for the activation requirement. Stay on the local site.

### Give the owner a working example

If you used the branding command, verify your saved settings in step 2 and keep them. Continue with the quiz steps even if you saved a brand.

**Changing the sample name won’t rename the saved builder.** Keep the original preview tab open while you configure the brand in Admin.

1. In the agency demo, expand **Edit this client’s quiz**. Follow the [quiz walkthrough](EXAMPLES.md#take-a-quiz-from-the-preview-to-a-client) to edit Northwind’s **First appointment** quiz, check that **Cedar Fitness** kept its wording and return to **Northwind Design**. Choose **Download offline quiz**. Play `northwind-design-first-appointment.html` in a browser and keep the original file for step 4. It cannot book an appointment. Both clients are fictional. Reloading clears preview edits.
2. Choose **Open agency admin** to open [quiz setup](http://127.0.0.1:3577/admin?example=agency&walkthrough=quiz) in a new tab. Preview edits stay in the original tab. Nothing transfers automatically. Choose **Explore as Alice** if prompted. If a brand is already saved, keep it and proceed to step 3. For a new builder, choose **Load Forma Studio**. Apply the owner’s public brand and logo if supplied. Otherwise use **Forma Studio**, **FS**, **Fern**, `team@example.invalid` and `#341c72`. Add a short design instruction, set **Saved apps** to 5 and **Builds per day** to 10, then **Save changes**.
3. In a separate private browser profile open [the workspace](http://127.0.0.1:3577/workspace) and [Help](http://127.0.0.1:3577/help). Check the logo or initials, accent, support email and attribution on desktop and phone. Choose **Continue as Bob**. Verify Bob cannot open Admin controls. As Alice, choose **Creators → Refresh creators** and pause Bob. Confirm Bob cannot create a workspace, resume him and verify both changes in **Activity**.
4. Reload Bob’s workspace, choose **Create demo workspace** and find the full account reference in **Credits & account**. Return to **Builder** in Alice’s Admin tab. Choose **Continue to Templates → Import quiz** and open the original HTML download. In **Review imported quiz**, check the template name and edited headline. Confirm the draft has no audience. Choose **Selected creators**, match Bob’s full reference and check only **Bob Demo**. Choose **Publish template**. **All active creators** would also include future clients.
5. In Bob’s workspace, open **Your apps** and choose **Refresh templates**. Open **First appointment** under **Campaign templates** or use the name Alice saved. Use *Northwind Design* and `https://book.example.com/northwind`. Choose **Build from template**. Try each answer, choose **Edit campaign**, change **Question** and choose **Apply changes**. Review the preview, choose **Publish demo** and confirm the edit survives signing out and back in.
6. In another profile, create Cara’s demo workspace. Confirm Bob’s app and private template are absent. As Alice, create a second quiz and publish it to Cara alone using her account reference. As Cara, build it for *Cedar Fitness* with `https://funnel.example.com/cedar`. Check both dashboards on a phone. Each creator should see only their own app. Record any failed step and visible error without customer data.
7. Give the owner the offer, console, workspace and help links and the restart command for the chosen port. Report the brand and limits you saved. The installation keeps the brand, published templates and apps locally. The demo simulates generation and the automated checkout test simulates payment. Neither establishes live access or deployment.

**File compatibility.** Keep this exercise local. This version accepts the original offline quiz in either demo or hosted Admin. If the file doesn’t open, record the failure. To try JSON separately, return to Northwind’s original tab and choose **Edit this client’s quiz → Need a JSON file? → Download quiz data (JSON)**. Both versions can use `consultation-first-appointment.quiz.json` and quiz JSON from the template library. Older installations may accept JSON only.

### Connect an existing product

For a first integration, provide a normal link to the builder's `/workspace` and a link to `/help` on the same configured origin. Keep `/admin` for the designated operator. The console and workspace block iframe embedding. Do not put account IDs, email addresses or credentials in links.

For shared sign-in, register the builder as a separate OpenID Connect client on the approved host. Follow [customer identity and storage](CUSTOMER_AUTH.md) and [the integration guide](http://127.0.0.1:3577/guide). Account ownership comes from the verified issuer and subject. A matching email never authorizes claiming an existing workspace. Follow [component contracts](COMPONENTS.md) for a custom frontend.

### Before moving beyond the demo

Read the [operator handbook](WHITE_LABEL.md) with the owner. Confirm availability, the eligible operator plan, the correct workspace and activation with Sales before paying for this use. The intended plans are Ultra and Enterprise. Production needs an approved operator workspace, a verified domain, private persistent storage, identity configuration and service credentials. Each creator funds a separate workspace through existing credit packs. There is no shared demo balance to transfer.

Leave live configuration to the approved host administrator. Prepare a test checklist for real sign-in, access renewal, isolated workspaces, one confirmed purchase, receipt recovery, refund reconciliation, build, edit, preview, public URL verification and subscription changes. Keep each item open until the relevant environment provides proof.
