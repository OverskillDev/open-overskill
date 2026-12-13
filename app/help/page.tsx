import { currentSettings } from "@/lib/operator";
import { ArrowLeft } from "lucide-react";
import s from "../admin/operator.module.css";

export const dynamic = "force-dynamic";
export function generateMetadata() {
  return {title:{absolute:currentSettings().name+" help"},robots:{index:false,follow:false}};
}
const topics = [
  ["How do I renew expired workspace access?", "Sign in to your original workspace. Choose Verify your account and sign in again with the same account. Choose Confirm renewal within five minutes. This reconnects your existing workspace for up to 30 days without a payment or a change to your balance. If renewal is unavailable or interrupted, contact support with your account reference before trying again."],
  ["How do I get started?", "Open the builder, continue securely, verify your email and choose Create workspace. Always return with the same sign-in provider and account. In a local demo choose a persona instead. All demo credits, apps and publishing are simulated."],
  ["Why do I have zero credits?", "New live workspaces start at zero. In Credits & account, review the price and credits for a pack. Continue on Whop and return to refresh the purchase. Wait for a confirmed balance before building. If no packs appear, contact support before trying to pay elsewhere."],
  ["I paid but the balance hasn't changed. What now?", "Refresh purchase, then refresh your credits. Check that you are signed in to the original workspace. A payment window or success redirect alone cannot confirm a grant. Leave a pending or uncertain purchase in place. Do not start a second payment. Contact support with the receipt reference if it stays unresolved."],
  ["How do I build and publish?", "Choose New app, describe what you want and select Build app. Review the preview and send changes in the conversation. Choose Publish when ready. Wait for a confirmed published link before sharing it. A preview and a queued request are private progress indicators. If publishing is unavailable, ask support about access."],
  ["How can I find saved apps or check usage?", "Sign back in and open Your apps. Credits & account shows the current workspace balance and available usage details. Reserved credits may still be in use. A missing balance means it could not be verified. Refresh before trying another build."],
  ["Why is a build blocked?", "Check available credits and whether another request needs review. Daily limits include edits and reset at midnight UTC. At the saved-app limit you can still edit. If access is paused, contact the administrator. Changing accounts or reusing an email cannot restore another account’s apps."],
  ["Can I get a refund, close my account or recover access?", "Use the original sign-in provider for password recovery. For refund review, account closure or data requests, contact support with the account reference and relevant receipt. Signing out keeps your saved work. Never send passwords, API keys, card numbers or login links."],
];
export default function Help() {
  const {name,support,color} = currentSettings();
  return <main className={s.shell} data-brand={color}><div className={s.wrap}>
    <a href="/workspace" className={s.inline}><ArrowLeft size={15}/> Back to {name}</a>
    <section className={s.section}><div className={s.kicker}>{name} · Help center</div><h1>How can we help?</h1>
      <p>Get started, manage credits and return to your work.</p>
      {topics.map(([q,a])=><details key={q}><summary>{q}</summary><p>{a}</p></details>)}
    </section>
    <section className={s.section}><h2>Still stuck?</h2><p>Send your account reference, the time of the issue and the exact message you saw. Remove personal details from screenshots.</p>
      <a className={s.cta} href={"mailto:"+support}>{support}</a></section>
  </div></main>;
}
