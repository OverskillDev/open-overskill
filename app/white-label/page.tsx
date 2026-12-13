import { ArrowUpRight, ChevronRight } from "lucide-react";
import { SiteHeader } from "@/components/SiteHeader";
import s from "../admin/operator.module.css";
export const metadata = {title:"White label for operators",robots:{index:false, follow:false}};

const topics = [
  ["Does paying for Ultra activate white label?", "No. Confirm eligibility and program availability with sales first. Ultra and Enterprise are the proposed qualifying plans. Approval, an enabled operator workspace and a compatible installation are also required. If you already subscribe, check the workspace number in Admin before changing plans."],
  ["Which parts can I brand?", "Set a name, initials, assistant name, sign-in headline, accent color, design instructions and help email. Use your own domain for the installation. Powered by Overskill stays visible. Sign-in, payment, generated apps and service email may show the providers’ brands."],
  ["Can I offer this inside an existing product?", "Link to the branded workspace or build a server-side integration using the partner guide. This starter supports one operator per installation. The workspace and console block iframe embedding. Hosted setup and an embeddable SDK are unavailable here."],
  ["Who pays for builds?", "Each live creator starts with zero credits and buys existing Overskill packs in Credits & account. Operator plan credits stay separate. You cannot set pack prices, redirect a charge, pool balances or supply a model key here."],
  ["How do I control usage?", "In Admin, choose Builder to set saved-app and daily build limits for each creator. Builds and edits count together, resetting at midnight UTC. Rejected requests release their slot. Unconfirmed requests stay counted. Your approved total workspace capacity is separate. Contact support to change it."],
  ["How do I pause or resume someone?", "Open Creators and match the full identifier with the creator’s account. Pause blocks new provisioning, purchases, builds and publishing through this installation. Existing sign-in, apps, balances, pending operations and open checkout links remain. Resume permits new actions. For an account compromise also revoke access through your identity provider and contact support."],
  ["How do I transfer administration?", "The host configures one administrator using the verified identity provider’s issuer and subject. Replace the configured subject, restart, and verify the old account loses Admin access. Never grant access based on a display name or email."],
  ["How do I cancel or change a plan?", "Open billing on the correct operator workspace to review subscription changes, effective dates and receipts. For a negotiated contract contact your account representative. If eligibility ends, new hosted actions stop. Plan changes do not issue creator refunds. Preserve your data and arrange continuity with support before switching."],
  ["What if activation or a purchase gets stuck?", "Check the workspace, the current subscription, and whether activation is pending. Refresh an existing purchase rather than paying twice. For billing or activation problems send support the workspace number, receipt reference, time in UTC and error message. Omit secrets and payment details."],
];

export default function Offers() {
  return <div className={s.shell}><SiteHeader/><main className={s.wrap}>
    <div className={s.kicker}>White label · Operator preview</div>
    <h1>Give your customers a builder of their own.</h1>
    <p className={s.lead}>Set your brand, guide the assistant and manage creator access. Each customer has a separate workspace, saved apps and credits.</p>
    <div className={s.buttons}><a className={s.cta} href="/admin">Explore the console <ChevronRight size={16}/></a><a className={s.secondary} href="#setup">Setup guide</a></div>
    <section className={s.section}><h2>Before you buy</h2>
      <p><strong>Hosted white label is not on general sale.</strong> Confirm availability and terms with <a href="mailto:sales@overskill.com?subject=White%20label%20eligibility">sales@overskill.com</a> before purchasing a plan for this purpose. A subscription alone does not enable white label or grant resale rights.</p>
      <div className={s.tiles}>
        <article className={s.card}><div className={s.kicker}>Ultra</div><h3 className={s.price}>From $199/month</h3>
          <p>For a self-managed installation. After approval, choose Ultra for your operator workspace. Review current price, billing period and renewal at checkout.</p>
          <a href="https://www.overskill.com/pricing" className={s.inline}>Review plans <ArrowUpRight size={15}/></a>
          <a href="https://www.overskill.com/account/billing" className={s.inline}>Manage an existing subscription <ArrowUpRight size={15}/></a></article>
        <article className={s.card}><div className={s.kicker}>Enterprise</div><h3 className={s.price}>Custom agreement</h3>
          <p>Discuss your audience, expected creator count, support needs and security requirements. Confirm the operator workspace and activation terms in writing.</p>
          <a href="mailto:sales@overskill.com?subject=Enterprise%20white%20label" className={s.inline}>Talk to sales <ArrowUpRight size={15}/></a></article>
      </div>
    </section>
    <section className={s.section} id="setup"><h2>From setup to your first creator</h2><div className={s.tiles}>
      <article className={s.card}><h2><span className={s.number}>1</span>Try it locally</h2><p>Open Admin as Alice in the local demo. Set your brand and save. Use a separate browser profile for Bob to test the creator experience without charges.</p><a className={s.inline} href="/admin">Open Admin <ChevronRight size={15}/></a></article>
      <article className={s.card}><h2><span className={s.number}>2</span>Connect your workspace</h2><p>After approval and purchase, have your host configure a private server, HTTPS domain, persistent storage, verified sign-in, operator credential and admin subject. Check activation in Admin.</p><a className={s.inline} href="https://github.com/OverskillDev/open-overskill/blob/main/WHITE_LABEL.md">Installation runbook <ArrowUpRight size={15}/></a></article>
      <article className={s.card}><h2><span className={s.number}>3</span>Customize the builder</h2><p>Set the public support email and per-creator limits. Save, then open the builder in another browser. Test login, editing and recovery before inviting customers.</p><a className={s.inline} href="/guide">API integration guide <ChevronRight size={15}/></a></article>
      <article className={s.card}><h2><span className={s.number}>4</span>Verify the journey</h2><p>Check the creator sees only their own apps, starts at zero and can access packs. Verify purchase confirmation, build, preview and publication in an approved test environment.</p><a className={s.inline} href="/help">Creator help <ChevronRight size={15}/></a></article>
    </div></section>
    <section className={s.section}><h2>Operator questions</h2>{topics.map(([title,body])=><details key={title}><summary>{title}</summary><p>{body}</p></details>)}
      <p>Need help with activation or billing? <a href="mailto:support@overskill.com">Contact Overskill support</a>.</p></section>
  </main></div>;
}
