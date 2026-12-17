"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowDownToLine, ArrowLeft, ArrowRight, ChevronDown, Globe, Layers3, RotateCcw, SlidersHorizontal } from "lucide-react";
import { appointmentQuiz, downloadQuiz, downloadSampleQuiz, funnelQuiz, sampleChecklist, sampleTimes } from "@/lib/quiz-starters";
import { QuizValidationError, validateQuizContent } from "@/lib/quiz-template";
import type { CampaignContent } from "@/lib/white-label";
import { quizAdmin, sourceUrl } from "@/lib/showcase";
import s from "./agency-example.module.css";

// The sample routes are labels. Never open a CRM, contact a service or
// include a destination or account in downloaded quiz files.
const peak = {name:"Peak Athletics", fileLabel:"consultation", domain:"quiz.peak.example", initial:"P", service:"ClickFunnels", destination:"Intro offer"} as const;
const cedar = {name:"Cedar Fitness", fileLabel:"fitness", domain:"quiz.cedar.example", initial:"C", service:"HighLevel", destination:"Consultation calendar"} as const;
export const sampleClients = [peak, cedar] as const;
const library = [appointmentQuiz, funnelQuiz];
const setupGuide = sourceUrl + "/blob/main/EXAMPLES.md#take-a-quiz-from-the-preview-to-a-client";
export const initialBrand = "Forma Studio";

// The preview, downloads and agent prompt must always use the same client copy.
export function useAgencyQuiz(client:number) {
  const [presets, setPresets] = useState<Record<number,number>>({});
  const preset = presets[client] ?? 0;
  const [copies, setCopies] = useState<Record<string,CampaignContent>>({});
  const key = client+"-"+preset;
  const base = library[preset];
  const template = copies[key] ?? {...base, ...(preset === 0 && client === 1 ? {
    headline: "Which training session should you try?",
    question: "What brings you to the gym?",
    choices: [
      {label:"I’m just exploring",result:"Take a short tour. We’ll show you the space and talk through your goals."},
      {label:"I want a workout plan",result:"Try a one-on-one session. Bring your goals and we’ll plan your first week."},
      {label:"I’m already a client",result:"Book a check-in to review your progress and adjust your plan."},
    ],
  } : preset === 0 ? {
    question: "What would you like to try first?",
    choices: [
      appointmentQuiz.choices[0],
      {label:"I’d like a group class",result:"Try a beginner class. Ask the coach which session fits your schedule."},
      appointmentQuiz.choices[2],
    ],
  } : {})};
  let issue = "";
  try { validateQuizContent(template); }
  catch (e) { issue = e instanceof QuizValidationError ? e.message : "Check the quiz wording."; }

  function edit(change:Partial<Omit<CampaignContent,"title">>) {
    setCopies({...copies, [key]:{...template, ...change}});
  }
  function select(next:number) { setPresets({...presets, [client]:next}); }
  function reset() { setCopies({}); setPresets({}); }
  return {key, template, preset, issue, edit, select, reset, edited:!!copies[key]};
}

