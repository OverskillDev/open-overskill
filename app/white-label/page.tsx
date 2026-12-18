import { ArrowUpRight, ChevronRight } from "lucide-react";
import { quizAdmin } from "@/lib/showcase";
import { SiteHeader } from "@/components/SiteHeader";
import { customerMode } from "@/lib/customer-configuration";
import { FirstInstallationDraft } from "@/components/AgencyInquiry";
import s from "../admin/operator.module.css";
// The host supplies deployment settings at startup, after the production build.
export const dynamic = "force-dynamic";
export const metadata = {title:"White label for operators",robots:{index:false, follow:false}};

const topics = [
  ["Can I share my own templates with clients?", "In Admin, open Templates to write a quiz with two to five answers and tailored recommendations. For one client, choose Selected creators. With managed invitations, invite a client and select their business before they sign in. Once they sign in, match their account reference. All active creators includes future clients. Each client sets their own brand, question and booking link. This supports guided quizzes. Importing arbitrary apps and syncing CRM leads require separate work."],
  ["Can clients publish on their own domains?", "Your builder’s address and your clients’ app addresses are separate. Supervised pilots keep custom domains off. Only the private agency pilot supports a separately approved publication with a standard link. Outside the pilot, an approved host can enable Custom domains for eligible published apps. Each client needs a domain they control and an available domain slot. Credit packs don’t include domains."],
  ["Does paying for Ultra activate white label?", "No. Confirm eligibility and program availability with sales first. Ultra and Enterprise are the proposed qualifying plans. Approval, an enabled operator workspace and a compatible installation are also required. If you already subscribe, check the workspace number in Admin before changing plans."],
  ["Which parts can I brand?", "In Admin → Builder, upload a PNG or JPEG logo, choose your exact hex color and set a name, initials, sign-in headline, assistant, design instructions and support email. The logo appears on sign-in, in the workspace and in Help. Clients choose their own campaign colors. Your builder needs separate domain setup. Powered by Overskill stays visible. Login providers, checkout, generated apps and email may show other brands."],
  ["Can I offer this inside an existing product?", "Link to the branded workspace or build a server-side integration using the partner guide. This starter supports one operator per installation. The workspace and console block iframe embedding. Hosted setup and an embeddable SDK are unavailable here."],
  ["Who pays for builds?", "Each live workspace starts with zero credits. When checkout is enabled, the creator buys existing Overskill packs in Credits & account. In a supervised pilot only the designated buyer can check out. Operator plan credits stay separate. You cannot set pack prices, redirect a charge, pool balances or supply a model key here."],
  ["How do I control usage?", "In Admin, choose Builder to set saved-app and daily build limits for each creator. Builds and edits count together, resetting at midnight UTC. Rejected requests release their slot. Unconfirmed requests stay counted. Your approved total workspace capacity is separate. Contact support to change it."],
  ["How do I pause or resume someone?", "Open Creators and match the full identifier with the creator’s account. Pause blocks new provisioning, purchases, builds, publication and domain changes through this installation. Existing sign-in, apps, balances, pending operations and open checkout links remain. Resume permits new actions. For an account compromise also revoke access through your identity provider and contact support."],
  ["How do I transfer administration?", "Ask your host and support to review the transfer. A builder with managed invitations binds the administrator to its storage. Changing that setting alone can stop the service. Keep the original volume and verify both accounts before handing over access. Never choose an administrator by name or email alone."],
  ["Can I use confidential client projects?", "Use fictional projects only during the pilot. Ordinary hosted preview links are visible to anyone who has them. A builder marked Private draft checks access separately. Other creators may be able to copy the app before or after publication. A restricted template audience, a custom domain and a builder login do not protect the generated app."],
  ["How do I cancel or change a plan?", "Open billing on the correct operator workspace to review subscription changes, effective dates and receipts. For a negotiated contract contact your account representative. If eligibility ends, new hosted actions stop. Plan changes do not issue creator refunds. Preserve your data and arrange continuity with support before switching."],
  ["What if activation or a purchase gets stuck?", "Check the workspace, the current subscription, and whether activation is pending. Refresh an existing purchase rather than paying twice. For billing or activation problems send support the workspace number, receipt reference, time in UTC and error message. Omit secrets and payment details."],
];

