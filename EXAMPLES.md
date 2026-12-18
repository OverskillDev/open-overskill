# Run your first white-label builder

Try a branded builder from both sides. Alice runs the installation. Bob and Cara are independent clients. The examples use fictional data and private demo previews. No account, API key, card or live generation is needed.

## Take a quiz from the preview to a client

**Already downloaded a quiz?** Keep the original HTML file from **Download offline quiz**. You can play it without the builder. To give a sample client access, [start a clean demo](#start-a-clean-demo), then [open quiz setup as the agency](http://127.0.0.1:3577/admin?example=agency&walkthrough=quiz). Skip to step 5 and use your file in step 7. The import copies the wording. You choose the brand, client and destinations in your own installation.

If your file is `cedar-fitness-first-appointment.html`, you already have the gym quiz. Try **I want a workout plan**. You should see a one-on-one session. The original file shows sample times. The client’s local demo shows the address you set without opening it. Neither creates an appointment.

**Starting from scratch?** Follow all eight steps with the design studio.

[Start a clean demo](#start-a-clean-demo) and open [One template, two client quizzes](http://127.0.0.1:3577/?example=agency#agency). Peak and Cedar are fictional examples. **Changing the sample name won’t rename your saved builder.** Reloading the preview clears your edits. The brand you save in Admin, templates you publish and apps you build stay in your local installation.

1. With **Peak Athletics** selected, expand **Edit this client’s quiz**. Keep **First appointment** as the starting template. Set **Quiz headline** to *Find your first class* and **Button text** to *Choose a time*. To tailor the example, change **Quiz question** and open **Edit answers and results**. Give each answer a different label and write the recommendation that should appear when someone picks it. All three results use the same button. Changing its wording keeps the sample times.
2. Pick an answer, click **Choose a time**, then select **Tuesday at 10 am**. You’ll see the time you picked. The quiz books no appointment and sends nothing to a CRM. On a phone, **Try quiz** takes you to the preview and **Go to editor** takes you back.
3. Switch to **Cedar Fitness**. Check that its gym quiz still has its original wording. Return to **Peak Athletics** and check your headline.
4. Choose **Download offline quiz**. Keep `peak-athletics-first-appointment.html`. You can open it in a browser to play the quiz and see the builder and client names. Use this same unmodified file for the local import.
5. If you’re in the preview, choose **Open agency admin** to open [quiz setup](http://127.0.0.1:3577/admin?example=agency&walkthrough=quiz) in a new tab. Nothing transfers automatically. In Admin, choose **Explore as Alice**, then **Load Forma Studio → Save changes** or keep your existing saved brand.
6. In a separate private browser profile, open the [workspace](http://127.0.0.1:3577/workspace) and choose **Continue as Bob → Create demo workspace**. Find Bob’s full account reference in **Credits & account**.
7. Return to Alice’s Admin tab. Choose **Continue to Templates → Import quiz** and open your original HTML download. In **Review imported quiz**, check the template name and headline against your file. For Peak, look for *Find your first class*. Remove any private details in the wording. The draft has no audience. Choose **Selected creators**, match Bob’s full reference and check only **Bob Demo**. Choose **Publish template**. **All active creators** would include future clients.
8. As Alice, choose **Copy quiz link** next to the published template. In Bob’s browser, open that link in a new tab. In **Shared quiz**, check the title and version, then choose **Try this quiz**. If the link was shortened, choose **Your apps → Refresh templates** and find **First appointment** or the name Alice saved under **Campaign templates**. Use the matching example below. To save before you have a calendar, enter the business name, leave the main link blank and choose **Save for later**. When **Quiz saved** appears, sign out. Return as Bob and choose **Resume quiz**.

9. Enter the business name and match the main button to its destination.
   - For **Funnel health check**, choose **Use sample checklist**. Choose **Build from template**. Try every answer. Each **Get the funnel checklist** button should open the same three steps.
   - For **First appointment**, choose **Appointment calendar** under **Sample destination**. Choose **Build from template**. Try each answer and select a time. No appointment is made.
   - If you rewrote the button, choose the sample that fits your wording. You can give individual answers their own buttons under **Links by answer**. These practice screens stay inside the demo.
10. Choose **Publish demo → Open demo**. Reopen the saved app from **Your apps**. In a separate profile, create Cara’s demo workspace and confirm she cannot see the template or open Bob’s app.

**Which file works where?** You can play the original file from **Download offline quiz** and use that same file in **Admin → Templates → Import quiz** in this version. Check the name first. Use `cedar-fitness-first-appointment.html` for Cedar or `peak-athletics-first-appointment.html` for Peak. If an older builder asks for JSON, open **Edit this client’s quiz**. Choose **Need a JSON file?** in the local demo or **Developer export · Quiz JSON** on the preview site, then **Download quiz data (JSON)**. Peak’s file is `consultation-first-appointment.quiz.json` and Cedar’s is `fitness-first-appointment.quiz.json`. Both local and hosted Admin accept quiz JSON, including files downloaded from the template library.

**What changes?** Import copies the quiz wording into a new draft. The original file stays as it was. Branding, client names, selected answers, accounts, domains and booking or CRM links stay out of the import. Anything you type into the wording itself carries over.

**How would the gym get an actual booking?** Both the on-screen quiz and the downloaded file use the same sample times. Switching clients clears your time selection. The file keeps the wording, so you can play again offline. For an approved live app, the gym would choose its own HighLevel calendar or ClickFunnels page, check each answer’s link, publish the app and verify a test booking in the right account. The visitor finishes on that page. A link alone cannot connect accounts or sync quiz answers. [Check where leads arrive](WHITE_LABEL.md#verify-where-leads-arrive).

For a second campaign shared with both clients, follow [the next agency exercise](#run-an-agency-with-two-clients).

## Pick a use case

[Start the local demo](#start-a-clean-demo) to try the examples, save a brand and explore the operator and creator workflows.

| Builder | What a creator makes | What to try in the app | Suggested edit |
| --- | --- | --- | --- |
| [Crumb Studio](http://127.0.0.1:3577/?example=academy#examples) for course creators | The Bread Club member portal | Mark a Sourdough 101 lesson complete and open the Thursday bake-along | Add a weekly bake tracker |
| [Forma Studio](http://127.0.0.1:3577/?example=agency#examples) for agencies | Brand launch review portal | Approve artwork or request changes | Add a delivery checklist |
| [Rally Studio](http://127.0.0.1:3577/?example=coaching#examples) for coaches | Coaching calendar | Pick an example appointment time | Add a session prep checklist |

The links above open your own local server once it is running. On the overview, use the tabs or arrow keys to switch examples. Select the pencil to preview a name. **Try this edit** changes the sample. **Copy example link** shares the selected example only. A loopback link works only for someone running a local copy at the same address. Preview names, decisions, bookings and checkmarks are temporary. No message is sent or appointment booked.

## Start a clean demo

Use Node.js 22.23 or later. Run these commands from a clean checkout of the starter version that includes this walkthrough, with no live service configuration or credentials. Leave any existing installation and its storage alone.

```sh
npm ci --include=dev
npm run setup
npm run doctor -- --customer
```

Check that the doctor says `ready: true`, `demo: true` and `target: "customer"` in its JSON output. If it reports live mode, stop and check your shell and local configuration. Then run `npm run dev` and open [the overview](http://127.0.0.1:3577/). The setup command preserves an existing configuration. Use exactly the same host and port in each window.

## Run an agency with two clients

Use a local build that includes the **Templates** tab. Use three browser profiles or keep Alice in one browser and switch between Bob and Cara by signing out in a second browser. Tabs in one profile share a sign-in.

1. **As Alice**, open [agency setup](http://127.0.0.1:3577/admin?example=agency&walkthrough=quiz). Choose **Explore as Alice** if prompted. Keep your saved brand or choose **Load Forma Studio**. For the sample, try **Upload logo** with a small square PNG or JPEG, enter `#341C72` in **Brand hex color** and set **Support email** to `help@example.invalid`. Allow at least two daily builds per client. Review the preview and choose **Save changes**. In a private window check the [builder](http://127.0.0.1:3577/workspace) and the email link in [Help](http://127.0.0.1:3577/help). The sample address cannot receive mail.
2. Choose **Continue to Templates → New template**. Name it *Growth strategy quiz*. Change the headline to *Find your growth strategy*. Try **Book more calls** in the visitor preview. For this shared sample, choose **All active creators** and **Publish template**. Anyone with an active creator workspace can use it, including future clients.
3. **As Bob**, open [the builder](http://127.0.0.1:3577/workspace) and choose **Continue as Bob → Create demo workspace** if needed. Returning creators can open **Your apps**. Choose *Growth strategy quiz* under **Campaign templates**. Enter *Northwind Design*, choose Lagoon and use `https://book.example.com/northwind`. Personalize the question and choose **Build from template**.
4. Choose an answer in the app preview. Expand **Book a strategy call** to check the destination. Choose **Publish demo → Open demo**. This is a private sample. Copy that address into Alice’s browser and confirm it is unavailable.
5. **As Cara**, repeat with *Cedar Fitness*, Peach and `https://funnel.example.com/cedar`. Confirm only Cara’s copy appears in **Your apps**. Neither demo sends answers, opens a booking site or contacts a CRM.
6. **As Alice**, edit the quiz headline. Choose **Selected creators** and check Cara’s account reference. Publish version 2. Choose **Refresh templates** in each client’s workspace. Only Cara should see the new version under **Your apps**. Both saved apps keep the original headline. Withdraw the template and confirm it disappears from both clients’ pickers.
7. **As Bob**, open the original app and choose **Edit campaign**. Change the link to `https://book.example.com/revised` and choose **Apply changes**. Check the destination and publish the demo again. In Bob’s workspace, choose **Open demo** and check the new destination. If refreshing a preview tab asks you to reopen the demo, close just that tab. In **Your apps**, open the saved app and choose **Open demo** again. If you have unpublished changes, choose **Previous demo**. You don’t need to publish again. Sign out and back in. Bob’s edit should remain. Cara’s destination should be unchanged.
8. **As Bob**, choose **Custom domains** on the published demo, enter `quiz.northwind.test`, confirm **I manage this domain** and choose **Connect domain**. Inspect the sample CNAME, select **Simulate verification** and then **Make primary**. Reopen the app after signing in again. The demo models one address per client workspace. It never creates a public hostname. To free the example slot, select **Remove domain**, type the exact name and confirm. Cara’s workspace has its own independent slot.

If someone joins while the template editor is open, choose **Refresh accounts**. If a build is refused after a template or campaign changed, refresh the workspace or app, check the current version and link, then decide whether to submit again. Live generation uses credits. [See the operator handbook](WHITE_LABEL.md#share-agency-templates) for scope and recovery.

### Update one quiz for two clients with a coding agent

An agency can improve one quiz without rebuilding every client’s copy. Use three local browser profiles. The demo simulates generation, credits and publication. It sends no messages, leads or payments.

1. In a [clean demo](#start-a-clean-demo), sign in as Alice. Save the agency brand. In **Admin → Templates**, customize **First appointment** and share it with both sample clients. Keep the template name.
2. As Bob and Cara, each build a copy. Give them different business names, questions and sample destinations. In Bob’s quiz, set a custom button for the first answer. Publish both demos and keep each address open in its own profile.
3. As Alice, choose **Download** on the library row. Check the wording for private details. Give only the public wording to your coding agent. Try this request.

> Prepare a revision of this quiz using the bundled agency guide. Change the question to “What would help you start?” Swap the first two answers, keeping each result with its answer. Give me a new quiz JSON file and show me the changes. Stop before importing, choosing recipients, sending anything or publishing.

4. Follow [Review an update from a file](WHITE_LABEL.md#review-an-update-from-a-file). Check the reordered answers, keep the same audience and publish version 2. Both existing demo addresses should still show version 1.
5. Choose **Copy quiz link** and open it in each client profile. In Bob’s profile, choose **Open existing quiz → Review template update**. Keep his question and reassign his custom button to the answer that moved. Check the destinations, apply the update and inspect the preview. The existing demo still shows version 1 until Bob chooses **Publish demo** again.
6. Reopen both original addresses. Bob’s quiz should have the new answer order and the original destination for each answer. Cara’s quiz should be unchanged. Neither client can open the other’s demo address.

### Practice a lead handoff without connecting accounts

In the free local demo, use the **First appointment** template as a starting point for *Funnel review*. As Alice, choose **Customize First appointment**. Set **Template name** to *Funnel review* and **Button text** to *Check appointment times*. Set the headline to *Find your next step* and ask *How can we help with your funnel?* Prepare these answers and results. Publish the template to your sample client.

| Answer | Result | Client’s button | Sample destination |
| --- | --- | --- | --- |
| I need help deciding | Tell us what you want to achieve. | Tell us about your project | Lead intake |
| I want a consultation | Choose a time to talk about your goals. | Check appointment times | Appointment calendar |
| I have a funnel | Start with a review of your existing funnel. | Review the intro session | Offer page |

1. In Bob’s workspace, choose **Funnel review**. Enter *Northwind Design*. Choose **Use sample buttons**. This fills the main calendar link and gives each answer its own button. Nothing is built or sent yet.
2. Under **Links by answer**, check the destinations against the table. Personalize the first and last button text. To set up manually, choose **Appointment calendar** as the main **Sample destination**, check the first and last answers and give each the button and destination in the table. The unchecked middle answer uses the main button.
3. Choose **Build from template**. Try each answer in the preview, then choose **Publish demo → Open demo**. Check the fictional contact, sample appointment times and sample order. No data goes to HighLevel or ClickFunnels. No checkout runs.
4. Choose **Edit campaign**. Under **Links by answer**, change the last button to *Get the funnel checklist* and select **Funnel checklist**. Choose **Apply changes**. Confirm that the new preview shows three steps and the previous demo still shows the offer. Publish the demo again, sign out, return as Bob and check **Your apps → Open demo**.

Each sample is part of the local preview. To send real visitors to your client’s own form, calendar or funnel, [replace the sample links and verify the destination](WHITE_LABEL.md#verify-where-leads-arrive).

## Reuse an agency progress tracker

A home services agency wants the contractors it serves to handle routine changes themselves. The agency runs one builder under its brand. Two clients start from the same checklist. Summit Roofing changes when an estimator visits. Valley Exteriors changes which samples a homeowner should choose.

### Share one checklist with two clients

1. [Start a clean demo](#start-a-clean-demo). In [Admin](http://127.0.0.1:3577/admin?example=agency), choose **Explore as Alice → Load Forma Studio → Save changes**. In two separate browser profiles, open [Your apps](http://127.0.0.1:3577/workspace). Continue as Bob in one and Cara in the other. Choose **Create demo workspace** for each if needed. Use fictional details throughout.
2. Back as Alice, reload Admin and open **Trackers → New tracker**. For **Tracker title**, enter *Get ready for your estimate*. Enter the following three lines under **Steps**.

   ```text
   Pick two days for a visit
   List the projects you want to discuss
   Write down a question for your estimator
   ```

3. Check the preview and select only Bob. Choose **Share tracker**. In each client workspace choose **Refresh templates**. Only Bob should see **Agency trackers**. As Alice, edit the tracker, keep Bob selected, add Cara and choose **Share new version**. Refresh in both accounts. Both should see version 2. No message or invitation is sent.
4. Each client chooses **Use tracker**, enters *Summit Roofing* or *Valley Exteriors* and chooses **Use in new app**. Review the wording. Nothing builds until **Build app**. Test the preview, then **Publish demo → Open demo**. Try the last step first and choose **Start again**.
5. For a second month, choose **Edit tracker** in each app. Bob changes step one to *Choose a weekday evening for your visit*. Cara changes the final step to *Pick two material samples to discuss*. Keep the opening line, Client and Title. Choose **Send app changes**. Compare the preview with **Previous demo** before publishing each update. The other client’s app should stay unchanged.
6. As Alice, choose **Withdraw** and confirm. **Refresh templates** removes the starting point for both clients. Sign out and return to the same client account to reopen its app. Its edits and last published demo stay available. The agency cannot open either client’s private demo from Admin.

### Import or reuse an existing tracker

In **Admin → Trackers**, choose **Import tracker** to review a `.tracker.txt` file from **Save tracker prompt** on the invitation demo. Or save the text below as `estimate.tracker.txt` and import it. Keep the line `Client: Sample Client` unchanged. Each client adds their own name later. A file imports as an unshared draft. Check the title and every step for identifying details before selecting recipients. An operator can keep up to 12 trackers in this local library. Use a title of up to 47 characters and 2–6 different plain-text steps of up to 90 characters each. For a built app the client name and title together must fit in 60 characters.

```text
Build a progress tracker.
Client: Sample Client
Title: Get ready for your estimate
- Pick two days for a visit
- List the projects you want to discuss
- Write down a question for your estimator
```

For a single manual copy, choose **Reuse tracker** in an existing app. The client field resets to *Sample Client*. Names inside the title or steps do not reset. Review the text before giving it to anyone. Paste it into a new app and change the client name. **Progress tracker** in **Your apps** also starts a standalone practice checklist.

**If a version changed** while you had the prompt open, your old draft stays on screen. Keep a copy of any edits you need. Choose **Refresh templates**. Use the updated version if it is still shared and review your changes before building. New versions never update existing apps automatically. A withdrawal cannot take back text somebody already copied.

Try the same exercise as an academy licensing a course to instructors. Replace the contractor steps with *Pick a lesson*, *Run a practice session* and *Review learner feedback*. Ask whether instructors would update their own copies next month or simply want a finished link.

**What persists?** The local builder saves the app and the last published version. Checkmarks reset on reload. The demo link works only in the creator’s session. This exercise uses a fixed format, simulated generation and no AI credits. It sends no member data to a CRM and makes no live site, booking or payment.

## Run a monthly membership review

Suppose your agency helps gyms turn inquiries into memberships. Each month you review one gym’s numbers, choose one change to try and give that gym its own follow-up quiz. You run the builder. The gym controls its copy. Visitors see the quiz.

1. [Start a clean demo](#start-a-clean-demo). Follow the [agency setup](#run-an-agency-with-two-clients) to save the builder brand as Alice and create separate sample workspaces as Bob and Cara. For this exercise, skip the shared Growth strategy quiz.
2. As Alice, open **Admin → Templates → Monthly membership review**. Choose **Load sample counts**. Of 120 leads, 96 booked, 54 attended and 35 joined. The biggest loss by headcount is the 42 people who booked but didn’t attend.
3. Choose **Compare previous month**. Try 100 leads, 80 bookings, 40 visits and 25 memberships. Attendance among people who booked rose from 50% to 56.3%. Use the same gym and the same 30 days of follow-up for each group. The rates alone can’t tell you why they changed.
4. Choose **Prepare follow-up quiz**. This clears the counts and opens *Return to your visit* with no audience. Check all three answers. Select **Selected creators**, match Bob’s account reference and choose only Bob. **Publish template** makes the wording available in his workspace. It doesn’t send reminders or publish an app.
5. As Bob, choose **Your apps → Refresh templates**. Use *Return to your visit* for Cedar Fitness. Choose **Use sample calendar** and build the demo. Edit the question, reopen the app and choose **Publish demo → Open demo**. The appointment times are fictional.
6. Back in Alice’s Templates, review a second gym with 100 leads, 86 bookings, 76 visits and 27 memberships. Now the biggest loss is after the visit. Prepare *First week plan* and share it only with Cara. In Cara’s workspace, try it for Peak Athletics with **Use sample offer**. The offer takes no payment. Check that each client sees only its own follow-up.

**Check the visitor’s next step.** Open Bob’s published demo and choose “I missed my visit” → **Check appointment times**. Pick a sample time. Open Cara’s published demo and choose “I want a coach” → **See sample offer**. Choose **Review sample order** to see the introductory session. Neither action books a visit, charges a card or writes to a CRM.

**Where are the sample buttons?** In demo mode these quizzes offer a shortcut when the main button has its original wording, the destination is empty and no custom links are set. If a manager already added links, review them under **Links by answer** before making changes. The template supplies wording. Each manager chooses where visitors go.

**Try a client edit.** As Cara, change **Main button text** from “See sample offer” to “Plan my first week”. Replace **Booking or funnel URL** with the client’s approved offer address. Use a fictional address such as `https://peak.example.com/offer` for practice. Try all three answers. Under **Links by answer**, a custom answer keeps its own button and destination. Save and reopen the quiz to check the wording. Bob’s copy and Alice’s template stay unchanged.

**Review Peak’s second month.** Have Cara save the quiz before building it. In Alice’s monthly review, enter 120 leads, 96 bookings, 46 visits and 31 memberships. Now 50 people missed a visit. Under **Quiz to revise**, select Cara’s *First week plan* and choose **Prepare revision**. Review the rescheduling quiz, match Cara’s account, check **Keep this client** and compare the versions. Publish version 2. No appointment or payment occurs.

As Cara, close the quiz editor after saving, then choose **Refresh templates → Review updated quiz**. Cancel once and review again. Keep your own question if it still fits. Under **Links by answer**, assign any saved buttons to the right new answers. Check the main destination too. A missed visit may need a calendar where the original quiz used an offer. Choose **Replace saved quiz**. Reopen it. In Bob’s separate profile, confirm he still sees his original template. This exercise updates an unbuilt quiz. It does not change an app already in use.

**Try a published quiz in the local demo.** Start the monthly example again. This time, have Cara build and publish the first version before Alice revises it. Keep the demo URL and Bob’s URL. As Cara, open the existing app and choose **Refresh templates → Review template update**. Cancel once. The original is still there.

Review again. Choose the sample calendar for missed appointments, match its button wording, then reassign any saved buttons under **Links by answer**. Check every destination, confirm **I checked the answers and links** and choose **Apply changes**. Compare the new preview with the original under **Previous demo**. Choose **Publish demo** and reopen that same URL. Only Cara’s release should change. Each demo requires its own signed-in client. The supervised hosted pilot allows one approved edit before first publication only.

**Try a checklist instead.** In the installed demo, choose **Monthly membership review → Load sample counts**. Under **Sample answer**, choose *I missed my visit*. Review the three steps for *Plan your return visit*. Choose **Prepare tracker**. This clears both months and opens an editable draft in **Trackers**. No client is selected. Adjust the steps, select only Bob and choose **Share tracker**. Bob can use the [checklist instructions](#share-one-checklist-with-two-clients) to build a copy. For Cara, return to Templates and use the second gym’s counts from step 6. Choose *I want a coach* to prepare *Your first week*. Changing the counts clears the sample answer.

The quiz helps visitors choose a next step. The tracker gives them a checklist for one example answer. They’re separate demo apps. No visitor data moves between them. Tracker sharing is available only in the local demo.

With a real client, enter only aggregate totals for one group. Clear the counts before switching clients. No CRM is read or updated. Preparing a draft uses no AI or credits and copies only standard wording. Save your monthly counts in your own reporting system. For a live app, [verify the client’s own destination](WHITE_LABEL.md#verify-where-leads-arrive). Hosting, generation and publication require separate approval.

## Baking school walkthrough

### 1. Set up the operator

1. In a regular browser window choose **Course creators → Set up this example**. You can also go directly to [the Crumb Studio setup](http://127.0.0.1:3577/admin?example=academy).
2. Choose **Explore as Alice** and **Load Crumb Studio**. Loading an example clears the draft logo and custom accent while preserving the help address and limits. Choose **Discard** to restore the saved brand or [add your own artwork and color](WHITE_LABEL.md#brand-your-builder) before saving.
3. Set a public help address such as `help@example.invalid`. Allow at least one saved app and two daily builds for the walkthrough. Choose **Save changes**. This applies to the whole demo installation. Note your earlier settings if you want to restore them.
4. Leave Alice signed in. In a separate private window open [the creator workspace](http://127.0.0.1:3577/workspace). Confirm the Crumb Studio name and headline before continuing.

### 2. Make a member app as Bob

1. Choose **Continue as Bob** and **Create demo workspace**. Returning creators can go straight to their apps. Demo credits have no monetary value.
2. Choose **The Bread Club** below the prompt. Leave the suggested text unchanged and choose **Build app**. The preview shows the lesson, member club and live session. Mark the lesson complete.
3. Choose **Try example edit**. Review the request to add a weekly bake tracker and use the arrow labeled **Send app changes**. Check that the tracker appears with three tasks. The demo supports the suggested change. Other text is saved but cannot generate custom features.
4. Choose **Publish demo → Open demo**. The link opens a private sample in Bob’s session. Copy its address into Alice’s window to verify it cannot open Bob’s app. It should also be unavailable after Bob signs out.
5. Sign in as Bob again and reopen **The Bread Club** under **Your apps**. The guided edit and publication state persist. Individual sample checkmarks reset. Use **Credits & account** to inspect usage and **Help** to verify the support address.

### 3. Manage access and repeat

In Alice’s **Admin → Creators**, match Bob’s identifier and choose **Pause**. In Bob’s window attempt a new action and confirm it is refused. Choose **Resume** as Alice and retry as Bob. Check **Activity**. Pausing preserves existing apps and balances. It does not cancel previously opened payment links or revoke identity-provider access.

To try another brand, select it on the overview and repeat the draft and save steps as Alice. Refresh Bob’s window, start a new app and use the matching suggested prompt. One installation has one operator brand. For independent real customers use separate installations, storage and verified sign-in. A new brand does not move or delete any saved app.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| No Alice or Bob button | Use the loopback demo. Sign out or open a fresh profile. Public example pages do not provide customer accounts. |
| Port already in use | Leave the existing process running. For port 3578, run `export OPEN_OVERSKILL_ORIGIN=http://127.0.0.1:3578` before `npm run doctor -- --customer`. After the demo checks pass, run `npx next dev --hostname 127.0.0.1 -p 3578` in the same shell. Use that port in every link. |
| Generic preview | Start a new app and use the exact suggested prompt. Custom text uses a generic template. |
| Missing setup button | Open the selected example from the overview in a demo installation. Check Alice’s session and the example identifier. |
| No changes after loading | Save the reviewed draft in Admin and reload the creator window. A daily limit must cover both build and edit. |
| Need to stop or start over | Press Control-C in the server terminal. Restart with the same origin and port to keep your work. For an empty demo, use a separate checkout and unused data directory. |

## Verify the starter

Use a separate clean checkout without environment files or service credentials. The hosted tests refuse the `.env.local` created by demo setup. After `npm ci --include=dev`, run `npm run typecheck`, `npm test`, `npm run build`, `npx playwright install chromium webkit` and `npm run test:e2e`. The browser tests use isolated temporary servers, fictional identities and simulated provider responses. See [setup with a coding agent](SETUP_WITH_AN_AGENT.md) for prerequisites.

For hosted operation, review [the operator handbook](WHITE_LABEL.md), [identity and storage](CUSTOMER_AUTH.md) and [the integration components](COMPONENTS.md). Live generation, runtime and billing are managed services. Confirm availability and approval with Sales before purchasing for this purpose. The starter uses per-creator credit packs and retains attribution. A local demo does not grant resale rights.