export function AgencyExample({mode, brand, setBrand, client, setClient, onReset, quiz}: {
  quiz:ReturnType<typeof useAgencyQuiz>;
  mode:"demo"|"agency"|"website"; brand:string; setBrand:(value:string)=>void; client:number; setClient:(index:number)=>void;
  onReset:()=>void;
}) {
  const local = mode === "demo";
  const installed = mode !== "website";
  const [lastClient, setLastClient] = useState(client);
  const {key, template, preset, issue} = quiz;
  const [choice, setChoice] = useState<number>();
  const [showDestination, setShowDestination] = useState(false);
  const [sampleTime, setSampleTime] = useState<string>();
  const [notice, setNotice] = useState("");
  const [dataNotice, setDataNotice] = useState("");
  const save = useRef<HTMLDivElement>(null);
  const outcome = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDetailsElement>(null);
  const visitor = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLHeadingElement>(null);
  const start = useRef<HTMLHeadingElement>(null);
  const account = sampleClients[client];
  const audience = quiz.edited ? "Visitor" : preset === 1 ? "Marketing team" : "Gym member";
  const example = quiz.edited ? "You’re editing this sample client’s copy. Switch clients to compare their quizzes." : preset === 1
    ? "The team could ask AI, “Build a quiz that gives us a checklist to fix our funnel.”"
    : client === 1
      ? "The gym could ask AI, “Make a quiz that helps new members pick their first workout.”"
      : "Peak could use your quiz template to help visitors choose their first class.";
  const display = brand.trim() || initialBrand;
  function jump(target: HTMLDivElement | null) {
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:"start"});
  }
  function restart() {
    setChoice(undefined); setNotice(""); setDataNotice(""); hideSample();
  }
  function hideSample() {
    setShowDestination(false);
    setSampleTime(undefined);
  }
  function update(change:Parameters<typeof quiz.edit>[0]) {
    quiz.edit(change);
    setNotice(""); setDataNotice(""); hideSample();
  }
  function updateAnswer(index:number, field:"label"|"result", value:string) {
    update({choices:template.choices.map((item,i)=>i===index ? {...item,[field]:value} : item)});
  }
  function download() {
    if (issue) return;
    try {
      const filename = downloadQuiz(template, account.fileLabel);
      setDataNotice(installed
        ? `Prepared ${filename} for ${account.name}. In Admin → Templates → Import quiz, check the headline before choosing a client.`
        : `Prepared ${filename} for ${account.name}. In the free starter, choose Templates → Import quiz and check the headline.`);
    } catch {
      setDataNotice("The file couldn’t be prepared. Check the wording and your browser’s download settings.");
    }
  }
  function pick(index?:number) {
    setChoice(index);
    hideSample();
    requestAnimationFrame(()=>(index===undefined ? start : result).current?.focus({preventScroll:true}));
  }

  // Billing can also change the sample client. Keep each copy but clear the
  // previous visitor’s answer and download notice before showing the next one.
  if (lastClient !== client) {
    setLastClient(client);
    restart();
  }
  useEffect(()=>{
    if (!showDestination || !window.matchMedia("(max-width:760px)").matches) return;
    const footer=save.current, heading=result.current, message=outcome.current;
    if (!footer || !heading || !message) return;
    // Keep the example disclaimer visible even when the download won't fit.
    const bottom=window.innerHeight-12;
    const revealMessage=message.getBoundingClientRect().bottom-bottom;
    const revealDownload=footer.getBoundingClientRect().bottom-bottom;
    const keepHeading=heading.getBoundingClientRect().top-12;
    const distance=Math.max(revealMessage,Math.min(keepHeading,revealDownload));
    if (distance>0) window.scrollBy({top:distance,behavior:"instant"});
  },[showDestination, sampleTime]);

  function openEditor() {
    if (!editor.current) return;
    editor.current.open=true;
    editor.current.querySelector("summary")?.focus({preventScroll:true});
    editor.current.scrollIntoView({block:"start"});
  }

  const clientSwitch = <div role="group" aria-label="Choose a client app" className={s.switch}>
    {sampleClients.map(({name,service},i)=><button type="button" key={name} aria-pressed={client===i}
      onClick={()=>setClient(i)}>{name}<small aria-hidden>{service}</small></button>)}
  </div>;

  return <section id="agency" aria-labelledby="agency-title" className={s.agency}>
    <div className={s.grid}>
      <div className={s.controls} role="group" aria-label="Edit the agency demo">
        <p className={s.kicker}>For HighLevel &amp; ClickFunnels agencies</p>
        <h1 id="agency-title">Your agency’s own<br/><em>AI app builder.</em></h1>
        {mode === "website" && <p className={s.availability}><strong>Working quiz demo · AI is off</strong> The paid pilot hasn’t opened.</p>}
        <p className={s.pitch}>You’d host the builder on your domain. Clients would turn your templates into apps for their customers. Your brand appears alongside “Powered by Overskill.”</p>
        {local ? <>
          <p className={s.scope}><strong>Local demo.</strong> Change the quiz and download it. Try it as a visitor, then import that same file in Admin to share it with a sample client.</p>
          <p className={s.scope}><strong>What gets saved?</strong> Admin saves your brand and templates on this computer. The clients are fictional. AI, payments and bookings are off.</p>
        </> : mode === "agency" ? <>
          <p className={s.scope}><strong>Sample quiz.</strong> These clients are fictional. Editing here won’t change a client workspace, run AI or make a booking.</p>
          <p className={s.scope}><strong>This installation</strong> lets an administrator turn a downloaded quiz into a template. You choose which clients get it.</p>
        </> : <>
          <p className={s.scope}><strong>Sample agency · <bdi>{display}</bdi></strong><br/><strong>Example client · {account.name}</strong><br/>{example}</p>
          <p className={s.scope}><strong>Try it here.</strong> Edit the quiz and save a working copy offline. We wrote this example by hand. The clients are fictional. No bookings are made and nothing goes to a CRM.</p>
          <p className={s.scope}><a className={s.guideLink} href={setupGuide} target="_blank" rel="noopener noreferrer">Get the free starter on GitHub<span aria-hidden> ↗</span></a> Import this quiz and give it to a sample client on your computer.</p>
        </>}
        {installed && <p className={s.scope}><strong>The paid pilot hasn’t opened.</strong> Approved agencies would pay for the builder and invite clients. Clients would buy their own AI credits.</p>}
        <div className={s.introActions}>
          <a className={s.next} href="#sample-quiz">Try the sample quiz <ArrowDown size={17} aria-hidden/></a>
          <a className={s.accessLink} href="#access">{installed ? "Get code or ask about the pilot" : "Free starter vs. paid pilot"}</a>
        </div>
        <div className={s.try}>
          <h2>One template, two client quizzes</h2>
          {mode === "website" ? <p><strong>As the agency,</strong> name the builder both clients use. <strong>As a client,</strong> edit just your quiz. {preset === 1 ? <><strong>As the marketing team,</strong> check your sales funnel.</> : <><strong>As a visitor,</strong> try an answer.</>}</p> : <p>We wrote this example by hand. Your builder name appears on both quizzes. Edits change only the selected client’s copy. AI and bookings are off.</p>}
        </div>
        <label>Builder name<input maxLength={36} value={brand} autoComplete="off" spellCheck={false} placeholder={initialBrand}
          onChange={e=>{setBrand(e.target.value);setNotice(""); setDataNotice("");}}/></label>
        <details id="quiz-editor" className={s.editor} ref={editor}>
          <summary><SlidersHorizontal size={15} aria-hidden/>Edit this client’s quiz<ChevronDown size={16} aria-hidden/></summary>
          <div className={s.field}><label htmlFor="agency-template">Starting template</label><span className={s.select}>
            <select id="agency-template" value={preset} onChange={e=>{quiz.select(Number(e.currentTarget.value));restart();}}>
              {library.map((item,i)=><option key={item.title} value={i}>{item.title}</option>)}
            </select><ChevronDown aria-hidden size={16}/>
          </span></div>
          <div className={s.rule}/>
          <div className={s.groupTitle}>Editing {account.name}</div>
          <div className={s.field}><label htmlFor="agency-headline">Quiz headline</label><textarea id="agency-headline" rows={2} value={template.headline} maxLength={92}
            aria-describedby={issue?"agency-error":undefined} autoComplete="off" spellCheck={false}
            onChange={e=>update({headline:e.currentTarget.value})}/></div>
          <div className={s.field}><label htmlFor="agency-question">Quiz question</label><textarea id="agency-question" rows={2} value={template.question} maxLength={130} autoComplete="off"
            aria-describedby={issue?"agency-error":undefined} onChange={e=>update({question:e.currentTarget.value})}/></div>
          <details className={s.answers}>
            <summary>Edit answers and results <ChevronDown size={16} aria-hidden/></summary>
            <p className={s.hint}>Each answer shows its own result. Use public wording only. Leave out links and contact details.</p>
            {template.choices.map((item,i)=><div key={i} className={s.pair}>
              <label>Answer {i+1}<input value={item.label} maxLength={50} autoComplete="off"
                aria-describedby={issue?"agency-error":undefined} onChange={e=>updateAnswer(i,"label",e.currentTarget.value)}/></label>
              <label htmlFor={"agency-result-"+i}>Result {i+1}</label><textarea id={"agency-result-"+i} rows={3} value={item.result} maxLength={200} autoComplete="off"
                aria-describedby={issue?"agency-error":undefined} onChange={e=>updateAnswer(i,"result",e.currentTarget.value)}/>
            </div>)}
          </details>
          <label>Button text<input value={template.cta} maxLength={42} autoComplete="off" spellCheck={false}
            aria-describedby={issue?"agency-error":undefined} onChange={e=>update({cta:e.target.value})}/></label>

          <p className={s.hint}>All results use this button. It opens {preset === 0 ? "sample times" : "a sample checklist"} in the demo.</p>
          <div className={s.actions}>
            <button type="button" className={s.download} disabled={!!issue} onClick={()=>{restart(); jump(visitor.current);}}>
              Try quiz <ArrowDown size={16} aria-hidden/>
            </button>
            <button type="button" aria-label="Reset agency demo" onClick={()=>{
              onReset(); quiz.reset(); restart();
            }}><RotateCcw size={14} aria-hidden/>Reset</button>
          </div>
          <p className={s.hint}>{installed
            ? "Choose Download offline quiz below the preview. You can play it or import it here. Reloading clears your edits."
            : "Choose Download offline quiz below the preview to keep a playable copy. Reloading clears your edits."}</p>
          {!installed && <a className={s.setupLink} href="#agency-setup" onClick={()=>{
            const info=document.getElementById("agency-setup");
            if(info instanceof HTMLDetailsElement) info.open=true;
          }}>Developer export · Quiz JSON <ArrowDown size={15} aria-hidden/></a>}
          {installed && <details className={s.jsonExport}>
            <summary>Need a JSON file? <ChevronDown size={15} aria-hidden/></summary>
            <p>Use quiz data for a builder that asks for JSON. It includes only the wording.</p>
            <button type="button" className={s.exportData} disabled={!!issue} onClick={download}>
              <ArrowDownToLine size={16} aria-hidden/> Download quiz data (JSON)
            </button>
            <div role="status" className={s.notice}>{dataNotice}</div>
          </details>}
        </details>
        {issue && <p role="alert" id="agency-error" className={s.error}>{issue}</p>}

      </div>
      <div className={s.window} id="sample-quiz" tabIndex={-1} data-site={!installed || undefined}>
        {!installed && clientSwitch}
        <div className={s.top}>
          <div><span className={s.mark} aria-hidden><Layers3 size={18}/></span><strong>{display}</strong></div>
          {installed ? <span className={s.tag}>Demo · No live AI</span> :
            <button type="button" className={s.editDemo} onClick={openEditor}><SlidersHorizontal size={15} aria-hidden/>Go to editor</button>}
        </div>
        {installed && clientSwitch}
        <div className={s.stage} ref={visitor} tabIndex={-1} data-client={client} role="region" aria-label="Visitor preview">
          {installed ? <div className={s.topline}><span>Visitor view</span><span><Globe size={13} aria-hidden/> {account.domain}</span>
            <button type="button" className={s.jump} onClick={openEditor}>Go to editor <ArrowUp size={14} aria-hidden/></button></div> :
            <div className={s.topline}><span>{audience} view</span><small>Demo · No live AI</small></div>}
          <div className={s.preview} key={key}>
            <div className={s.logo}><span aria-hidden>{account.initial}</span>{account.name}</div>
            {choice === undefined ? <>
              <h3 ref={start} tabIndex={-1}>{template.headline.trim() || "Your quiz headline"}</h3>
              <p>{template.question.trim() || "Your quiz question"}</p>
              <div className={s.options}>{template.choices.map(({label},i)=>
                <button key={i} type="button" disabled={!!issue} onClick={()=>pick(i)}>{label.trim() || "Answer "+(i+1)}<ArrowRight size={16} aria-hidden/></button>
              )}</div>
            </> : <div key={choice} className={s.result}>
              <h3 ref={result} tabIndex={-1}>{template.choices[choice].label}</h3>
              <p>{template.choices[choice].result}</p>
              <p id="sample-destination" className={s.sampleHint}>{preset === 0
                ? "Try sample times here. Nothing gets booked."
                : "Try the checklist here. No sign-up needed."}</p>
              <button type="button" className={s.cta} aria-describedby="sample-destination" aria-controls="sample-next"
                aria-expanded={showDestination} onClick={()=>showDestination ? hideSample() : setShowDestination(true)}>
                {template.cta.trim() || "Your button text"}<ChevronDown size={16} aria-hidden/>
              </button>
              <div ref={outcome} id="sample-next">
                {showDestination && (preset === 0 ? <div className={s.target}>
                  <div role="group" aria-label="Sample times" className={s.times}>
                    {sampleTimes.map(time=><button type="button" key={time} aria-pressed={sampleTime === time}
                      onClick={()=>setSampleTime(time)}>{time}</button>)}
                  </div>
                  <p role="status">{sampleTime ? `You picked ${sampleTime}. Nothing was booked or sent.` : "Pick a sample time."}</p>
                </div> : <ol className={s.target} aria-label="Funnel checklist">
                  {sampleChecklist.map(step=><li key={step}>{step}</li>)}
                </ol>)}
              </div>
              <button type="button" className={s.back} onClick={()=>pick()}><ArrowLeft size={14} aria-hidden/>Try another answer</button>
            </div>}
            <div className={s.byline}>Built with {display} <span>·</span> Powered by Overskill</div>
          </div>
          <p className={s.context}>{preset === 1
            ? <>This checklist helps {account.name}’s team review its own funnel. It doesn’t read or change anything in {account.service}.</>
            : <>A live quiz could link to {account.name}’s {account.service} {account.destination.toLowerCase()}. This demo sends no data.</>}</p>
        </div>
        <div ref={save} className={s.save}>
          <div><b>Keep this quiz</b><p id="quiz-download-scope">{installed
            ? <>Play offline with the same {preset === 0 ? "sample times" : "checklist"}.</>
            : "The file plays offline without the editor. No public link is created."}</p></div>
          <button type="button" className={s.playable} aria-describedby="quiz-download-scope" disabled={!!issue} onClick={()=>{
            try {
              downloadSampleQuiz(template,display,account.name);
              setNotice(installed ? "Open the file to play the quiz, or choose Import quiz in Admin to reuse the wording." :
                "Open the downloaded file to try the quiz. You can also import this file in the free starter. Reloading clears your edits here.");
            } catch { setNotice("Use a sample name without links or email. Check your download settings."); }
          }}><ArrowDownToLine size={16} aria-hidden/>Download offline quiz</button>
          {!installed && <a className={s.agentLink} href="#agent">Set up this quiz with an agent <ArrowRight size={15} aria-hidden/></a>}
        </div>
        <div role="status" className={s.notice}>{notice}</div>
      </div>
    </div>
    {installed ? <div className={s.transfer}>
      <p id="quiz-transfer"><b>Download offline quiz</b> saves one playable file. In Admin, choose <b>Templates → Import quiz</b> and select that same file. Review the wording and pick a client. Your saved brand stays the same.</p>
      <a href={local ? quizAdmin : "/admin"} target="_blank" rel="noopener noreferrer" aria-describedby="quiz-transfer">Open agency admin <ArrowRight size={15} aria-hidden/></a>
    </div> : <details className={s.setup} id="agency-setup" aria-labelledby="agency-setup-title" tabIndex={-1}>
      <summary id="agency-setup-title">Use this quiz in the free starter</summary>
      <p>Choose <b>Download offline quiz</b> to keep a playable file. <a className={s.guideLink} href={setupGuide} target="_blank" rel="noopener noreferrer">Set up the free starter<span aria-hidden> ↗</span></a> on your computer. Open Admin and choose <b>Templates → Import quiz</b>. Select that same file to reuse its wording. Your brand and client accounts stay separate.</p>
      <p>Need just the wording? You can import this JSON file instead.</p>
      <p id="quiz-data-source"><strong>{account.name}</strong> · {template.headline}</p>
      <button type="button" className={s.exportData} aria-describedby="quiz-data-source" disabled={!!issue} onClick={download}>
        <ArrowDownToLine size={16} aria-hidden/> Download quiz data (JSON)
      </button>
      <div role="status" className={s.notice}>{issue ? "Check the quiz wording in the editor before exporting." : dataNotice}</div>
      <ol>
        <li><b>Set up the demo</b><p>With the editor installed, open Admin as Alice, load Forma Studio and save. In a separate browser profile, create Bob’s workspace.</p></li>
        <li><b>Share with one client</b><p>As Alice, choose <strong>Templates → Import quiz</strong> and match the headline to your preview. Choose <strong>Selected creators</strong>, confirm Bob’s account and publish the template.</p></li>
        <li><b>Check client access</b><p>As Bob, open the quiz under Campaign templates and add a sample booking link. Sign in as Cara to confirm she can’t see Bob’s template.</p></li>
      </ol>
    </details>}
  </section>;
}