function DemoSetup() {
  return <section className={s.section} id="setup">
    <h2>Try the agency and client roles on this computer</h2>
    <div className={s.tiles}>
      <article className={s.card}><h2><span className={s.number}>1</span>Prepare the quiz</h2>
        <p>Open the sample quiz. Choose <strong>Edit this client’s quiz</strong>, change the headline and select <strong>Download offline quiz</strong>. Play the quiz in your browser and keep that same file for Admin.</p>
        <a className={s.inline} href="/?example=agency#agency" target="_blank" rel="noopener noreferrer">Open the sample quiz <ArrowUpRight size={15}/></a></article>
      <article className={s.card}><h2><span className={s.number}>2</span>Set up the agency</h2>
        <p>From the quiz, choose <strong>Open agency admin → Explore as Alice</strong>. Keep your saved brand or choose <strong>Load Forma Studio → Save changes</strong>.</p>
        <p>Keep Alice signed in. Copy the workspace link from Admin into a separate private window for Bob.</p></article>
      <article className={s.card}><h2><span className={s.number}>3</span>Share with Bob only</h2>
        <p>In the private window, choose <strong>Continue as Bob → Create demo workspace</strong>. Find Bob’s account reference in <strong>Credits &amp; account</strong>.</p>
        <p>As Alice, choose <strong>Continue to Templates → Import quiz</strong> and open the offline quiz file. Check the headline, choose <strong>Selected creators</strong>, match Bob’s reference and select only Bob. Choose <strong>Publish template</strong>.</p></article>
      <article className={s.card}><h2><span className={s.number}>4</span>Try it as the client</h2>
        <p>In Bob’s workspace, choose <strong>Your apps → Refresh templates</strong>. Under <strong>Campaign templates</strong>, choose the quiz, enter a sample business name and use <code>https://book.example.com/demo</code> for the link. Choose <strong>Build from template</strong>.</p>
        <p><strong>Publish demo</strong> creates a private preview. Sign out and back in as Bob to reopen it. His 1,000 demo credits are simulated. Skip invitations and checkout.</p>
        <a className={s.inline} href="/help">Creator help <ChevronRight size={15}/></a></article>
    </div>
  </section>;
}

