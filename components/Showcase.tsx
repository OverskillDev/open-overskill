"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowRight, ArrowUpRight, Check, CheckCircle2, ChevronRight, Clipboard,
  Code2, Github, Link2, Pencil, RotateCcw, Sparkles, Terminal, Users,
} from "lucide-react";
import { BrandMark, BrandName } from "@/components/BrandMark";
import { examples, findExample, sourceUrl, type Example } from "@/lib/showcase";
import { examplePreview } from "@/lib/example-preview";
import s from "./showcase.module.css";

const source = sourceUrl + "/blob/main/";
const setup = [
  "git clone " + sourceUrl + ".git",
  "cd open-overskill",
  "npm ci",
  "npm run setup",
  "npm run doctor -- --customer",
  "npm run dev",
].join("\n");

function Copy({label, value, icon = false}: {label:string; value:()=>string; icon?:boolean}) {
  const [result, setResult] = useState("");
  const [fallback, setFallback] = useState("");
  useEffect(() => {
    if (!result) return;
    const timeout = setTimeout(()=>setResult(""), 2400);
    return () => clearTimeout(timeout);
  }, [result]);
  async function copy(){
    const text = value();
    try {
      await navigator.clipboard.writeText(text);
      setFallback(""); setResult("Copied");
    } catch {
      setFallback(text); setResult("Select and copy below");
    }
  }
  return <div className={s.copy}>
    <button type="button" aria-label={label} onClick={copy}>
      {result && !fallback ? <Check size={15}/> : icon ? <Link2 size={15}/> : <Clipboard size={15}/>}
      {result || label}
    </button>
    <span role="status" className={s.sr}>{result}</span>
    {fallback && <textarea aria-label={label+" manually"} readOnly autoFocus onFocus={e=>e.currentTarget.select()} value={fallback}/>}
  </div>;
}

