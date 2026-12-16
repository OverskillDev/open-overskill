import { useEffect, useId, useRef, useState } from "react";
import { ArrowUpRight, Check, Copy, Globe2, Loader2, Plus, RefreshCw, X } from "lucide-react";
import type { DomainChange, DomainView, PreviousPublication } from "@/lib/app-domains-types";
import { safePreviewUrl } from "@/components/builder/PreviewPanel";
import styles from "./app-domains.module.css";

type Props = {
  appId: string;
  appName: string;
  customerId: string;
  disabled: boolean;
  request: <T>(path: string, body?: unknown, signal?: AbortSignal, expectedCustomer?: string) => Promise<T>;
};
type Panel = "details" | "add" | "remove";

const dnsStatus = { pending: "Pending", verified: "Verified", failed: "Failed", dns_conflict: "Conflict" };
const sslStatus = { pending: "Pending", initializing: "Initializing", active: "Active", failed: "Failed" };
const allowance = "This app needs a separate domain allowance. Buying build credits won’t add domains.";

// Keep this check separate from the domain editor. It can only read, and
// returning from another tab requires fresh proof before showing a link.
export function PreviousRelease({ appId, appName, jobId, customerId, disabled, demo, stopped, request }: Props & { jobId:string; demo:boolean; stopped:boolean }) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef<AbortController | null>(null);
  const [view, setView] = useState<PreviousPublication | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const name = demo ? "Published demo" : "Live version";
  const path = "/api/workspace/apps/" + encodeURIComponent(appId);

  async function check() {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setView(null);
    setPending(true);
    setError("");
    try {
      const next = await request<PreviousPublication>(path + "/domains?previousFor=" + encodeURIComponent(jobId),
        undefined, controller.signal, customerId);
      if (controller.signal.aborted || !dialog.current?.open) return;
      const url = safePreviewUrl(next.url);
      if (next.simulated !== demo || !url || (demo ? url !== path + "/preview?published=1" : !url.startsWith("https://"))) {
        throw new Error();
      }
      setView({...next, url});
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error && "status" in failure
        ? failure.message : "We couldn’t check this release. Try again before sharing.");
    } finally {
      if (running.current === controller) {
        running.current = null;
        setPending(false);
      }
    }
  }

  useEffect(() => {
    function clearOnLeave() {
      if (document.hidden && dialog.current?.open) {
        running.current?.abort();
        setView(null);
        setPending(false);
        setError("");
      }
    }
    document.addEventListener("visibilitychange", clearOnLeave);
    return () => {
      running.current?.abort();
      document.removeEventListener("visibilitychange", clearOnLeave);
    };
  }, []);

  return <>
    <button type="button" className={styles.trigger} disabled={disabled}
      onClick={event => {
        // WebKit leaves pointer-clicked buttons unfocused. Give the dialog a return target.
        event.currentTarget.focus({ preventScroll: true });
        dialog.current?.showModal();
        void check();
      }} aria-haspopup="dialog">
      <Globe2 size={14} />{demo ? "Check demo site" : "Check live site"}
    </button>
    <dialog className={styles.dialog} ref={dialog} aria-labelledby={title} onClose={() => {
      if (!dialog.current?.open) running.current?.abort();
    }}>
      <header className={styles.header}>
        <div><h2 id={title}>{name}</h2><p>{appName}</p></div>
        <button type="button" aria-label="Close site check" onClick={() => dialog.current?.close()}><X size={18} /></button>
      </header>
      <div className={styles.body}>
        {pending ? <p className={styles.notice} role="status"><Loader2 className={styles.spinner} size={15} />Checking the previous release…</p>
          : error ? <p className={styles.error} role="alert">{error}</p>
          : !view ? <p role="status">Check again to see the latest published version.</p> : <>
            <p className={styles.notice} role="status"><Check size={16} aria-hidden="true" />{demo
              ? "Your previous demo is saved. Only you can open it in this workspace."
              : stopped ? "Visitors see the previous release. The latest edit didn’t go live."
              : "Visitors see the previous release. Your latest edits are still in the draft."}</p>
            {!demo && <div className={styles.publicAddress}><p>Published link</p><strong>{view.url}</strong></div>}
            <section className={styles.releaseDomains} aria-label="Custom domains">
              <h3>Custom domains</h3>
              {view.domainsUnavailable ? <p>Domain status is unavailable. Check again before sharing a custom address.</p>
                : !view.domains ? <p>Domain checks are off for this builder.</p>
                : view.domains.length === 0 ? <p>No custom domains are connected to this app.</p>
                : view.domains.map(row => <div key={row.id} className={styles.releaseDomain}>
                  <strong>{row.domain}</strong>
                  <p>{row.primary && "Primary · "}{row.operational ? "Ready" : "Not ready"}{demo && " · Simulation"}</p>
                  <div className={styles.status}>
                    <span data-ready={row.dns === "verified"}>DNS<strong>{dnsStatus[row.dns]}</strong></span>
                    <span data-ready={row.ssl === "active"}>HTTPS<strong>{sslStatus[row.ssl]}</strong></span>
                  </div>
                </div>)}
              {view.domains && <p>{demo ? "This demo uses sample addresses. No public site was created." :
                "This check is read-only. For urgent domain changes, contact your administrator."}</p>}
            </section>
          </>}
        <div className={styles.actions}>
          {view && <a href={view.url} className={styles.primary} target="_blank" rel="noopener noreferrer">
            {demo ? "Open previous demo" : "Open live site"}<ArrowUpRight size={15} /></a>}
          <button type="button" disabled={pending || disabled} onClick={() => void check()}><RefreshCw size={14} />Check again</button>
        </div>
      </div>
    </dialog>
  </>;
}