export default function Offers() {
  const hosted = process.env.OPEN_OVERSKILL_HOSTED === "1";
  const demo = !hosted && customerMode() === "demo";
  return <div className={s.shell}><SiteHeader hosted={hosted}/><main className={s.wrap}>
    <div className={s.kicker}>White label · {demo ? "Local demo" : hosted ? "Hosted setup" : "Live API settings"}</div>
    <h1>Run your agency’s own branded AI app builder.</h1>
    <p className={s.lead}>{demo
      ? "Alice runs the agency. Bob is her client. Try both fictional accounts to share a quiz and save Bob’s app locally. AI, bookings and payments are off."
      : "Clients can adapt your quiz and link to their own HighLevel calendar or ClickFunnels funnel. Each client has a separate workspace and credit balance. Live builds and edits can use paid credits."}</p>
    <div className={s.buttons}><a className={s.cta} href={demo ? quizAdmin : "/admin"}>Explore the console <ChevronRight size={16}/></a><a className={s.secondary} href="#setup">Setup guide</a><a className={s.secondary} href="#eligibility">Ask about hosting</a></div>
    {demo && <DemoSetup/>}
    <section className={s.section} id="eligibility"><h2>Before you buy</h2>
      <p><strong>Hosted white label is not on general sale.</strong> Your agency pays for the plan and provides hosting. Client workspaces start at zero credits. Each pack funds only the workspace that buys it. A supervised pilot allows one approved checkout for one designated buyer. “Powered by Overskill” stays visible. A subscription alone does not enable white label or grant resale rights.</p>
      <p><strong>Already have a hosted builder?</strong> {demo
        ? "Check activation in Admin at your agency’s builder address. This demo can’t check your subscription."
        : <>Open <a href="/admin">Admin</a> on your agency’s builder and choose <strong>Check activation</strong>.</>} If you already paid or a payment is pending, check <a href="https://www.overskill.com/account/billing">Billing</a> for that workspace. Avoid a second purchase.</p>
      <h2>Planning your first installation?</h2>
      <p>Which campaign does your agency update every month? Who on each client’s team would use your template to change an offer or booking link?</p>
      <p>Ask Sales about eligibility before you buy. Choose your options to prepare an email without signing in. You decide when to send it.</p>
      <FirstInstallationDraft/>
      <p>Ask Sales to include the exact agency workspace number in their reply. Confirm any amount due for that workspace before paying. Once Overskill confirms activation, give your host the number and the setup guide in <code>HOSTED_PILOT.md</code>. Your host can then verify access and set up Admin.</p>
      <div className={s.tiles}>
        <article className={s.card}><div className={s.kicker}>Ultra</div><h3 className={s.price}>Subscription</h3>
          <p>For a self-managed installation. After approval, choose Ultra for your operator workspace. Review current price, billing period and renewal at checkout.</p>
          <a href="https://www.overskill.com/pricing" className={s.inline}>Review plans <ArrowUpRight size={15}/></a>
          <a href="https://www.overskill.com/account/billing" className={s.inline}>Manage an existing subscription <ArrowUpRight size={15}/></a></article>
        <article className={s.card}><div className={s.kicker}>Enterprise</div><h3 className={s.price}>Custom agreement</h3>
          <p>Discuss your audience, expected creator count, support needs and security requirements. Confirm the operator workspace and activation terms in writing.</p>
          <a href="mailto:sales@overskill.com?subject=Enterprise%20white%20label" className={s.inline}>Talk to sales <ArrowUpRight size={15}/></a></article>
      </div>
    </section>
    {demo ? <section className={s.section}>
      <h2>After approval for live hosting</h2>
      <p>Have your host follow <code>WHITE_LABEL.md</code> in the starter to set up a separate HTTPS site with verified sign-in. New live client workspaces start at zero credits. Only the designated buyer can buy a pack in a supervised pilot.</p>
      <a className={s.inline} href="/guide">API integration guide <ChevronRight size={15}/></a>
    </section> : <section className={s.section} id="setup"><h2>Set up an approved builder</h2><div className={s.tiles}>
      <article className={s.card}><h2><span className={s.number}>1</span>Check your access</h2>
        <p>Confirm the operator workspace with Sales. If your installation is ready, sign in to Admin with the designated account and check activation before buying anything or inviting clients.</p>
        <a className={s.inline} href="/admin">Open Admin <ChevronRight size={15}/></a></article>
      <article className={s.card}><h2><span className={s.number}>2</span>Connect your workspace</h2>
        <p>Before a supervised installation, the agency administrator and both clients must enroll with your sign-in provider and verify their emails. The administrator needs a separate account. Confirm each client’s consent and the designated buyer with your host.</p>
        <p>Have your host check the HTTPS domain, storage, sign-in and operator credentials against <code>WHITE_LABEL.md</code>. In Admin, choose <strong>Check activation</strong>. Wait for <strong>Operator access confirmed</strong> before saving your brand, support email and limits.</p>
        {!hosted && <p>This local installation uses live settings. Give clients the approved hosted address only.</p>}</article>
      <article className={s.card}><h2><span className={s.number}>3</span>Share one quiz</h2>
        <p>If <strong>Creators</strong> shows <strong>Client invitations</strong>, invite the approved business there. For direct access, have your host confirm the account. Send the hosted workspace link privately.</p>
        <p>Have both JSON files from your setup agent? In <strong>Admin → Builder → Move a brand between builders</strong>, choose <strong>Import both files</strong>. Preview and save the brand, then choose <strong>Review quiz</strong>. Keep the draft unassigned while you check each answer.</p>
        <p>For a quiz alone, use <strong>Admin → Templates → Import quiz</strong> with the original offline quiz or quiz JSON. You can also choose <strong>New template</strong>.</p>
        <p>In a supervised pilot, ask each client to sign in and choose <strong>Copy reference</strong>. In <strong>Creators</strong>, choose <strong>Refresh creators</strong> and match each full reference privately before they choose <strong>Create workspace</strong>. Use <strong>Selected creators</strong> to share only with the intended client. If you share before first sign-in, select the invited business and still check the reference before workspace creation.</p>
        {hosted ? <a className={s.inline} href="/workspace">Open the client workspace <ChevronRight size={15}/></a>
          : <a className={s.inline} href="/guide">API integration guide <ChevronRight size={15}/></a>}</article>
      <article className={s.card}><h2><span className={s.number}>4</span>Check the client experience</h2>
        <p>New workspaces start at zero credits. Existing balances stay in place. Ask each client to check that only their apps appear and personalize a shared quiz with their business name and links.</p>
        <p>In a supervised agency pilot, both clients can save a quiz for free. Only the designated buyer can buy one pack with approval. After payment, the hosting operator must approve the first build separately. The buyer can then choose <strong>Refresh limits</strong> and review the quiz before submitting it once.</p>
        <a className={s.inline} href="/help">Creator help <ChevronRight size={15}/></a></article>
    </div></section>}
    {hosted && <section className={s.section}>
      <h2>Connect an existing product</h2>
      <p>In your client portal, link to <a href="/workspace">the workspace</a> and <a href="/help">creator help</a> on this domain. Open the workspace in its own page. Reserve Admin for the designated operator.</p>
      <p>Each invited client signs in with their verified account. For shared sign-in or a custom interface, have your developer follow <code>CUSTOMER_AUTH.md</code> from this release. Your server verifies each identity and connects it to the correct workspace. Keep credentials on the server.</p>
    </section>}
    <section className={s.section}><h2>Operator questions</h2>{topics.map(([title,body])=><details key={title}><summary>{title}</summary><p>{body}</p></details>)}
      <p>Need help with activation or billing? <a href="mailto:support@overskill.com">Contact Overskill support</a>.</p></section>
  </main></div>;
}
