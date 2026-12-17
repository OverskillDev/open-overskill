"use client";

import { useId, useState } from "react";
import { ChartNoAxesColumn, ChevronDown } from "lucide-react";
import { reviewMembership, visitTracker } from "@/lib/membership-review";
import type { CampaignContent } from "@/lib/white-label";
import operator from "./operator.module.css";
import s from "./membership-review.module.css";

const labels = ["Leads", "Booked", "Attended", "Joined"];
const rates = ["Booking rate", "Attendance rate", "Join rate"];
const losses = ["didn’t book a visit", "booked but didn’t attend", "attended but didn’t join"];
const empty = () => labels.map(() => "");
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const percent = (rate: number | null) => rate === null ? "No data" : number.format(rate) + "%";
type Result = ReturnType<typeof reviewMembership>;

function Counts({ previous = false, values, set, result, disabled }: {
  previous?: boolean; values: string[]; set: (values: string[]) => void; result: Result; disabled: boolean;
}) {
  const message = useId();
  const problem = values.some(Boolean) && "error" in result ? result : null;
  return <>
    <div className={s.fields} role="group" aria-label={previous ? "Previous month" : "This month"}>
      {labels.map((name, index) => <label key={name}>
        {previous ? "Previous " + name.toLowerCase() : name}
        <input inputMode="numeric" autoComplete="off" disabled={disabled}
          value={values[index]} aria-invalid={problem?.invalid.includes(index) || undefined}
          aria-describedby={problem ? message : undefined}
          onChange={event => {
            const next = values.slice();
            next[index] = event.currentTarget.value;
            set(next);
          }} />
      </label>)}
    </div>
    <div id={message} className={s.error} role="status">{problem?.error}</div>
  </>;
}

function Comparison({ current, previous }: { current: Result; previous: Result }) {
  if ("error" in current || "error" in previous || current.focus === null) return null;
  // Compare the current bottleneck with the same step, even if the prior month had a different one.
  const index = current.focus;
  const from = previous.rates[index], to = current.rates[index];
  if (from === null || to === null) {
    return <p>{rates[index]} can’t be compared because one group had nobody at the start of this step.</p>;
  }
  const difference = to - from;
  const magnitude = Math.abs(difference);
  const points = magnitude < 0.05 ? "less than 0.1" : number.format(magnitude);
  return <p><strong>{rates[index]}</strong> · {percent(from)} last month → {percent(to)} this month.
    {" "}{difference === 0 ? "No change." : (difference > 0 ? "Up " : "Down ") + points +
      (points === "1" ? " percentage point." : " percentage points.")}
    {" "}The counts alone can’t tell us why.</p>;
}