function RecordField({ label, value }: { label: string; value: string }) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(""), 2200);
    return () => window.clearTimeout(timeout);
  }, [feedback]);

  async function copy() {
    try { await navigator.clipboard.writeText(value); setFeedback("Copied"); }
    catch { setFeedback("Select and copy manually"); }
  }

  return <div className={styles.field}>
    <div><span>{label}</span> <span role="status">{feedback}</span><code>{value}</code></div>
    <button type="button" aria-label={"Copy " + label.toLowerCase()} onClick={copy}>
      {feedback === "Copied" ? <Check size={15} /> : <Copy size={15} />}
    </button>
  </div>;
}

export function AppDomains({ appId, appName, customerId, disabled, request }: Props) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef<AbortController | null>(null);
  const [snapshot, setSnapshot] = useState<DomainView | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [panel, setPanel] = useState<Panel>("details");
  const [input, setInput] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const view = refreshRequired && panel === "details" ? null : snapshot;
  const selected = view?.selected;
  const hostname = input.trim().toLowerCase();

  useEffect(() => () => running.current?.abort(), []);

  // The production receipt can stay valid after a custom domain is removed
  // in another tab. A response already in flight cannot clear this hold.
  useEffect(() => {
    function onLeave() {
      if (document.hidden && dialog.current?.open && !snapshot?.simulated &&
          (snapshot?.selected || running.current)) setRefreshRequired(true);
    }
    document.addEventListener("visibilitychange", onLeave);
    return () => document.removeEventListener("visibilitychange", onLeave);
  }, [snapshot]);

  function switchPanel(next: Panel) {
    setPanel(next);
    setInput("");
    setConsent(false);
    setError("");
    dialog.current?.scrollTo(0, 0);
  }

  async function load(change?: DomainChange, domainId?: number) {
    if (running.current || !dialog.current?.open || document.hidden) return;
    if (refreshRequired) {
      setSnapshot(null);
      setRefreshRequired(false);
    }
    const controller = new AbortController();
    running.current = controller;
    setPending(change ? "Updating domain…" : "Loading domains…");
    setError("");
    const path = "/api/workspace/apps/" + encodeURIComponent(appId) + "/domains";
    try {
      const next = await request<DomainView>(
        domainId == null ? path : path + "?domainId=" + domainId,
        change ? { ...change, confirm: true } : undefined, controller.signal, customerId,
      );
      if (controller.signal.aborted || !dialog.current?.open) return;
      setSnapshot(next);
      switchPanel("details");
    } catch (failure) {
      if (controller.signal.aborted || !dialog.current?.open) return;
      const response = failure instanceof Error && "status" in failure;
      if (!response || !("code" in failure) || failure.code !== "invalid_domain") setSnapshot(null);
      setError(response ? failure.message : "We couldn’t confirm the current state. Refresh domains before trying again.");
      dialog.current.scrollTo(0, 0);
    } finally {
      if (running.current === controller) {
        running.current = null;
        setPending("");
      }
    }
  }

  function open(trigger: HTMLButtonElement) {
    running.current?.abort();
    running.current = null;
    setSnapshot(null);
    switchPanel("details");
    trigger.focus({ preventScroll: true });
    dialog.current?.showModal();
    void load();
  }

  function update(action: "check" | "primary" | "remove") {
    if (selected) void load({ action, domainId: selected.id, domain: selected.domain });
  }

  const adding = view?.canAdd && (!selected || panel === "add");
  const removing = selected && panel === "remove";
  return <>
    <button type="button" className={styles.trigger} disabled={disabled} onClick={event => open(event.currentTarget)} aria-haspopup="dialog">
      <Globe2 size={14} />Custom domains
    </button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={title} onClose={() => {
      if (!dialog.current?.open) running.current?.abort();
    }}>
      <header className={styles.header}>
        <div><h2 id={title}>Custom domains</h2><p>{appName}</p></div>
        <button type="button" aria-label="Close domains" onClick={() => dialog.current?.close()}><X size={18} /></button>
      </header>
      <div className={styles.body}>
        {pending && <p className={styles.notice} role="status"><Loader2 className={styles.spinner} size={15} />{pending}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        {!view && !pending && <>
          {refreshRequired && !error && <p role="status" id={title + "-refresh"}>Domain settings may have changed. Refresh to see which addresses are connected.</p>}
          <button type="button" autoFocus={refreshRequired} aria-describedby={refreshRequired && !error ? title + "-refresh" : undefined}
            onClick={() => void load()}><RefreshCw size={14} />Refresh domains</button>
        </>}
        {view?.simulated && <p className={styles.notice}>Demo only · Use a fictional .test domain. No DNS or website changes.</p>}
        {view?.notice && !pending && !error && <p role="status">{view.notice}</p>}
        {view && !view.enabled && <p>Custom domains aren’t enabled here. {allowance}</p>}
        {view?.enabled && <fieldset className={styles.stack} disabled={!!pending || disabled}>
          {adding ? <form className={styles.stack} onSubmit={event => {
            event.preventDefault();
            if (/^www\./.test(hostname)) return setError("Use a dedicated address without a www prefix.");
            if (view.simulated && !hostname.endsWith(".test")) return setError("Use a fictional .test domain for this demo.");
            if (consent && hostname) void load({ action: "add", domain: input.trim() });
          }}>
            <label className={styles.input}>Domain name
              <input type="text" required value={input} onChange={event => { setInput(event.target.value); setConsent(false); setError(""); }}
                placeholder={view.simulated ? "quiz.northwind.test" : "quiz.yourbrand.com"}
                autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={253} aria-describedby={title + "-help"} />
            </label>
            <p id={title + "-help"}>Use a dedicated subdomain you control. Skip www, https:// and paths. Avoid an address that already hosts a site.</p>
            <div className={styles.consent}>
              <label><input type="checkbox" required checked={consent} onChange={event => setConsent(event.target.checked)} aria-describedby={title + "-consent"} />I manage this domain</label>
              <p id={title + "-consent"}>{view.simulated ? "This simulates setup." : "Connecting links this address to the app. You’ll update DNS at your provider."} The first working domain may become primary automatically.</p>
            </div>
            <div className={styles.actions}>
              <button type="submit" className={styles.primary} disabled={!hostname || !consent}>Connect domain</button>
              {selected && <button type="button" onClick={() => switchPanel("details")}>Cancel</button>}
            </div>
          </form> : removing && selected ? <form className={styles.stack} onSubmit={event => {
            event.preventDefault();
            if (input === selected.domain) update("remove");
          }}>
            <h3>Remove {selected.domain}?</h3>
            <p>{selected.primary && "This is your primary address. "}Visitors may lose access at this address. Removal leaves DNS untouched. Verify cleanup before reusing this domain elsewhere.</p>
            <label className={styles.input}>Type the domain to confirm
              <input type="text" required value={input} onChange={event => setInput(event.target.value)}
                autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={253} />
            </label>
            <div className={styles.actions}>
              <button type="button" onClick={() => switchPanel("details")}>Cancel</button>
              <button type="submit" className={styles.remove} disabled={input !== selected.domain}>Confirm removal</button>
            </div>
          </form> : selected && <>
            <div className={styles.selection}>
              {view.domains.length > 1 ? <select aria-label="Selected domain" value={selected.domain} onChange={event => {
                const target = view.domains.find(item => item.domain === event.target.value);
                if (target) void load(undefined, target.id);
              }}>
                {view.domains.map(item => <option key={item.id} value={item.domain}>{item.domain}</option>)}
              </select> : <h3>{selected.domain}</h3>}
              {selected.primary && <span className={styles.badge}><Check size={13} />Primary</span>}
            </div>
            <div className={styles.status} role="status">
              <span data-ready={selected.dns === "verified"}>DNS <strong>{dnsStatus[selected.dns]}</strong></span>
              <span data-ready={selected.ssl === "active"}>HTTPS <strong>{sslStatus[selected.ssl]}</strong></span>
            </div>
            {selected.operational ? !view.simulated && <p>HTTPS is active. Visit the address and check that it opens this exact app before sharing.</p> :
              <p>{view.simulated ? "Simulate verification to see how the domain would look when ready." :
                selected.dns === "dns_conflict" || selected.dns === "failed" || selected.ssl === "failed"
                  ? "Compare the records below with your DNS settings. Ask your administrator for help before replacing existing records."
                  : "DNS and HTTPS must both be ready. Check again after DNS changes have had time to spread."}</p>}
            <div className={styles.actions}>
              {!pending && !view.simulated && selected.operational && <a className={styles.primary} href={"https://" + selected.domain} target="_blank" rel="noopener noreferrer">Visit site<ArrowUpRight size={15} /></a>}
              <button type="button" onClick={() => update("check")}><RefreshCw size={14} />{view.simulated ? "Simulate verification" : "Check status"}</button>
              {selected.operational && !selected.primary && <button type="button" onClick={() => update("primary")}>Make primary</button>}
            </div>
            {selected.records.length > 0 && <details className={styles.records} key={selected.id} open={!selected.operational}>
              <summary>DNS records</summary>
              <p>{view.simulated ? "Example records only." : "At your DNS host, enter the records below. Set CNAME to DNS only. " + (selected.apex
                ? "These names are relative to your domain. Confirm your host supports a root CNAME first."
                : "Avoid adding your domain twice if the host fills it in.")}</p>
              {selected.records.map(record => <div className={styles.record} key={record.type + ":" + record.name + ":" + record.value}>
                <div><strong>{record.type}</strong> · TTL {record.ttl}s</div>
                <RecordField label="Name" value={record.name} />
                <RecordField label="Value" value={record.value} />
              </div>)}
            </details>}
            {!selected.recordsComplete && <p>More DNS records may follow. Check again before sharing.</p>}
            <div className={styles.footer}>
              {view.canAdd && <button type="button" onClick={() => switchPanel("add")}><Plus size={15} />Add another</button>}
              <button type="button" className={styles.remove} onClick={() => switchPanel("remove")}>Remove domain</button>
            </div>
          </>}
          {!view.canAdd && !removing && <p>{selected ? "No additional domains are available." :
            "You can still use the published link. " + allowance}</p>}
        </fieldset>}
      </div>
    </dialog>
  </>;
}