function Examples({example, select, local}: {example:Example;select:(e:Example)=>void;local:boolean}) {
  const [edited, setEdited] = useState(false);
  const [brand, setBrand] = useState("");
  const [naming, setNaming] = useState(false);
  const tabs = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  useEffect(()=>{
    const bar = tabs.current!, indicator = pill.current!;
    function place(instant:boolean) {
      const tab = bar.querySelector<HTMLElement>('[aria-selected="true"]')!;
      if (instant) indicator.style.transition = "none";
      indicator.style.transform = "translateX(" + tab.offsetLeft + "px)";
      indicator.style.width = tab.offsetWidth + "px";
      if (instant) { void indicator.offsetWidth; indicator.style.transition = ""; }
    }
    place(!indicator.style.width);
    const onResize=()=>place(true);
    window.addEventListener("resize",onResize);
    return ()=>window.removeEventListener("resize",onResize);
  },[example.id]);
  const choose = (item:Example) => {
    select(item); setEdited(false); setNaming(false);
    window.history.replaceState(window.history.state,"","/?example="+item.id+"#examples");
  };
  function move(event:KeyboardEvent<HTMLButtonElement>, index:number) {
    const dest = {ArrowRight:(index+1)%3, ArrowLeft:(index+2)%3, Home:0, End:2}[event.key];
    if(dest === undefined) return;
    event.preventDefault();choose(examples[dest]);
    tabs.current?.querySelectorAll("button")[dest].focus();
  }
  return <section id="examples" aria-label="Interactive builder examples" className={s.gallery}>
    <div className={s.toolbar}>
      <div className={"t-tabs "+s.tabs} role="tablist" aria-label="Choose your audience" ref={tabs}>
        <span className="t-tabs-pill" ref={pill} aria-hidden="true"/>
        {examples.map((item,i)=><button key={item.id} role="tab" className="t-tab"
          id={"tab-"+item.id} aria-selected={item.id===example.id} aria-controls="example"
          tabIndex={item.id===example.id?0:-1} onClick={()=>choose(item)} onKeyDown={e=>move(e,i)}>{item.audience}</button>)}
      </div>
      <Copy key={example.id} icon label="Copy example link" value={()=>new URL("/?example="+example.id+"#examples",location.origin).href}/>
    </div>
    <div className={s.window} role="tabpanel" id="example" aria-labelledby={"tab-"+example.id} data-brand={example.color}>
      <div className={s.panel} key={example.id}>
        {naming ? <form className={s.naming} onSubmit={event=>{
          event.preventDefault();
          setBrand(String(new FormData(event.currentTarget).get("brand") || "").trim());
          setNaming(false);
        }}>
          <label>Preview your builder name<input name="brand" maxLength={36} placeholder={example.name} defaultValue={brand} autoFocus autoComplete="off"
            onKeyDown={e=>{if(e.key==="Escape")setNaming(false)}}/></label>
          <button type="submit">Apply</button>
          <button type="button" onClick={()=>setNaming(false)}>Cancel</button>
        </form> : <div className={s.logo}><span>{example.mark}</span>
          <button type="button" onClick={()=>setNaming(true)} aria-label="Preview your builder name" title="Preview your builder name">{brand || example.name} <Pencil size={14}/></button>
        </div>}
        {brand && !naming && <button className={s.clear} onClick={()=>setBrand("")}>Private preview · Reset name</button>}
        <p className={s.audience}>{example.description}</p>
        <div className={s.bubble}>{example.prompt}</div>
        <div className={s.reply}><Sparkles size={16}/><strong>{example.assistant}</strong></div>
        <p className={s.done}><CheckCircle2 size={15}/>{example.title}</p>
        {edited && <p className={s.done} role="status"><CheckCircle2 size={15}/><span>{example.editTitle}</span></p>}
        <div className={s.action}>
          <p>{edited ? "Check off a task in the updated preview." : example.edit}</p>
          <button type="button" onClick={()=>setEdited(v=>!v)}>
            {edited ? <>Undo edit <RotateCcw size={15}/></> : <>Try this edit <ArrowRight size={15}/></>}
          </button>
        </div>
        <small>Interactive sample · No AI calls or charges</small>
      </div>
      <iframe key={example.id+String(edited)} className={s.frame} title={example.title+" interactive example"}
        sandbox="" referrerPolicy="no-referrer" srcDoc={examplePreview({demoExample:{id:example.id,edited}},brand)} />
    </div>
    <div className={s.caption}>
      <span>Try your name with the pencil. Shared links use the original sample.</span>
      <a href={local?"/admin?example="+example.id:"#setup"}>Set up this example <ArrowRight size={16}/></a>
    </div>
  </section>;
}

