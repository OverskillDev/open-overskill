"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Loader2, ReceiptText, RefreshCw } from "lucide-react";
import styles from "./workspace.module.css";

type Read = <T>(path: string, signal: AbortSignal) => Promise<T>;
type Activity = { days: { date: string; requests: number }[]; total: number; activeDays: number };
type Receipt = {
  id: string; receiptId: string; credits: number; priceCents: number; currency: "USD";
  purchaseStatus: "completed" | "partially_refunded" | "refunded";
  createdAt: string; updatedAt: string; readAvailable: boolean;
};
type History = { receipts: Receipt[]; next: string | null };

const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const stamp = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric",
  hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });
const requests = (n: number) => n.toLocaleString() + (n === 1 ? " request" : " requests");

// Only this installation's build reservations. Never infer credit use from a request.
export function BuildActivity({ read }: { read: Read }) {
  const [activity, setActivity] = useState<Activity>();
  const [failed, setFailed] = useState(false);
  const [index, setIndex] = useState(29);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    read<{ activity: Activity }>("/api/workspace?view=activity", signal).then(result => {
      if (signal.aborted) return;
      if (result.activity?.days?.length !== 30) { setFailed(true); return; }
      setActivity(result.activity);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [read, retry]);

  if (failed) return <div className={styles.limitsHeader} role="status">
    <p>Build history is unavailable.</p>
    <button className={styles.refreshLimits} onClick={() => setRetry(n => n + 1)}>Retry history</button>
  </div>;
  if (!activity) return <p role="status">Reading build history…</p>;
  const { days, total, activeDays } = activity;
  const day = days[index];
  const peak = Math.max(1, ...days.map(d => d.requests));
  const date = (i: number) => shortDate.format(new Date(days[i].date));
  const selection = date(index) + " · " + requests(day.requests);
  return <section className={styles.activity} aria-label="Build activity">
    <div className={styles.limitsHeader}>
      <h3>Last 30 days</h3>
      <span>{requests(total)} · {activeDays} active {activeDays === 1 ? "day" : "days"}</span>
    </div>
    {total > 0 ? <>
      <div className={styles.chart}>
        {days.map((d,i) => <span key={d.date} aria-hidden="true" data-selected={i === index}>
          <i style={{height: (100 * d.requests / peak) + "%"}} data-empty={d.requests === 0} />
        </span>)}
        <input type="range" min="0" max="29" step="1" value={index} aria-label="Day of build activity"
          aria-valuetext={selection + " UTC"} onChange={e => setIndex(e.currentTarget.valueAsNumber)} />
      </div>
      <div className={styles.axis}><span>{date(0)}</span><strong>{selection}</strong><span>Today</span></div>
      <p>Choose a day to see builds and edits requested here. Includes today and pending requests. Dates use UTC.</p>
    </> : <p>No build or edit requests in this builder over the last 30 days.</p>}
  </section>;
}

const historyPath = "/api/workspace/purchases?view=history";
const statusLabels = { completed: "Payment confirmed", partially_refunded: "Partial reversal", refunded: "Payment reversed" };

// Include only references and the original quote. A saved status can be stale.
export function BillingSupport({ accountId, order }: {
  accountId: string;
  order: Pick<Receipt, "id" | "createdAt" | "currency"> & {
    receiptId: string | null; credits: number | null; priceCents: number | null;
  };
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [result, setResult] = useState("");
  const details = [
    "Account reference " + accountId,
    "Request reference " + order.id,
    ...(order.receiptId ? ["Receipt reference " + order.receiptId] : []),
    "Requested (UTC) " + order.createdAt,
    ...(order.credits != null ? ["Original pack " + order.credits + " credits"] : []),
    ...(order.priceCents != null ? ["Original price " + order.currency + " " + (order.priceCents / 100).toFixed(2)] : []),
  ];
  async function copy() {
    try {
      await navigator.clipboard.writeText(details.join("\n"));
      setResult("Copied. Nothing was sent.");
    } catch {
      if (field.current?.closest("details")?.open) field.current.select();
      setResult("Copy the selected text manually.");
    }
  }
  return <details className={styles.billingSupport} onToggle={e => { if (!e.currentTarget.open) setResult(""); }}>
    <summary>Billing support details</summary>
    <p>Share these details privately with your agency through Help. Keep payment links and card details private.</p>
    <textarea ref={field} aria-label="Order details for support" rows={details.length + 2} readOnly value={details.join("\n")} />
    <div><button type="button" className={styles.secondaryButton} onClick={() => void copy()}>
      <Copy size={14}/>Copy support details
    </button><span role="status">{result}</span></div>
  </details>;
}

// Keep older receipts independent of the active checkout, including on a failed read.
export function PreviousPurchases({ accountId, read, refreshBalance, price }: {
  accountId: string; read: Read; refreshBalance: () => Promise<void>; price: (receipt: Receipt) => string;
}) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<History>();
  const [pages, setPages] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [checked, setChecked] = useState("");
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function loadPage(cursors: string[]) {
    const before = cursors.at(-1);
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    setBusy("page"); setError(""); setChecked("");
    try {
      const result = await read<History>(historyPath + (before ? "&before=" + encodeURIComponent(before) : ""), controller.signal);
      if (controller.signal.aborted) return;
      setPages(cursors);
      setHistory(result);
    } catch {
      if (!controller.signal.aborted) setError("Couldn’t load this page of receipts. Try again from the most recent purchases.");
    } finally {
      if (!controller.signal.aborted) setBusy("");
    }
  }

  async function check(row: Receipt) {
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    setBusy(row.id); setError(""); setChecked("");
    try {
      const { receipt } = await read<{receipt: Receipt}>(historyPath + "&id=" + encodeURIComponent(row.id), controller.signal);
      if (controller.signal.aborted) return;
      if (receipt.id !== row.id || receipt.receiptId !== row.receiptId || !receipt.readAvailable) throw new Error();
      setHistory(prev => prev && { ...prev, receipts: prev.receipts.map(item => item.id === row.id ? receipt : item) });
      setChecked(row.id);
      // In particular, two different partial reversals can have the same label.
      await refreshBalance();
    } catch {
      if (controller.signal.aborted) return;
      setHistory(prev => prev && { ...prev, receipts: prev.receipts.map(item =>
        item.id === row.id ? { ...item, readAvailable: false } : item) });
    } finally {
      if (!controller.signal.aborted) setBusy("");
    }
  }

  return <div className={styles.history}>
    <button className={styles.historyToggle} aria-expanded={open} aria-controls="previous-purchases" onClick={() => {
      if (open) { pending.current?.abort(); setHistory(undefined); setBusy(""); }
      else void loadPage([]);
      setOpen(!open);
    }}>
      <ReceiptText size={16} aria-hidden="true" /> Previous purchases <ChevronDown size={16} aria-hidden="true"/>
    </button>
    <section id="previous-purchases" aria-label="Previous purchases" hidden={!open} aria-busy={!!busy}>
      {history?.receipts.length === 0 && <p>No earlier confirmed purchases for this account in this builder.</p>}
      {!!history?.receipts.length && <>
        <p>These are the original pack amounts and last known payment states. Check each receipt for changes. For refund amounts, contact billing support with the receipt reference.</p>
        {history.receipts.map(row => {
          const checking = busy === row.id;
          return <article key={row.id} className={styles.oldReceipt} data-testid="previous-receipt">
            <div>
              <h3>{row.credits.toLocaleString()} credits · {price(row)}</h3>
              <time dateTime={row.createdAt}>{stamp.format(new Date(row.createdAt))}</time>
              <p>Receipt <code>{row.receiptId}</code></p>
            </div>
            <div role="status">
              <strong>{statusLabels[row.purchaseStatus]}</strong>
              <p>{checked === row.id ? "Checked " : "Last checked "}<time dateTime={row.updatedAt}>{stamp.format(new Date(row.updatedAt))}</time></p>
              {!row.readAvailable && <p className={styles.purchaseError}>Couldn’t verify the latest status. Showing the saved receipt.</p>}
            </div>
            <button className={styles.secondaryButton} disabled={!!busy} onClick={() => void check(row)}>
              {checking ? <Loader2 className={styles.spinner} size={14}/> : checked === row.id
                ? <Check className={styles.receiptChecked} size={14}/> : <RefreshCw size={14}/>}
              {checking ? "Checking…" : "Check status"}
            </button>
            <BillingSupport accountId={accountId} order={row}/>
          </article>;
        })}
      </>}
      {error && <div role="alert"><p className={styles.purchaseError}>{error}</p>
        <button className={styles.refreshLimits} onClick={() => void loadPage([])}>Reload history</button></div>}
      {busy === "page" && <p role="status">Reading receipts…</p>}
      {history && (pages.length > 0 || history.next) && <div className={styles.limitsHeader}>
        <button className={styles.refreshLimits} disabled={!!busy || !pages.length} onClick={() => void loadPage(pages.slice(0,-1))}><ChevronLeft size={15}/> Newer</button>
        <span aria-live="polite">Page {pages.length + 1}</span>
        <button className={styles.refreshLimits} disabled={!!busy || !history.next} onClick={() => history.next && void loadPage([...pages,history.next])}>Older <ChevronRight size={15}/></button>
      </div>}
    </section>
  </div>;
}
