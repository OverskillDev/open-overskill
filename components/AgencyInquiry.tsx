"use client";

import { useState } from "react";
import { ArrowUpRight, Copy } from "lucide-react";
import s from "./agency-inquiry.module.css";

// Before installation there is no verified workspace. Build a question from
// fixed choices. Workspace-specific billing links stay in the signed-in console.
export function FirstInstallationDraft() {
  const [subscriber, setSubscriber] = useState(false);
  const [clients, setClients] = useState("one client");
  const opening = subscriber
    ? "We already subscribe to Overskill. Does our current plan qualify for white label?"
    : "Which plan would our agency need for white label?";
  const question = clients === "one client"
    ? "We’re planning for one client. What can we try locally while we look for a second client?"
    : "Could our agency qualify for a supervised pilot with two clients and a separate administrator? How do we confirm consent for Pack review and Quiz only? Who handles billing and refunds?";
  const message = `${opening} ${question} Please reply with the exact agency workspace number, price, renewal and cancellation terms, domain setup, and how to get approval and activate it before installation.`;
  return <div className={s.card}>
    <div className={s.grid}>
      <fieldset className={s.audience}>
        <legend>Your agency</legend>
        <label><input type="radio" name="subscription" checked={!subscriber} onChange={()=>setSubscriber(false)}/>I’m comparing plans</label>
        <label><input type="radio" name="subscription" checked={subscriber} onChange={()=>setSubscriber(true)}/>I already subscribe to Overskill</label>
      </fieldset>
      <fieldset className={s.audience}>
        <legend>How many clients are you planning for?</legend>
        <label><input type="radio" name="clients" checked={clients==="one client"} onChange={()=>setClients("one client")}/>One client</label>
        <label><input type="radio" name="clients" checked={clients==="two clients"} onChange={()=>setClients("two clients")}/>Two clients</label>
      </fieldset>
    </div>
    <p>The supervised agency pilot requires two consenting clients. One can review pack prices and buy a pack with approval (<strong>Pack review</strong>). The other can save and try a quiz for free (<strong>Quiz only</strong>).</p>
    <SalesDraft subject={subscriber ? "White label for an existing subscription" : "White label eligibility"} message={message}/>
  </div>;
}

export function SalesDraft({subject, message}: {subject:string; message:string}) {
  return <section className={s.invitations} aria-labelledby="sales-draft">
    <h3 id="sales-draft">Draft for sales@overskill.com</h3>
    <p aria-live="polite" style={{userSelect:"all"}}>{message}</p>
    <small>Review and send from your email app. Leave out passwords, API keys, payment details and client information.</small>
    <DraftActions key={message} subject={subject} message={message}/>
  </section>;
}

function DraftActions({subject, message}: {subject:string; message:string}) {
  const [feedback, setFeedback] = useState("");
  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(message);
      setFeedback("Message copied. Nothing was sent.");
    } catch {
      setFeedback("Select the message above and copy it manually.");
    }
  }
  return <>
    <div className={s.buttons}>
      <a className={s.cta} href={`mailto:sales@overskill.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`}>Open email draft <ArrowUpRight size={15} aria-hidden="true"/></a>
      <button type="button" className={s.secondary} onClick={copyDraft}><Copy size={15} aria-hidden="true"/>Copy message</button>
    </div>
    <p role="status">{feedback}</p>
  </>;
}
