# Set up a branded builder with a coding agent

Give a coding agent the prompt below in an empty project directory. It needs a terminal and a browser. For an existing product, open that project first and keep the builder in its own directory.

> Set up the Open Overskill white label demo locally using https://github.com/OverskillDev/open-overskill/blob/main/SETUP_WITH_AN_AGENT.md. Run the checks, customize the builder in Admin, test with two separate browser sessions and leave the working demo open. Use sample data wherever my brand details are missing. Keep the demo on loopback. Stop before any live connection, account change, enrollment, payment, message or publication. Report what passed, what was simulated and what I still need for launch.

You can add your preferred builder name, initials, assistant name, support email, colors, audience and design instructions. Use public brand information only. Keep credentials out of the conversation.

## Instructions for the coding agent

### Prepare a private demo

1. Use a clean checkout of [Open Overskill](https://github.com/OverskillDev/open-overskill). Preserve existing edits, configuration and databases. If the folder contains a live installation, make a separate clone for this demo. Do not copy its secrets, identities or storage.
2. Use Node 22.23 or newer, npm and a shell without inherited service credentials or live overrides. Check that port 3577 is available. If another app owns that port, use a separate free loopback port for both the configured origin and the Next.js command. Leave the other app running.
3. In the clean checkout run the following checks. The browser suite requires Chromium and OpenSSL with support for `-addext`.

```sh
npm ci
npm run typecheck
node --test tests/*.cjs
npm run build
npx playwright install chromium
npm run test:e2e
npm run setup
npm run doctor -- --customer
```

4. Check the doctor reports `ready: true`, `demo: true` and `target: "customer"`. Stop on a mismatch and explain the missing or invalid setting by name. Never include credentials in output. Start with `npm run dev` at the default address, or use the same port for both values if you changed it. For example, `OPEN_OVERSKILL_ORIGIN=http://127.0.0.1:3578 npx next dev --hostname 127.0.0.1 -p 3578`.
5. Open [the offer](http://127.0.0.1:3577/white-label). Confirm the page discloses the activation requirement. Stay on the local site. No paid plan is needed for this exercise.

### Give the owner a working example

1. In the first browser profile choose **Explore the console → Explore as Alice → Builder**. Choose **Start with a template** and select the nearest fit. If no brief was provided, choose **Creative studio**, name the builder **Juniper Studio**, use initials **JS**, assistant **Fern** and the example support address **team@example.invalid**. Add a short design instruction such as “Keep headings short and leave wide margins.” Set **Saved apps** to 5 and **Builds per day** to 10. Choose **Save changes** and check that the preview updates.
2. In an independent browser profile open [the creator workspace](http://127.0.0.1:3577/workspace). Check the new brand and [help page](http://127.0.0.1:3577/help). Continue as Bob. Confirm Bob cannot open the administrator controls.
3. In Alice’s **Creators** tab refresh and pause Bob. Confirm a new workspace action is blocked for Bob. Resume Bob and verify both changes in **Activity**. Leave Bob enabled.
4. As Bob, create a demo workspace. Build “A garden planner”, open the sample preview, ask for a calendar, and choose **Publish demo**. Sign out, return as Bob, and reopen the app. Check Alice cannot see it in her own app list. Verify the sign-in page and dashboard fit a phone screen. If a test fails, record the exact step and visible error without customer data.
5. Hand back the offer, console, workspace and help links. Give the owner the command to restart the demo. State which names and limits you chose. Explain that the local preview uses a fixed template and the automated purchase test uses a simulated payment. A functioning demo establishes no entitlement or live deployment.

### Connect an existing product

For a first integration, provide a normal link to the builder's `/workspace` and a link to `/help` on the same configured origin. Keep `/admin` for the designated operator. The console and workspace block iframe embedding. Do not put account IDs, email addresses or credentials in links.

For shared sign-in, register the builder as a separate OpenID Connect client on the approved host. Follow [customer identity and storage](CUSTOMER_AUTH.md) and [the integration guide](http://127.0.0.1:3577/guide). Account ownership comes from the verified issuer and subject. A matching email never authorizes claiming an existing workspace. Follow [component contracts](COMPONENTS.md) for a custom frontend.

### Before moving beyond the demo

Read the [operator handbook](WHITE_LABEL.md) with the owner. Confirm availability, the eligible operator plan, the correct workspace and activation with Sales before paying for this use. The intended plans are Ultra and Enterprise. Production needs an approved operator workspace, a verified domain, private persistent storage, identity configuration and service credentials. Each creator funds a separate workspace through existing credit packs. There is no shared demo balance to transfer.

Leave live configuration to the approved host administrator. Prepare a test checklist for real sign-in, access renewal, isolated workspaces, one confirmed purchase, receipt recovery, refund reconciliation, build, edit, preview, public URL verification and subscription changes. Keep each item open until the relevant environment provides proof.