export function Showcase({local, initial}: {local:boolean; initial?:string}){
  const [example, setExample] = useState<Example>(findExample(initial) ?? examples[0]);
  useEffect(()=>{
    function readUrl(){
      const params=new URLSearchParams(window.location.search);
      setExample((params.getAll("example").length===1 && findExample(params.get("example"))) || examples[0]);
    }
    readUrl();window.addEventListener("popstate",readUrl);
    return ()=>window.removeEventListener("popstate",readUrl);
  },[]);
  const operator = local ? "/white-label" : source+"WHITE_LABEL.md";
  return <div className={s.site}>
    <header className={s.nav}>
      <a href="/" className="wordmark" aria-label="Open Overskill home"><BrandMark/><span><BrandName lightClassName="wordmark-light"/></span></a>
      <nav aria-label="Main navigation">
        <a href="#examples">Examples</a>
        <a href={operator}>White label</a>
        <a href={local?"/guide":"#setup"}>Quickstart</a>
        <a href={sourceUrl}><Github size={16}/> GitHub <ArrowUpRight size={13}/></a>
      </nav>
    </header>
    <main>
      <section className={s.hero}>
        <a className={s.license} href={source+"LICENSE"}><i/> MIT LICENSE <span>/</span> NEXT.JS + TYPESCRIPT <ArrowUpRight size={13}/></a>
        <h1>We open sourced<br/><em>Overskill’s builder UI.</em></h1>
        <p>Give your customers an AI app builder with your name on it. Fork the starter interface, admin console and API adapter. Overskill runs live generation.</p>
        <div className={s.actions}>
          <a className="button primary" href="#examples">Try the examples <ArrowRight size={16}/></a>
          <a className="button secondary" href={sourceUrl}><Github size={17}/> Get the source</a>
        </div>
      </section>
      <Examples local={local} example={example} select={setExample}/>
      <section className={s.steps} id="setup">
        <div>
          <div className={s.kicker}>Run it yourself</div>
          <h2>Make {example.name}<br/>your own.</h2>
          <p>Start with Node.js 22.23 or newer. The local demo uses fictional accounts and simulated builds. No key or card required.</p>
          <ol>
            <li>Open {local ? <a href={"/admin?example="+example.id}>Admin</a> : <code>127.0.0.1:3577/admin?example={example.id}</code>} in the local demo. Explore as Alice, load {example.name} and save.</li>
            <li>Open <code>/workspace</code> in a private window. Continue as Bob, create a workspace and choose <strong>{example.title}</strong>.</li>
            <li>Build, try the suggested edit, then publish the demo. Sign back in to reopen the same app.</li>
          </ol>
        </div>
        <div className={s.install}>
          <div className={s.code}>
            <div><span><Terminal size={16}/> Terminal</span><Copy label="Copy commands" value={()=>setup}/></div>
            <pre><code>{setup}</code></pre>
          </div>
          <a href={source+"SETUP_WITH_AN_AGENT.md"}>Set up with a coding agent <ArrowUpRight size={15}/></a>
          <a href={source+"EXAMPLES.md"}>Read the full walkthrough <ArrowUpRight size={15}/></a>
        </div>
      </section>
      <section className={s.details}>
        <div className={s.kicker}>From demo to launch</div>
        <h2>What comes with the code?</h2>
        <div className={s.grid}>
          <article><Code2/><h3>Run your own builder</h3><p>Change the brand, assistant, prompts and support contact. Give creators separate workspaces and set app and daily build limits.</p><a href={operator}>Operator handbook <ChevronRight size={15}/></a></article>
          <article><Users/><h3>Add it to your product</h3><p>Use the composer, conversation and preview components in your app. Connect your identity provider and keep credentials on your server.</p><a href={local?"/guide#components":source+"COMPONENTS.md"}>Explore components <ChevronRight size={15}/></a></article>
          <article><Sparkles/><h3>Connect live generation</h3><p>Overskill manages generation, runtime and billing. Approval is required. Each creator funds their own workspace. Attribution stays visible.</p><a href="https://www.overskill.com/developers/partners">Partner API <ArrowUpRight size={15}/></a></article>
        </div>
        <details><summary>Is all of Overskill open source?</summary><p>The MIT license covers the original starter code, including the example builder and server adapter. The generation pipeline, hosted services, model access and brand rights are separate.</p></details>
        <details><summary>Can I sell access to my own branded builder?</summary><p>Confirm eligibility and commercial terms with <a href="mailto:sales@overskill.com">sales@overskill.com</a> before buying a plan. The demo doesn’t grant resale rights. Subscribing alone won’t activate hosted white label.</p></details>
        <details><summary>What does the demo publish?</summary><p>Demo publishing creates a private preview for the signed-in local creator. It doesn’t put an app online, send a booking, approve client work or charge a card. For verified login and deployment, read the <a href={source+"CUSTOMER_AUTH.md"}>hosting guide</a>.</p></details>
      </section>
    </main>
    <footer className={s.footer}><span>Open Overskill · Powered by Overskill</span><a href={sourceUrl}>GitHub</a><a href={operator}>Setup &amp; support</a><a href="https://www.overskill.com">Overskill <ArrowUpRight size={14}/></a></footer>
  </div>;
}