export function useMembershipReview() {
  const [open, setOpen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [current, setCurrent] = useState(empty);
  const [previous, setPrevious] = useState(empty);
  const review = reviewMembership(current);
  const prior = reviewMembership(previous);
  const invalidPrevious = comparing && previous.some(Boolean) && "error" in prior;
  const quiz = !("error" in review) && !invalidPrevious ? review.content : null;

  function clear() {
    setCurrent(empty());
    setPrevious(empty());
    setComparing(false);
  }

  return {open, setOpen, comparing, setComparing, current, setCurrent, previous, setPrevious, review, prior, quiz, clear};
}

type TrackerAction = (title: string, steps: string[]) => void;

function TrackerChoice({ quiz, stage, disabled, prepare }: {
  quiz: CampaignContent; stage: number; disabled: boolean; prepare: TrackerAction;
}) {
  const id = useId();
  const [answer, setAnswer] = useState("");
  const tracker = answer ? visitTracker(stage, Number(answer)) : null;
  return <div className={s.option}>
    <strong>Give clients a checklist</strong>
    <small>Choose an example reply to see the steps a visitor could follow.</small>
    <label htmlFor={id}>Sample answer</label>
    <div className={s.choice}>
      <select id={id} value={answer} disabled={disabled} onChange={event=>setAnswer(event.currentTarget.value)}>
        <option value="">Choose an answer</option>
        {quiz.choices.map((choice,index)=><option value={index} key={index}>{choice.label}</option>)}
      </select>
      <ChevronDown size={16} aria-hidden />
    </div>
    <div role="status" aria-atomic="true">
      {tracker && <div className={s.steps} key={answer}>
        <strong>{tracker.title}</strong>
        <ol>{tracker.steps.map(step=><li key={step}>{step}</li>)}</ol>
      </div>}
    </div>
    <button type="button" className={operator.secondary} disabled={disabled || !tracker}
      aria-describedby={id+"-hint"} onClick={()=>{ if (tracker) prepare(tracker.title,tracker.steps); }}>
      Prepare tracker
    </button>
    <small id={id+"-hint"}>Opens an editable draft in Trackers. You choose the clients before sharing.</small>
  </div>;
}

type Revision = { id: string; title: string; client: string; version: number };

function RevisionChoice({ items, quiz, disabled, prepare }: {
  items: Revision[]; quiz: CampaignContent; disabled: boolean; prepare: (id: string, quiz: CampaignContent) => void;
}) {
  const id = useId();
  const [selected, select] = useState("");
  const item = items.find(option => option.id === selected);
  return <div className={s.option}>
    <strong>Update one client’s quiz</strong>
    <small id={id+"-hint"}>Choose a quiz shared with just one client. They can review the wording before replacing a saved quiz. Built apps stay unchanged.</small>
    <label htmlFor={id}>Quiz to revise</label>
    <div className={s.choice}>
      <select id={id} value={selected} disabled={disabled} aria-describedby={id+"-hint"}
        onChange={event => select(event.currentTarget.value)}>
        <option value="">Choose a client and quiz</option>
        {items.map(option => <option key={option.id} value={option.id}>
          {option.client} · {option.title} · v{option.version}
        </option>)}
      </select>
      <ChevronDown size={16} aria-hidden />
    </div>
    <div role="status">{item && <div className={s.steps} key={item.id}>
      <strong>Version {item.version} → {item.version + 1}</strong>
      <small>Review <bdi>{item.title}</bdi> for <bdi>{item.client}</bdi>. Only this client will see the update.</small>
    </div>}</div>
    <button type="button" className={operator.secondary} disabled={disabled || !item}
      onClick={() => { if (item) prepare(item.id, quiz); }}>
      Prepare revision
    </button>
  </div>;
}

export function MembershipReview({ state, disabled, onPrepare, revisions, onRevise, onTracker, trackersFull }: {
  state: ReturnType<typeof useMembershipReview>;
  disabled: boolean; onPrepare?: (content: CampaignContent) => void;
  revisions: Revision[]; onRevise: (id: string, quiz: CampaignContent) => void;
  onTracker?: TrackerAction; trackersFull: boolean;
}) {
  const id = useId();
  const {open, setOpen, comparing, setComparing, current, setCurrent, previous, setPrevious, review, prior, quiz, clear} = state;
  return <div className={s.review}>
    <button type="button" className={operator.starter} aria-label="Monthly membership review"
      aria-expanded={open} aria-controls={id} disabled={disabled} onClick={() => setOpen(!open)}>
      <ChartNoAxesColumn size={19} aria-hidden />
      <span><strong>Monthly membership review</strong>
        <small>Find where a gym loses leads and prepare {onTracker ? "a quiz or checklist" : "a follow-up quiz"}.</small></span>
      <ChevronDown size={16} aria-hidden />
    </button>
    <div id={id} hidden={!open} className={s.body}>
      <p>Review one gym at a time. Follow the same group of leads for 30 days. Count each person once per step.</p>
      <div className={s.tools}>
        <button type="button" disabled={disabled} onClick={() => { clear(); setCurrent(["120", "96", "54", "35"]); }}>Load sample counts</button>
        <button type="button" disabled={disabled} onClick={clear}>Clear counts</button>
      </div>
      <Counts values={current} set={setCurrent} result={review} disabled={disabled} />
      <div aria-live="polite" aria-atomic="true">
        {!("error" in review) && <div className={s.result}>
          {review.focus !== null ? <>
            <small>Largest drop by headcount</small>
            <strong>{review.loss.toLocaleString("en-US")} {losses[review.focus]}.</strong>
          </> : <strong>{review.counts[0] ? "Everyone joined." : "No leads to review."}</strong>}
          <dl>{rates.map((name, index) => <div key={name}>
            <dt>{name}</dt>
            <dd>{review.counts[index + 1]} of {review.counts[index]} · <b>{percent(review.rates[index])}</b></dd>
          </div>)}</dl>
          <p>{review.advice}</p>
        </div>}
      </div>
      <button type="button" className={s.compare} aria-expanded={comparing} aria-controls={id + "-previous"}
        disabled={disabled} onClick={() => setComparing(!comparing)}>
        Compare previous month <ChevronDown size={15} aria-hidden />
      </button>
      <div id={id + "-previous"} hidden={!comparing}>
        <p>Use the same gym and a full 30 days of follow-up for last month’s leads.</p>
        <Counts previous values={previous} set={setPrevious} result={prior} disabled={disabled} />
        <div aria-live="polite">{comparing && <Comparison current={review} previous={prior} />}</div>
      </div>
      <div className={s.prepare}>
        {quiz && <strong>{quiz.question}</strong>}
        <small id={id + "-scope"}>Preparing a draft clears the counts for both months. You’ll confirm the audience before sharing anything.</small>
        {onPrepare && <button type="button" className={operator.cta} disabled={disabled || !quiz}
          aria-describedby={id + "-scope"} onClick={() => { if (quiz) onPrepare(quiz); }}>
          Prepare follow-up quiz
        </button>}
        {open && quiz && revisions.length > 0 && <RevisionChoice
          key={[...current, ...previous, comparing].join("/")} items={revisions} quiz={quiz}
          disabled={disabled} prepare={onRevise} />}
        {open && onTracker && quiz && !("error" in review) && review.focus !== null &&
          (trackersFull ? <small>Tracker library full. Withdraw a tracker in Trackers to make room.</small> :
            <TrackerChoice key={[...current, ...previous, comparing].join("/")} quiz={quiz}
              stage={review.focus} disabled={disabled} prepare={onTracker} />)}
      </div>
    </div>
  </div>;
}
