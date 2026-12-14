# Run your first white-label builder

Try a branded builder from both sides. Alice runs the installation. Bob builds an app for his audience. The three examples use fictional data, scripted edits and a private demo preview. No account, API key, card or live generation is needed.

## Pick a use case

Start at [openoverskill.com](https://openoverskill.com/#examples) to preview all three examples without installing anything. To save a brand and try the operator and creator workflows, run the local demo below.

| Builder | What a creator makes | What to try in the app | Suggested edit |
| --- | --- | --- | --- |
| [Crumb Studio](http://127.0.0.1:3577/?example=academy#examples) for course creators | The Bread Club member portal | Mark a Sourdough 101 lesson complete and open the Thursday bake-along | Add a weekly bake tracker |
| [Forma Studio](http://127.0.0.1:3577/?example=agency#examples) for agencies | Brand launch review portal | Approve artwork or request changes | Add a delivery checklist |
| [Rally Studio](http://127.0.0.1:3577/?example=coaching#examples) for coaches | Coaching calendar | Pick an example appointment time | Add a session prep checklist |

The links above open your own local server once it is running. On the overview, use the tabs or arrow keys to switch examples. Select the pencil to preview a name. **Try this edit** changes the sample. **Copy example link** shares the selected example only. A loopback link works only for someone running a local copy at the same address. Preview names, decisions, bookings and checkmarks are temporary. No message is sent or appointment booked.

## Start a clean demo

Use Node.js 22.23 or later. Start in a new folder with no live service configuration or credentials. Leave any existing installation and its storage alone.

```sh
git clone https://github.com/OverskillDev/open-overskill.git
cd open-overskill
npm ci
npm run setup
npm run doctor -- --customer
```

Check that the doctor says `ready: true`, `demo: true` and `target: "customer"` in its JSON output. If it reports live mode, stop and check your shell and local configuration. Then run `npm run dev` and open [the overview](http://127.0.0.1:3577/). The setup command preserves an existing configuration. Use exactly the same host and port in each window.

## 1. Set up the operator

1. In a regular browser window choose **Course creators → Set up this example**. You can also go directly to [the Crumb Studio setup](http://127.0.0.1:3577/admin?example=academy).
2. Choose **Explore as Alice** and **Load Crumb Studio**. Review the preview, assistant name, design instructions, initials and color. Loading fills a draft. It leaves the help address and existing limits alone.
3. Set a public help address such as `help@example.invalid`. Allow at least one saved app and two daily builds for the walkthrough. Choose **Save changes**. This applies to the whole demo installation. Note your earlier settings if you want to restore them.
4. Leave Alice signed in. In a separate private window open [the creator workspace](http://127.0.0.1:3577/workspace). Confirm the Crumb Studio name and headline before continuing.

## 2. Make a member app as Bob

1. Choose **Continue as Bob** and **Create demo workspace**. Returning creators can go straight to their apps. Demo credits have no monetary value.
2. Choose **The Bread Club** below the prompt. Leave the suggested text unchanged and choose **Build app**. The preview shows the lesson, member club and live session. Mark the lesson complete.
3. Choose **Try example edit**. Review the request to add a weekly bake tracker and use the arrow labeled **Send app changes**. Check that the tracker appears with three tasks. The demo supports the suggested change. Other text is saved but cannot generate custom features.
4. Choose **Publish demo → Open demo**. The link opens a private sample in Bob’s session. Copy its address into Alice’s window to verify it cannot open Bob’s app. It should also be unavailable after Bob signs out.
5. Sign in as Bob again and reopen **The Bread Club** under **Your apps**. The guided edit and publication state persist. Individual sample checkmarks reset. Use **Credits & account** to inspect usage and **Help** to verify the support address.

## 3. Manage access and repeat

In Alice’s **Admin → Creators**, match Bob’s identifier and choose **Pause**. In Bob’s window attempt a new action and confirm it is refused. Choose **Resume** as Alice and retry as Bob. Check **Activity**. Pausing preserves existing apps and balances. It does not cancel previously opened payment links or revoke identity-provider access.

To try another brand, select it on the overview and repeat the draft and save steps as Alice. Refresh Bob’s window, start a new app and use the matching suggested prompt. One installation has one operator brand. For independent real customers use separate installations, storage and verified sign-in. A new brand does not move or delete any saved app.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| No Alice or Bob button | Use the loopback demo. Sign out or open a fresh profile. Public example pages do not provide customer accounts. |
| Port already in use | Leave the existing process alone. Use a free port for both the origin and server, for example `OPEN_OVERSKILL_ORIGIN=http://127.0.0.1:3578 npx next dev --hostname 127.0.0.1 -p 3578`. Substitute that port in the links. |
| Generic preview | Start a new app and use the exact suggested prompt. Custom text uses a generic template. |
| Missing setup button | Open the selected example from the overview in a demo installation. Check Alice’s session and the example identifier. |
| No changes after loading | Save the reviewed draft in Admin and reload the creator window. A daily limit must cover both build and edit. |
| Need to stop or start over | Press Control-C in the server terminal. Restart with `npm run dev` to keep your work. For an empty demo, use a separate checkout and unused data directory. |

## Verify and package

After `npm ci`, run `npm run typecheck`, `node --test tests/*.test.cjs`, `npm run build`, `npx playwright install chromium` and `npm run test:e2e`. The browser tests use isolated temporary servers, fictional identities and simulated provider responses. See [setup with a coding agent](SETUP_WITH_AN_AGENT.md) for prerequisites.

To package only the interactive overview, run `npm run build:showcase -- /absolute/path/to/a-new-folder` after installation. The parent directory must exist. Verify the generated files with `SHOWCASE_DIR=/absolute/path/to/a-new-folder node --test tests/static-showcase.e2e.mjs`. Use a static HTTP server for that output. It contains no sign-in, server, customer data, payment routes or generation. Its metadata and links identify the Open Overskill reference. Change the canonical URL, share card and brand before adapting the page for a different organization.

For hosted operation, review [the operator handbook](WHITE_LABEL.md), [identity and storage](CUSTOMER_AUTH.md) and [the integration components](COMPONENTS.md). Live generation, runtime and billing are managed services. Confirm availability and approval with Sales before purchasing for this purpose. The starter uses per-creator credit packs and retains attribution. A local demo does not grant resale rights.
