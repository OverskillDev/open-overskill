"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, Check, ChevronRight, Circle,
  CircleAlert, Code2, Coins, Copy, Folder, Globe2, LayoutGrid, Loader2, LogOut,
  MessageSquare, Plus, RefreshCw, Rocket, ShieldCheck, Sparkles, UserRound,
} from "lucide-react";
import { parseTracker, trackerExample, trackerStart } from "@/lib/tracker-demo";
import type { TrackerTemplate } from "@/lib/white-label";
import { examples } from "@/lib/showcase";
import { BrandMark, BrandName } from "@/components/BrandMark";
import { brandStyle, quizFragment, type Brand, type CampaignCopy, type CampaignTemplate, type WorkspaceLimits } from "@/lib/white-label";
import { CampaignEditor, CampaignLibrary, CampaignReview, generationCostNotice, type CampaignInput, type QuizComparison } from "./CampaignEditor";
import { BillingSupport, BuildActivity, PreviousPurchases } from "./AccountActivity";
import { AppDomains, PreviousRelease } from "./AppDomains";
import { PrivateDraft, remainingReviewTime, type PublicationReview } from "./PrivateDraft";
import { ThemeToggle } from "@/components/ThemeToggle";
import { PreviewPanel, safePreviewUrl } from "@/components/builder/PreviewPanel";
import { CreditAccountNotice } from "@/components/builder/CreditAccountNotice";
import { formatCredits, purchaseReturnId, workspaceFundingState, type CreditAccountSnapshot } from "@/lib/credit-account";
import type { ChatMessage, StatusResponse } from "@/lib/types";
import styles from "./workspace.module.css";

type WorkspaceFundingState = ReturnType<typeof workspaceFundingState> | "checking";

type Customer = { id: string; name: string; email: string; simulated: boolean };
type Identity = { authenticated: boolean; user?: Customer; loginAvailable: boolean; demoAvailable: boolean };
type WorkspaceApp = {
  id: string; name: string; prompt: string; jobId: string | null;
  status: StatusResponse | null; messages: ChatMessage[]; publishedUrl: string | null; publicationRef?: string;
  deployState: "idle" | "queued" | "demo" | "published";
  createdAt: string; updatedAt: string; simulated: boolean;
  submissionState?: "confirmed" | "unknown" | "pending";
  attention?: string; deployIssue?: string; publicationFailed?: true; unpublishedChanges?: boolean;
  receiptCheck?: "build" | "edit" | "deploy";
  campaign?: CampaignCopy;
  privatePreview?: true;
  tracker?: true;
};
type BuilderAccess = "active" | "inactive" | "unknown";
type QuizDraft = { revision: string; template: CampaignTemplate; campaign: CampaignInput;
  update?: true; previousQuestion?: string; previousButton?: string; previousLinks?: { cta: string; destination: string }[] };
type QuizSummary = { revision: string; templateId?: string; title?: string; needsDestination?: true; update?: { title: string; version: number } };
type WorkspaceData = { quizOnly?: true; privatePreview?: true; quizDraft?: QuizSummary; builderAccess: BuilderAccess; limits: WorkspaceLimits; credential?: { expiresAt:string|null; expired:boolean; verifiedForRenewal?:boolean; deadline?:number }; operator?: boolean; administratorOnly?: boolean; user: Customer; apps: WorkspaceApp[]; templates?: CampaignTemplate[]; trackers?: TrackerTemplate[]; provisioned: boolean; setupStatus: "new" | "pending" | "review" | "failed" | "ready"; mode: "demo" | "live" };
type BuildReference = { requestId: string; appId?: string };
type BuildReceipt = { requestId: string; app: WorkspaceApp; limits: WorkspaceLimits };
type ReceiptResult = { state: "accepted" | "held" | "rejected"; app: WorkspaceApp | null; requestId?: string };

// Only opaque references survive a reload in this tab. Authentication and
// ownership come from the server. No prompts, destinations or keys go here.
const referenceKey = (customer: string) => "open-overskill:build:" + customer;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
// The link selects a version from this account’s normal library. Never send
// the fragment to sign-in, use it to request a quiz or act on the user’s behalf.
const quizTab = "open-overskill:quiz-link";
function quizHint(hash: string) {
  const match = /^#quiz=([a-f0-9-]{36})[.]([1-9][0-9]{0,15})$/.exec(hash);
  return match && uuid.test(match[1]) && Number.isSafeInteger(Number(match[2])) ? hash : "";
}

function rememberQuizLink(fragment: string) {
  try {
    if (fragment) sessionStorage.setItem(quizTab, JSON.stringify({ fragment, expires: Date.now() + 15 * 60_000 }));
    else sessionStorage.removeItem(quizTab);
  } catch { /* Reopen the original link after sign-in if storage is unavailable. */ }
}

function initialQuizLink() {
  const url = new URL(window.location.href);
  try {
    const pending = sessionStorage.getItem(quizTab);
    sessionStorage.removeItem(quizTab);
    if (!url.search && !url.hash && pending) {
      const hint = JSON.parse(pending);
      if (hint?.expires > Date.now() && typeof hint.fragment === "string" && quizHint(hint.fragment)) {
        url.hash = hint.fragment;
        window.history.replaceState(window.history.state, "", url);
      }
    }
  } catch { /* Tab storage is optional. */ }
  return url.search ? "" : quizHint(url.hash);
}

function savedReference(customer: string): BuildReference | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(referenceKey(customer)) || "null");
    if (typeof value?.requestId !== "string" || !uuid.test(value.requestId) ||
      (value.appId !== undefined && (typeof value.appId !== "string" || !uuid.test(value.appId)))) return null;
    return { requestId: value.requestId, appId: value.appId };
  } catch { return null; }
}
function rememberBuild(customer: string, ref: BuildReference | null) {
  try {
    if (ref) sessionStorage.setItem(referenceKey(customer), JSON.stringify(ref));
    else sessionStorage.removeItem(referenceKey(customer));
  } catch { /* Storage can be disabled. Keep the in-memory hold and server record. */ }
}
type CreditPack = { id: string; name: string; credits: number; priceCents: number; currency: string; description?: string };
type Packs = { builderAccess: BuilderAccess; packs: CreditPack[]; checkoutAvailable: boolean; simulated: boolean; message?: string };
type Purchase = {
  id: string; packId: string; checkoutState: "submitting" | "open" | "unknown" | "resolved" | "rejected";
  receiptId: string | null; createdAt: string;
  purchaseStatus: string | null; credits: number | null; priceCents: number | null; currency: "USD";
  checkoutUrl: string | null; checkoutPaused?: boolean; builderAccess?: BuilderAccess; creditsGranted: boolean; readAvailable: boolean; updatedAt: string; message: string;
};

const ideas = [
  { title: "A client portal", icon: Folder, prompt: "Build a client portal for a creative agency. Include projects, a project status timeline, shared files, and a feedback form. Use a clean, warm design." },
  { title: "A course companion", icon: Code2, prompt: "Build a course companion for an online photography class. Include a lesson library, weekly assignments, and a progress dashboard with a welcoming editorial design." },
  { title: "A service estimator", icon: Coins, prompt: "Build an interactive service estimator for a home cleaning business. Let visitors choose rooms, cleaning frequency, and extras, then show an estimate and a request form." },
];

class RequestError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}

// A session change discards the previous customer's receipt reference. An
// empty marker keeps unrelated checkouts hidden until deliberate navigation.
function afterIdentityChange() {
  return new URLSearchParams(window.location.search).has("purchase_id") ? "/workspace?purchase_id=" : "/workspace";
}

// A provider redirect can outlive the one-time login attempt. This tab remembers
// only that a buyer was returning. It can withhold checkout, never authorize it.
const paymentTab = "open-overskill:returning-buyer";
function signInReturn(params: URLSearchParams) {
  const hint = purchaseReturnId(params);
  try {
    if (hint !== undefined) sessionStorage.setItem(paymentTab, "1");
    else if (params.get("access") === "expired" && sessionStorage.getItem(paymentTab) === "1") return "";
    else sessionStorage.removeItem(paymentTab);
  } catch {
    if (params.get("access") === "expired") return "";
  }
  return hint;
}

// The opaque starter order ID is only a reminder to withhold a payment
// prompt. Never store Whop URLs or use this marker to look up a receipt.
const returnedOrderKey = "open-overskill:checkout-return";
function checkoutChannel(order: string) {
  try { return new BroadcastChannel(returnedOrderKey + ":" + order); }
  catch { return null; } // Cross-tab reminders are optional.
}

function returnedToOrder(order: string) {
  if (window.history.state?.[returnedOrderKey] === order) return true;
  try { return sessionStorage.getItem(returnedOrderKey) === order; }
  catch { return false; }
}

function rememberOrderReturn(order: string) {
  try { sessionStorage.setItem(returnedOrderKey, order); }
  catch {
    // A browser may disallow session storage. Retain the hold on this entry.
    window.history.replaceState({ ...window.history.state, [returnedOrderKey]: order }, "");
  }
}

const signInIssues = {
  invitation: ["Check your invitation", "This account isn’t on the guest list. Use the account your agency invited. If your provider picks a different account, try a private window."],
  verify: ["Verify your email", "Finish email verification with your sign-in provider. Then come back here and sign in again with that same account."],
  expired: ["Start a fresh sign-in", "This sign-in expired or opened in another browser. Continue here and finish in the same tab. Use the latest sign-in you started."],
  retry: ["Sign-in didn’t finish", "Try again with the same account. If this keeps happening, contact support with the time it happened. Keep sign-in links and codes private."],
};
type SignInIssue = keyof typeof signInIssues;

async function request<T>(path: string, body?: unknown, signal?: AbortSignal, expectedCustomer?: string): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin", cache: "no-store", signal,
    ...(path.endsWith("/preview") || path.includes("?view=publication&release=") ? { redirect: "error" } : {}),
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(expectedCustomer ? { "X-Open-Overskill-Customer": expectedCustomer } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let payload: Record<string, unknown>;
  try { payload = await response.json(); }
  catch { throw new RequestError("The workspace could not read this response. Refresh to check its current state.", response.status); }
  if (!response.ok) {
    // A fresh page discards customer-specific app, draft, and credit state.
    // Never replay the rejected action under the new account.
    if (response.status === 401 || payload.code === "customer_session_changed") window.location.replace(afterIdentityChange());
    throw new RequestError(typeof payload.message === "string" ? payload.message : typeof payload.error === "string" ? payload.error : "That request did not complete. Refresh to check the current state before trying again.", response.status, typeof payload.code === "string" ? payload.code : undefined);
  }
  return payload as T;
}

async function readWorkspace(customer?: string, signal?: AbortSignal) {
  const home = await request<WorkspaceData & { checkedAt?: number }>("/api/workspace", undefined, signal, customer);
  const credential = home.credential;
  if (home.mode === "live" && credential?.expiresAt && !credential.expired) {
    // Keep the device clock out of the access decision. Core and the host
    // enforce expiry. This local countdown retires the old view.
    const remaining = Date.parse(credential.expiresAt) - (home.checkedAt ?? Date.now());
    if (Number.isFinite(remaining)) credential.deadline = performance.now() + Math.max(0, remaining);
  }
  return home;
}

function problem(error: unknown) { return error instanceof Error ? error.message : "Something went wrong. Refresh to check the current state."; }
function accessRefusal(error: unknown) {
  return error instanceof RequestError && (
    (error.status === 403 && error.code === "operator_inactive") ||
    (error.status === 503 && error.code === "operator_access_unknown") ||
    ["creator_paused", "creator_key_expired", "workspace_app_limit", "daily_limit",
      "supervised_purchase_closed", "supervised_build_closed", "supervised_publish_closed"].includes(error.code || "")
  );
}
function definiteBuildRefusal(error: unknown) {
  if (!(error instanceof RequestError)) return false;
  if (error.status === 503 && (error.code === "credits_unavailable" || error.code === "model_unverified" ||
      error.code === "draft_verification_failed" || accessRefusal(error))) return true;
  return error.status >= 400 && error.status < 500 && (accessRefusal(error) || [
    "invalid_input", "invalid_campaign", "invalid_destination", "invalid_tracker", "stale_campaign", "stale_template", "draft_changed",
    "build_in_progress", "build_rejected", "workspace_changed", "workspace_required", "app_not_found",
    "credits_required", "credits_reserved", "submission_unresolved", "customer_session_changed", "session_ended", "receipt_access_changed",
    "customer_session_required", "credential_expired", "creator_access_denied",
  ].includes(error.code || ""));
}
function fundingRefusal(error: unknown) {
  return error instanceof RequestError && (
    (error.status === 402 && (error.code === "credits_required" || error.code === "build_rejected")) ||
    (error.status === 409 && error.code === "credits_reserved") ||
    (error.status === 503 && error.code === "credits_unavailable")
  );
}
function resetLabel(value: string) {
  const date = new Date(value);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }) + " at 00:00 UTC";
}
function working(app: WorkspaceApp | null) { return app?.status?.status === "queued" || app?.status?.status === "processing"; }
function needsAttention(app: WorkspaceApp) {
  return app.submissionState === "unknown" || app.submissionState === "pending" || Boolean(app.attention || app.receiptCheck);
}
function confirmed(app: WorkspaceApp | null | undefined, id: string): app is WorkspaceApp {
  return !!app && app.id === id && !needsAttention(app) && app.submissionState === "confirmed" &&
    typeof app.name === "string" && typeof app.prompt === "string" && Array.isArray(app.messages) &&
    typeof app.jobId === "string" && !!app.jobId && app.status?.job_id === app.jobId &&
    ["queued", "processing", "completed", "failed", "cancelled"].includes(app.status.status) &&
    ["idle", "queued", "published", "demo"].includes(app.deployState);
}
function PublicLink({ id, jobId, customerId, url, release, disabled, onError, actionRef }: {
  id: string; jobId: string; customerId: string; url: string; release: string; disabled: boolean;
  onError: (copy: boolean) => void; actionRef: React.Ref<HTMLButtonElement>;
}) {
  const [state, setState] = useState<"idle" | "checking" | "copied" | "manual">("idle");
  const running = useRef<AbortController | null>(null);
  useEffect(() => {
    if (state !== "copied") return;
    const reset = window.setTimeout(() => setState("idle"), 3000);
    return () => window.clearTimeout(reset);
  }, [state]);
  const verify = useCallback(async (copy: boolean) => {
    if (running.current || disabled || document.hidden) return;
    const controller = new AbortController();
    running.current = controller;
    setState("checking");
    try {
      const result = await request<{ id: string; jobId: string; url: string }>(
        "/api/workspace/apps/" + encodeURIComponent(id) + "?view=publication&release=" + encodeURIComponent(release), undefined,
        AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]), customerId);
      if (controller.signal.aborted) return;
      if (result.id !== id || result.jobId !== jobId || result.url !== url) throw new Error("Release changed");
      if (!copy) { setState("idle"); return; }
      try {
        await navigator.clipboard.writeText(result.url);
        if (!controller.signal.aborted) setState("copied");
      } catch {
        if (!controller.signal.aborted) setState("manual");
      }
    } catch {
      if (!controller.signal.aborted) onError(copy);
    } finally {
      if (running.current === controller) running.current = null;
    }
  }, [id, jobId, customerId, url, release, disabled, onError]);
  // Retire pending reads and the manual address when switching apps or tabs.
  // Returning can check the receipt, but only a click can write the clipboard.
  useLayoutEffect(() => {
    function cancel() { running.current?.abort(); running.current = null; }
    function visibility() {
      if (document.hidden) { cancel(); setState("checking"); }
      else void verify(false);
    }
    if (disabled) setState("idle");
    document.addEventListener("visibilitychange", visibility);
    return () => { cancel(); document.removeEventListener("visibilitychange", visibility); };
  }, [disabled, verify]);
  const checking = state === "checking" && !disabled;
  return <>
    <form action={"/api/workspace/apps/" + encodeURIComponent(id)} method="get" target="_blank" rel="noopener noreferrer" className={styles.openPublic}>
      <input type="hidden" name="view" value="open" />
      <input type="hidden" name="release" value={release} />
      <button type="submit" disabled={checking || disabled} title="Check the published link and open it in a new tab">
        Open app<ArrowUpRight size={14} aria-hidden="true" />
      </button>
    </form>
    <button ref={actionRef} className={styles.copyPublic} type="button" aria-label="Copy public link" disabled={disabled}
      aria-disabled={checking} onClick={() => void verify(true)}>
      {state === "copied" ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
      <span role="status">{checking ? "Checking link…" : state === "copied" ? "Public link copied." : "Copy public link"}</span>
    </button>
    {state === "manual" && <label className={styles.manualPublic}>Select and copy this public address
      <input aria-label="Public app address" autoFocus value={url} readOnly onFocus={event => event.currentTarget.select()} />
    </label>}
  </>;
}

const receiptLabel = { build: "build", edit: "edit", deploy: "publication" } as const;
const publicationAccepted = "Publication request accepted. Check the app for its publishing status.";
function appStatus(app: WorkspaceApp) {
  if (needsAttention(app)) return "Needs review";
  if (working(app)) return "Building";
  if (app.status?.status === "failed") return "Needs attention";
  if (app.status?.status === "cancelled") return "Build cancelled";
  if (app.deployState === "demo") return "Local demo";
  if (app.publicationFailed) return "Publication failed";
  if (app.deployIssue) return app.deployState === "queued" ? "Publication unconfirmed" : "Check publication";
  if (app.deployState === "published") return "Published";
  if (app.deployState === "queued") return "Publish requested";
  return app.unpublishedChanges ? "Unpublished changes" : "Draft";
}

function hasPendingProgress(app: WorkspaceApp) {
  return !needsAttention(app) && !!app.jobId && (working(app) || app.deployState === "queued");
}

// The library is a snapshot. Leave held submissions to the receipt workflow.
// Check up to four jobs per click. Start with the ones we didn’t check last time.
async function checkSavedApps(home: WorkspaceData, previouslyChecked: string[]) {
  const pending = home.apps.filter(hasPendingProgress);
  const order = new Map(previouslyChecked.map((id, index) => [id, index]));
  pending.sort((a,b) => (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1));
  const batch = pending.slice(0, 4);
  const signal = AbortSignal.timeout(10000);
  const failed = new Set<string>();
  const latest = new Map<string, WorkspaceApp>();
  await Promise.all(batch.map(async saved => {
    try {
      const {app} = await request<{app: WorkspaceApp}>(
        `/api/workspace/apps/${encodeURIComponent(saved.id)}`, undefined, signal, home.user.id);
      // A different tab may have started another edit or a held submission.
      // Keep a new hold visible. Never present another job as this one's result.
      if (app.id !== saved.id || app.simulated !== saved.simulated ||
          (!needsAttention(app) && (!confirmed(app, saved.id) || app.jobId !== saved.jobId))) {
        throw new Error("App changed during refresh");
      }
      latest.set(saved.id, app);
    } catch { failed.add(saved.id); }
  }));
  const apps = home.apps.map(saved => latest.get(saved.id) ?? saved);
  const remaining = pending.slice(batch.length);
  return { apps, failed, remaining: remaining.length, checked: batch.length,
    order: [...remaining, ...batch].map(item => item.id) };
}

function money(pack: { priceCents: number; currency: string }) {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: pack.currency.toUpperCase(), maximumFractionDigits: 2 }).format(pack.priceCents / 100); }
  catch { return "Price unavailable"; }
}
function pendingPurchase(purchase: Purchase | null) {
  return Boolean(purchase && ["submitting", "open", "unknown"].includes(purchase.checkoutState));
}
function safeCheckoutUrl(value: string | null | undefined) {
  if (!value || !/^https:\/\/whop\.com(?:\/|$)/i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "whop.com" && !url.port && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
function purchaseLabel(purchase: Purchase | null) {
  if (!purchase) return "Checking checkout";
  if (purchase.purchaseStatus === "processing") return "Payment processing";
  if (purchase.purchaseStatus === "failed") return "Payment failed";
  if (purchase.purchaseStatus === "expired") return "Checkout expired";
  if (purchase.purchaseStatus === "completed") return "Payment confirmed";
  if (purchase.purchaseStatus === "partially_refunded") return "Partial reversal";
  if (purchase.purchaseStatus === "refunded") return "Payment reversed";
  return { submitting: "Preparing checkout", open: "Payment pending", unknown: "Needs confirmation", resolved: "Purchase updated", rejected: "Checkout unavailable" }[purchase.checkoutState];
}
function paymentStatus(status: string | null) {
  if (status === "partially_refunded") return "Partial reversal";
  if (status === "refunded") return "Reversed";
  return status ? status[0].toUpperCase() + status.slice(1) : "Not reported";
}
function relativeDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Saved" : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function Workspace({brand, hosted = false}: {brand: Brand; hosted?: boolean}) {
  // Remount on expiration so a delayed editor, payment or preview response
  // cannot reopen the old client view. Never replay the action that was pending.
  const [session, setSession] = useState(0);
  const recheck = useCallback(() => setSession(n => n + 1), []);
  return <WorkspaceSession key={session} brand={brand} hosted={hosted} recheck={recheck}/>;
}

function WorkspaceSession({brand, hosted, recheck}: {brand: Brand; hosted: boolean; recheck: () => void}) {
  const router = useRouter();
  const templateTarget = useRef<HTMLButtonElement>(null);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [signInIssue, setSignInIssue] = useState<SignInIssue>();
  const [adminRetry, setAdminRetry] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceData | null>(null);
  const [appCheck, setAppCheck] = useState<Awaited<ReturnType<typeof checkSavedApps>>>();
  const checkOrder = useRef<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [retiringTo, setRetiringTo] = useState<string>();
  const [error, setError] = useState("");
  const [action, setAction] = useState("");
  const [view, setView] = useState<"initial" | "apps" | "credits" | { creditsFrom: string }>("initial");
  const [quizLink, setQuizLink] = useState("");
  const [activeApp, setActiveApp] = useState<WorkspaceApp | null>(null);
  const [servedReview,setServedReview] = useState<PublicationReview>();
  const [closedReview,setClosedReview] = useState<string>();
  const review = servedReview && servedReview.customerId===workspace?.user.id && servedReview.appId===activeApp?.id &&
    servedReview.jobId===activeApp.jobId ? servedReview : undefined;
  const reviewRef = review?.reference;
  const canSubmit = !!review?.cutoff && closedReview!==reviewRef && remainingReviewTime(review)>0;
  useEffect(() => {
    if (!review?.cutoff) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const remaining=remainingReviewTime(review);
      if (remaining<=0) setClosedReview(review.reference);
      else timer=setTimeout(check,Math.ceil(remaining));
    };
    check();
    window.addEventListener("pageshow",check);
    document.addEventListener("visibilitychange",check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow",check);
      document.removeEventListener("visibilitychange",check);
    };
  },[review]);
  const [campaign, setCampaign] = useState<(CampaignTemplate & { appId?: string; expectedJobId?: string | null; adopting?: true; saved?: QuizDraft; comparison?: QuizComparison }) | null>(null);
  const draftPanel = useRef<HTMLElement>(null);
  const [staleLinkJob, setStaleLinkJob] = useState<string>();
  const linkChange = useRef<BroadcastChannel | null>(null);
  const linkRevision = useRef(0);
  const [campaignStale, setCampaignStale] = useState<boolean | QuizComparison>(false);
  // Keep the template version paired with its unsent wording. It is never
  // applied to an edit, a quiz, or a different workspace.
  const [newDraft, setNewDraft] = useState<{ text:string; tracker?:Pick<TrackerTemplate,"id"|"version"> }>({ text:"" });
  const { text:prompt, tracker:trackerSource } = newDraft;
  // This component is remounted on sign-out or identity change. Keep unsent
  // text here only, never in a checkout URL, browser storage or an API read.
  const [editDrafts, setEditDrafts] = useState(() => new Map<string,{ text: string; jobId: string | null }>());
  const editDraft = activeApp && editDrafts.get(activeApp.id);
  const editPrompt = editDraft?.text ?? "";
  const submittedText = useRef<(BuildReference & { text:string }) | null>(null);
  function setEditPrompt(text: string) {
    if (!activeApp) return;
    setEditDrafts(previous => {
      const next = new Map(previous);
      if (text) next.set(activeApp.id, { text, jobId: activeApp.jobId });
      else next.delete(activeApp.id);
      return next;
    });
  }
  function clearSubmittedText(requestId?: string) {
    const sent = submittedText.current;
    if (!sent || sent.requestId !== requestId) return;
    submittedText.current = null;
    const appId = sent.appId;
    if (!appId) {
      setNewDraft(previous => previous.text.trim() === sent.text ? { text:"" } : previous);
      return;
    }
    setEditDrafts(previous => {
      if (previous.get(appId)?.text.trim() !== sent.text) return previous;
      const next = new Map(previous);
      next.delete(appId);
      return next;
    });
  }
  const [account, setAccount] = useState<CreditAccountSnapshot | null>(null);
  const [creditLoading, setCreditLoading] = useState(false);
  const [creditError, setCreditError] = useState("");
  const [packs, setPacks] = useState<Packs | null>(null);
  const [packsError, setPacksError] = useState("");
  const [offerNotice, setOfferNotice] = useState("");
  const [purchase, setPurchase] = useState<Purchase | null>(null);
  const [purchaseLoaded, setPurchaseLoaded] = useState(false);
  const [purchaseLoading, setPurchaseLoading] = useState(false);
  const [purchaseError, setPurchaseError] = useState("");
  const [returnHint, setReturnHint] = useState<string>();
  // Only the tab that just requested checkout leads with the payment action.
  // A fresh tab cannot know whether the buyer already paid elsewhere.
  const [newOrderId, setNewOrderId] = useState<string>();
  const [returnedOrder, setReturnedOrder] = useState<string>();
  const unverifiedReturn = returnHint !== undefined;
  const [purchaseUncertain, setPurchaseUncertain] = useState(false);
  const [purchasePollPaused, setPurchasePollPaused] = useState(false);
  const [pollError, setPollError] = useState("");
  const [pollRevision, setPollRevision] = useState(0);
  const [appLoading, setAppLoading] = useState(false);
  const [missingBuild, setMissingBuild] = useState<BuildReference | null>(null);
  const [uncertainPublication, setUncertainPublication] = useState<string>();
  const [receiptMessage, setReceiptMessage] = useState("");
  const balancePanel = useRef<HTMLElement>(null);
  const receiptStatus = useRef<HTMLParagraphElement>(null);
  const linkAction = useRef<HTMLButtonElement>(null);
  const focusLinkFor = useRef<string | null>(null);
  const uncertainWrite = Boolean(missingBuild || uncertainPublication);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const selectionRef = useRef(0);
  const mounted = useRef(true);
  const writePending = useRef(false);
  const customerIdRef = useRef<string | undefined>(undefined);
  const purchaseRequestRef = useRef(0);
  const packsRequestRef = useRef(0);
  const purchaseDeadlineRef = useRef(0);
  const returnReceiptRef = useRef<string | null>(null);
  const creditRequestRef = useRef(0);
  const limitsRequestRef = useRef(0);
  const [templateCheck, setTemplateCheck] = useState<"idle" | "checking" | "done" | "failed">("idle");
  const [limitsLoading, setLimitsLoading] = useState(false);
  const [limitsError, setLimitsError] = useState(false);
  const customerId = workspace?.user.id;
  const readActivity = useCallback(<T,>(path: string, signal: AbortSignal) =>
    request<T>(path, undefined, signal, customerId), [customerId]);
  const limits = workspace?.limits;
  const supervised = workspace?.mode === "live" ? limits?.supervised : undefined;
  const restoredPilot = supervised?.restored === true;
  const quizOnly = !!supervised && !restoredPilot && workspace?.quizOnly === true;
  const paused = Boolean(limits?.paused);
  const builderHeld = workspace?.mode === "live" && workspace.builderAccess !== "active";
  // Capability and receipt reads can discover a lapse before the next focus
  // event. Only an explicit workspace recheck may restore access.
  const holdBuilder = useCallback((access?: BuilderAccess) => {
    if (access === "inactive" || access === "unknown") {
      setWorkspace(previous => previous ? { ...previous, builderAccess: access, templates: [], trackers: [] } : previous);
    }
  }, []);
  const expireView = useCallback(() => {
    if (!mounted.current) return;
    mounted.current = false;
    recheck();
  }, [recheck]);
  // An idle preview or receipt can stay open after the agency revokes access.
  // Ask only the builder host. A paused client still has a reading session.
  const liveCustomer = workspace?.mode === "live" ? customerId : undefined;
  useEffect(() => {
    if (!liveCustomer) return;
    let pending: AbortController | undefined;
    const check = async () => {
      if (pending || !mounted.current) return;
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch("/api/workspace?view=session", {
          cache: "no-store", credentials: "same-origin", redirect: "error",
          headers: { "X-Open-Overskill-Customer": liveCustomer }, signal: controller.signal,
        });
        if (controller.signal.aborted || !mounted.current || customerIdRef.current !== liveCustomer) return;
        if (response.status === 401 || response.status === 409) {
          // Hide the old view immediately. Replace the document too, since the
          // original checkout URL can survive a React remount in Next's page data.
          mounted.current = false;
          const destination = afterIdentityChange();
          setRetiringTo(destination);
          window.location.replace(destination);
        }
      } catch {
        // A network interruption does not establish revocation. Keep any unsent
        // text and retry. The server checks access on each read and write.
      } finally {
        clearTimeout(timeout);
        pending = undefined;
      }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    const interval = setInterval(check, 15_000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", check);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", check);
      pending?.abort();
    };
  }, [liveCustomer]);
  const deadline = workspace?.credential?.deadline;
  useEffect(() => {
    if (deadline === undefined || workspace?.administratorOnly) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const remaining = deadline - performance.now();
      if (remaining <= 0) { expireView(); return; }
      // A 30-day term exceeds the browser's maximum single timeout.
      timer = setTimeout(check, Math.min(Math.ceil(remaining), 2_147_483_647));
    };
    check();
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [deadline, expireView, workspace?.administratorOnly]);
  const purchaseWriting = action.startsWith("purchase:");

  const refreshCredits = useCallback(async () => {
    // A balance requested before a payment or reversal can arrive last.
    const revision = ++creditRequestRef.current;
    const customer = customerIdRef.current;
    const current = () => mounted.current && revision === creditRequestRef.current && customer === customerIdRef.current;
    setCreditLoading(true); setCreditError("");
    try {
      const snapshot = await request<CreditAccountSnapshot>("/api/workspace/credits", undefined, undefined, customer);
      if (current()) setAccount(snapshot);
    } catch (error) {
      if (current()) { setAccount(null); setCreditError(problem(error)); }
    } finally { if (current()) setCreditLoading(false); }
  }, []);

  const refreshPacks = useCallback(async () => {
    const revision = ++packsRequestRef.current;
    const customer = customerIdRef.current;
    const current = () => mounted.current && revision === packsRequestRef.current && customer === customerIdRef.current;
    setPacksError("");
    try {
      const next = await request<Packs>("/api/workspace/packs", undefined, undefined, customer);
      if (!current()) return;
      setPacks(next);
      holdBuilder(next.builderAccess);
    }
    catch (error) { if (current()) { setPacks(null); setPacksError(problem(error)); } }
  }, [holdBuilder]);

  const acceptPurchase = useCallback((next: Purchase | null) => {
    // The server independently selects the latest purchase for this creator.
    // Compare only after an authenticated read. Never look up an ID from a URL.
    if (returnReceiptRef.current !== null) {
      if (returnReceiptRef.current && next?.receiptId === returnReceiptRef.current) {
        // The workspace can know which order returned even when its latest
        // status is unavailable. Retire the old link immediately, including
        // in the original tab. Only a fresh read can clear the return hint.
        if (pendingPurchase(next)) {
          rememberOrderReturn(next.id);
        }
        const channel = checkoutChannel(next.id);
        channel?.postMessage("returned");
        channel?.close();
        if (next.readAvailable) {
          const url = new URL(window.location.href);
          url.searchParams.delete("purchase_id");
          // Replace the route as well as the address so a prior query is not
          // left in the router's saved page state after checkout.
          if (window.history.state?.[returnedOrderKey] === next.id) {
            window.history.replaceState(window.history.state, "", url);
          } else {
            router.replace(url.pathname + url.search + url.hash, { scroll: false });
          }
          returnReceiptRef.current = null;
          try { sessionStorage.removeItem(paymentTab); } catch { /* optional sign-in reminder */ }
          setReturnHint(undefined);
        }
      } else {
        // A later poll cannot silently release a mismatched checkout.
        returnReceiptRef.current = "";
        setReturnHint("");
      }
    }
    if (next && returnedToOrder(next.id)) {
      // A reload resets the view. Keep the receipt visible when delayed
      // settlement makes the first positive balance available.
      setView(current => current === "initial" ? "credits" : current);
      if (pendingPurchase(next)) setReturnedOrder(next.id);
      else if (next.readAvailable && next.checkoutState === "resolved") {
        try { sessionStorage.removeItem(returnedOrderKey); } catch { /* Optional reminder only. */ }
        setReturnedOrder(undefined);
      }
    }
    holdBuilder(next?.builderAccess);
    setPurchase(next); setPurchaseLoaded(true); setPurchaseUncertain(false); setPurchaseError("");
    if (pendingPurchase(next)) {
      if (!purchaseDeadlineRef.current) purchaseDeadlineRef.current = Date.now() + 120_000;
    } else { purchaseDeadlineRef.current = 0; setPurchasePollPaused(false); }
    // Separate partial reversals share the same receipt status. Read the
    // workspace balance after each settlement check instead of inferring it.
    if (next?.readAvailable && next.checkoutState === "resolved") void refreshCredits();
  }, [refreshCredits, holdBuilder, router]);

  const refreshPurchase = useCallback(async (signal?: AbortSignal) => {
    const revision = ++purchaseRequestRef.current;
    const customer = customerIdRef.current;
    setPurchaseLoading(true);
    try {
      const result = await request<{ purchase: Purchase | null; supervised?: WorkspaceLimits["supervised"] }>("/api/workspace/purchases", undefined, signal, customer);
      if (!mounted.current || signal?.aborted || revision !== purchaseRequestRef.current || customer !== customerIdRef.current) return undefined;
      acceptPurchase(result.purchase);
      const latest = result.supervised;
      if (latest) setWorkspace(previous => {
        if (!previous?.limits.supervised || previous.user.id !== customer) return previous;
        const before = previous.limits.supervised;
        return { ...previous, limits: { ...previous.limits, supervised: {
          ...(latest.restored || before.restored ? {restored:true as const} : {}),
          ...(latest.buildDeclined || before.buildDeclined ? {buildDeclined:true as const} : {}),
          checkout: before.checkout === "used" ? "used" : latest.checkout,
          build: before.build === "used" ? "used" : latest.build,
          continuation: latest.continuation?.stage === before.continuation?.stage &&
            before.continuation?.state === "used" ? before.continuation : latest.continuation,
        } } };
      });
      return result.purchase;
    } catch (error) {
      if (mounted.current && !signal?.aborted && revision === purchaseRequestRef.current) setPurchaseError(problem(error));
      return undefined;
    } finally { if (mounted.current && revision === purchaseRequestRef.current) setPurchaseLoading(false); }
  }, [acceptPurchase]);

  const load = useCallback(async (scope?: "apps") => {
    ++limitsRequestRef.current;
    setTemplateCheck("idle");
    setLimitsLoading(false);
    if (scope === "apps") setAction("checkingApps");
    else { setLoading(true); setAppCheck(undefined); }
    setError("");
    try {
      const nextIdentity = await request<Identity>("/api/customer/me");
      if (!mounted.current) return;
      if (customerIdRef.current && nextIdentity.user?.id !== customerIdRef.current) {
        window.location.replace(afterIdentityChange());
        return;
      }
      setIdentity(nextIdentity);
      const params = new URLSearchParams(window.location.search);
      const issue = params.get("access");
      if (issue && Object.hasOwn(signInIssues, issue)) {
        if (nextIdentity.authenticated) setError("Check the current account before continuing. " + signInIssues[issue as SignInIssue][1]);
        else {
          setSignInIssue(issue as SignInIssue);
          setAdminRetry(params.get("return") === "admin");
        }
        window.history.replaceState(window.history.state, "", returnReceiptRef.current !== null ? "/workspace?purchase_id=" : "/workspace");
      }
      if (nextIdentity.authenticated) {
        const data = await readWorkspace(nextIdentity.user?.id);
        if (!mounted.current) return;
        if (scope === "apps") {
          if (data.user.id !== customerIdRef.current) {
            window.location.replace(afterIdentityChange());
            return;
          }
          if (data.provisioned && !data.credential?.expired && !data.administratorOnly) {
            const result = await checkSavedApps(data, checkOrder.current);
            if (!mounted.current || customerIdRef.current !== data.user.id) return;
            data.apps = result.apps;
            checkOrder.current = result.order;
            setAppCheck(result);
            if (!data.apps.some(app => app.deployState === "queued" && !app.deployIssue)) {
              setReceiptMessage(message => message === publicationAccepted ? "" : message);
            }
          }
        }
        customerIdRef.current = data.user.id;
        setWorkspace(data);
        setLimitsError(false);
        setMissingBuild(current => current || savedReference(data.user.id));
        if (data.credential?.expired && new URLSearchParams(window.location.search).get("renewal")==="verify") {
          setError("We could not verify a fresh sign-in. Use the original account and try again. For help, contact support.");
          const url = new URL(window.location.href);
          url.searchParams.delete("renewal");
          window.history.replaceState(window.history.state,"",url);
        }
        if (data.provisioned && !data.credential?.expired) await Promise.all([refreshCredits(), refreshPacks(), refreshPurchase()]);
        if (data.credential?.expired) { setAccount(null); setPacks(null); setPurchase(null); }
        return data.setupStatus;
      } else { customerIdRef.current = undefined; setWorkspace(null); setAccount(null); setPacks(null); setPurchase(null); setPurchaseLoaded(false); }
    } catch (error) { if (mounted.current) setError(problem(error)); }
    finally {
      if (mounted.current) {
        if (scope === "apps") setAction("");
        else setLoading(false);
      }
    }
  }, [refreshCredits, refreshPacks, refreshPurchase]);

  // Daily requests and saved apps are local agency controls. Neither is
  // derived from a credit balance, a payment or a successful model run.
  const refreshLimits = useCallback(async (scope?: "templates") => {
    const customer = customerIdRef.current;
    if (!customer || !mounted.current) return;
    const revision = ++limitsRequestRef.current;
    const current = () => mounted.current && revision === limitsRequestRef.current && customerIdRef.current === customer;
    const library = scope === "templates";
    setTemplateCheck(old => library ? "checking" : old === "checking" ? "idle" : old);
    setLimitsLoading(true);
    try {
      // Refresh access without replacing an open editor or its unsent draft.
      // The demo keeps its local-only counters and never calls the provider.
      const live = workspace?.mode === "live";
      const restoring = paused || builderHeld || limitsError;
      const data: Partial<WorkspaceData> & { limits: WorkspaceLimits; builderAccess: BuilderAccess; credentialExpired?: boolean } =
        library ? await request("/api/workspace?view=templates", undefined, AbortSignal.timeout(15000), customer) :
        restoring ? await readWorkspace(customer) :
          await request(live ? "/api/workspace?view=access" : "/api/workspace?view=limits", undefined, undefined, customer);
      if (!current()) return;
      if (live && !workspace?.credential?.expired && (data.credentialExpired || data.credential?.expired)) {
        expireView();
        return;
      }
      if (!data.limits) throw new Error("Missing workspace limits");
      if (library && !Array.isArray(data.templates)) throw new Error("Missing templates");
      const checkCredential = restoring && live && workspace?.provisioned;
      if (checkCredential && (data.user?.id !== customer || !data.provisioned || typeof data.credential?.expired !== "boolean")) {
        throw new Error("Cannot confirm workspace access");
      }
      const held = data.limits.paused || (live && data.builderAccess !== "active");
      setWorkspace(previous => previous?.user.id === customer ? {
        ...previous, limits: data.limits, builderAccess: live ? data.builderAccess : "active",
        ...(checkCredential ? { credential: data.credential } : {}),
        templates: held ? [] : data.templates ?? previous.templates,
        trackers: held ? [] : library || restoring ? data.trackers ?? [] : previous.trackers,
        quizDraft: held ? undefined : restoring || library ? data.quizDraft : previous.quizDraft,
      } : previous);
      if (library || held || restoring) setTemplateCheck(library && !held ? "done" : "idle");
      // The agency may have saved a new brand with the quiz. Refresh the
      // public page props and tab title while keeping the client editor mounted.
      if (library && !held) router.refresh();
      setLimitsError(false);
      if (checkCredential && data.credential?.expired) {
        // The agency and the creator can expire independently. Discard reads
        // in flight and require fresh verification before showing account data.
        ++creditRequestRef.current;
        ++purchaseRequestRef.current;
        setAccount(null); setCreditLoading(false); setPacks(null);
        setPurchase(null); setPurchaseLoaded(false); setPurchaseLoading(false);
      } else if (held) {
        setPurchase(previous => previous?.checkoutState === "open" ? { ...previous, checkoutUrl: null, checkoutPaused: true } : previous);
      } else if (checkCredential) {
        // Holds, refunds and pack prices may have changed during the pause.
        // Refresh even a settled receipt and never repeat a checkout.
        setPacks(null);
        void refreshCredits();
        void refreshPacks();
        if (!purchaseWriting && !unverifiedReturn) void refreshPurchase();
      } else if (!library && data.limits.supervised && workspace?.provisioned && !workspace.credential?.expired && !unverifiedReturn) {
        // A quote can change while checkout stays "one". A pending link can
        // be revoked while it stays "used". Recheck the relevant read only.
        if (data.limits.supervised.checkout === "used") {
          if (!purchaseWriting) void refreshPurchase();
        } else {
          setPacks(null);
          void refreshPacks();
        }
      }
      if (library && !held) return data.quizDraft;
    } catch {
      if (current()) {
        if (library) setTemplateCheck("failed");
        else setLimitsError(true);
      }
    } finally {
      if (current()) setLimitsLoading(false);
    }
  }, [router, expireView, paused, builderHeld, limitsError, workspace?.mode, workspace?.provisioned, workspace?.credential?.expired,
    purchaseWriting, unverifiedReturn, refreshCredits, refreshPacks, refreshPurchase]);

  useEffect(() => {
    if (!limits || loading || workspace?.administratorOnly) return;
    const foreground = () => {
      if (document.visibilityState === "visible" && !writePending.current) void refreshLimits();
    };
    // A suspended background tab checks the server again when it returns.
    const delay = Date.parse(limits.resetsAt) - Date.now();
    const timer = delay > 0 ? setTimeout(foreground, delay + 500) : undefined;
    document.addEventListener("visibilitychange", foreground);
    window.addEventListener("focus", foreground);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", foreground);
      window.removeEventListener("focus", foreground);
    };
  }, [limits, loading, workspace?.administratorOnly, refreshLimits]);

  useEffect(() => {
    mounted.current = true;
    const params = new URLSearchParams(window.location.search);
    const hint = signInReturn(params);
    const link = initialQuizLink();
    setQuizLink(hint === undefined ? link : "");
    if (link && hint === undefined) router.replace("/workspace" + link, { scroll: false });
    if (hint !== undefined) {
      returnReceiptRef.current = params.has("access") ? "" : hint;
      setView("credits");
      setReturnHint(returnReceiptRef.current);
    }
    void load();
    return () => { mounted.current = false; selectionRef.current += 1; creditRequestRef.current += 1; };
  }, [load, router]);

  // Pasting a second fragment in this tab does not reload the workspace.
  // Recheck sharing without replacing a prompt, saved quiz or open editor.
  useEffect(() => {
    function followQuiz() {
      const link = window.location.search || unverifiedReturn ? "" : quizHint(window.location.hash);
      setQuizLink(link);
      if (!link) return;
      // Keep Next’s saved URL in sync before a library refresh updates the brand.
      router.replace("/workspace" + link, { scroll: false });
      if (workspace?.provisioned && !workspace.credential?.expired) {
        if (!purchase && !purchaseUncertain && !purchaseWriting && !purchaseError && !purchaseLoading) setView("initial");
        void refreshLimits("templates");
      }
    }
    window.addEventListener("hashchange", followQuiz);
    return () => window.removeEventListener("hashchange", followQuiz);
  }, [router, workspace?.provisioned, workspace?.credential?.expired, unverifiedReturn, refreshLimits,
    purchase, purchaseUncertain, purchaseWriting, purchaseError, purchaseLoading]);

  const purchasePending = pendingPurchase(purchase) || purchaseUncertain;
  const checkingReturnedOrder = Boolean(purchase && returnedOrder === purchase.id && purchasePending);
  const waitingForPayment = checkingReturnedOrder && purchase?.checkoutState === "open" && purchase.purchaseStatus === "pending";
  const openOrderId = purchase?.checkoutState === "open" ? purchase.id : null;
  useEffect(() => {
    if (!openOrderId || checkingReturnedOrder) return;
    const channel = checkoutChannel(openOrderId);
    if (!channel) return;
    channel.onmessage = event => {
      if (event.data !== "returned") return;
      setView(current => current === "initial" ? "credits" : current);
      rememberOrderReturn(openOrderId);
      setReturnedOrder(openOrderId);
    };
    return () => channel.close();
  }, [openOrderId, checkingReturnedOrder]);
  useEffect(() => {
    if (!workspace?.provisioned || workspace.credential?.expired || workspace.mode === "demo" || !purchasePending || purchaseWriting || purchasePollPaused || unverifiedReturn) return;
    const controller = new AbortController();
    const deadline = purchaseDeadlineRef.current || (purchaseDeadlineRef.current = Date.now() + 120_000);
    let timer: ReturnType<typeof setTimeout>;
    const pause = () => { controller.abort(); clearTimeout(timer); setPurchasePollPaused(true); };
    if (Date.now() >= deadline) { setPurchasePollPaused(true); return; }
    const stop = setTimeout(pause, deadline - Date.now());
    const poll = async () => {
      if (Date.now() >= deadline || controller.signal.aborted) return;
      const next = await refreshPurchase(controller.signal);
      if (controller.signal.aborted) return;
      if (next === undefined || next?.readAvailable === false) { clearTimeout(stop); setPurchasePollPaused(true); return; }
      if (pendingPurchase(next)) timer = setTimeout(poll, Math.min(5000, Math.max(0, deadline - Date.now())));
      else clearTimeout(stop);
    };
    timer = setTimeout(poll, Math.min(5000, deadline - Date.now()));
    return () => { controller.abort(); clearTimeout(timer); clearTimeout(stop); };
  }, [workspace?.provisioned, workspace?.credential?.expired, workspace?.mode, purchasePending, purchase?.id, purchaseWriting, purchasePollPaused, refreshPurchase, unverifiedReturn]);

  const updateApp = useCallback((app: WorkspaceApp) => {
    setAppCheck(undefined);
    setActiveApp(current => current?.id === app.id ? app : current);
    setWorkspace(current => current ? { ...current, apps: [app, ...current.apps.filter(item => item.id !== app.id)] } : current);
  }, []);

  const activeId = activeApp?.id;
  const quizJob = activeApp?.campaign ? activeApp.jobId : undefined;
  const creator = workspace?.user.id;
  useEffect(() => {
    if (!creator || !activeId || !quizJob) return;
    // A second tab can publish a new copy at the same address. This hint
    // only retires local checks. Never transmit links, answers or outcomes.
    let channel: BroadcastChannel;
    try { channel = new BroadcastChannel("quiz-check:" + JSON.stringify([creator, activeId, quizJob])); }
    catch { return; } // Other browsers and devices still need an explicit refresh.
    linkChange.current = channel;
    channel.onmessage = event => {
      if (event.data === "changed" && linkChange.current === channel) {
        ++linkRevision.current;
        setStaleLinkJob(quizJob);
      }
    };
    return () => { linkChange.current = null; channel.close(); };
  }, [creator, activeId, quizJob]);
  function retireOtherChecks(id: string) {
    if (id !== activeId) return;
    try { linkChange.current?.postMessage("changed"); }
    catch { /* An unavailable reminder does not change a completed operation. */ }
  }
  const hidePublicLink = useCallback((copy: boolean) => {
    if (!activeApp) return;
    if (copy) focusLinkFor.current = activeApp.id;
    // Retire the cached URL in the list too. Reopening this app still needs
    // a new read, even when a different tab last changed the publication.
    updateApp({ ...activeApp, publishedUrl: null, publicationFailed: undefined, deployIssue: copy
      ? "We couldn’t confirm this public link. Nothing was copied. Wait before sharing it."
      : "We couldn’t confirm this public link. Check it again before sharing." });
    setReceiptMessage("");
  }, [activeApp, updateApp]);
  useEffect(() => {
    if (!focusLinkFor.current || appLoading) return;
    if (focusLinkFor.current === activeId && document.activeElement === document.body) linkAction.current?.focus();
    focusLinkFor.current = null;
  }, [activeId, activeApp?.deployIssue, appLoading]);
  const isBuilding = working(activeApp) && !Boolean(activeApp && needsAttention(activeApp));
  const activeAttention = Boolean(activeApp && needsAttention(activeApp));
  const trackedPublication = activeApp?.deployState === "queued" && !activeAttention;
  const awaitingPublish = trackedPublication && !activeApp.deployIssue;
  const reviewRequired = activeApp && activeAttention ? activeApp : workspace?.apps.find(needsAttention);
  useEffect(() => {
    // The lookup button disappears once the hold is resolved.
    if (receiptMessage && !reviewRequired) receiptStatus.current?.focus();
  }, [receiptMessage, reviewRequired]);
  useEffect(() => {
    if (!activeId || activeAttention || (!isBuilding && !awaitingPublish)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let polls = 0;
    setPollError("");
    const poll = async () => {
      try {
        const result = await request<{ app: WorkspaceApp }>(`/api/workspace/apps/${encodeURIComponent(activeId)}`, undefined, controller.signal, customerIdRef.current);
        if (controller.signal.aborted || result.app.id !== activeId) return;
        updateApp(result.app);
        if (needsAttention(result.app)) return;
        if (awaitingPublish && (result.app.deployState !== "queued" || result.app.deployIssue)) {
          setReceiptMessage(message => message === publicationAccepted ? "" : message);
        }
        polls += 1;
        if (working(result.app) || (result.app.deployState === "queued" && !result.app.deployIssue)) {
          if (polls < 100) timer = setTimeout(poll, 3000);
          else setPollError("This is taking longer than expected. Refresh the app to check the latest progress.");
        } else void refreshCredits();
      } catch (error) { if (!controller.signal.aborted) setPollError(problem(error)); }
    };
    timer = setTimeout(poll, 1800);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [activeId, isBuilding, awaitingPublish, activeAttention, pollRevision, refreshCredits, updateApp]);

  async function sessionAction(kind: "alice" | "bob" | "cara" | "logout") {
    if (writePending.current) return;
    writePending.current = true; setAction(kind); setError("");
    try {
      await request(kind === "logout" ? "/api/customer/logout" : "/api/customer/demo", kind === "logout" ? {} : { persona: kind });
      // A full navigation clears all in-memory app and credit state between customers.
      const destination = afterIdentityChange();
      // Replacing the same fragment can leave the old sign-in screen mounted.
      if (kind !== "logout" && quizLink && destination === "/workspace") window.location.reload();
      else window.location.replace(destination);
    } catch (error) { setError(problem(error)); setAction(""); writePending.current = false; }
  }

  async function renew() {
    if (writePending.current || actionsOnHold || !workspace?.credential?.verifiedForRenewal) return;
    writePending.current = true; setAction("renew"); setError("");
    try { await request("/api/workspace/renew", {confirm:true}, undefined, workspace.user.id); await load(); }
    catch (error) {
      if (accessRefusal(error)) void refreshLimits();
      else setError(problem(error));
      setWorkspace(current=>current?.credential ? {...current,credential:{...current.credential,verifiedForRenewal:false}} : current);
    }
    finally { setAction(""); writePending.current = false; }
  }

  async function provision() {
    if (writePending.current || actionsOnHold || restoredPilot || workspace?.setupStatus !== "new") return;
    writePending.current = true; setAction("provision"); setError("");
    try { await request("/api/workspace/provision", {}, undefined, workspace?.user.id); await load(); }
    catch (error) {
      // A dropped reply can mean success. Keep creation unavailable until we
      // know this account's state. The status request never creates a team.
      setWorkspace(old => old?.user.id === workspace.user.id ? {...old,setupStatus:"pending"} : old);
      if (await load() === "new" && !accessRefusal(error)) setError(problem(error));
    }
    finally { setAction(""); writePending.current = false; }
  }

  async function openApp(app: WorkspaceApp) {
    const revision = linkRevision.current;
    const selection = ++selectionRef.current;
    setActiveApp(app); setView("apps"); setPollError(""); setError(""); setReceiptMessage(""); setAppLoading(true);
    try {
      const result = await request<{ app: WorkspaceApp }>(`/api/workspace/apps/${encodeURIComponent(app.id)}`, undefined, undefined, workspace?.user.id);
      if (mounted.current && selectionRef.current === selection && workspace?.user.id === customerIdRef.current) {
        if (result.app.id !== app.id) throw new Error("We couldn’t confirm the selected app. Check again before sharing.");
        if (needsAttention(app) && !needsAttention(result.app) && !confirmed(result.app, app.id)) {
          throw new Error("We couldn’t verify the saved request. Contact support before trying again.");
        }
        if (revision === linkRevision.current && confirmed(result.app, app.id)) setStaleLinkJob(undefined);
        updateApp(result.app);
        // The job may have finished after polling stopped or while a different
        // screen was open. Re-read the ledger instead of estimating its cost.
        if ((working(app) || result.app.jobId !== app.jobId) && confirmed(result.app, app.id) && !working(result.app)) {
          void refreshCredits();
        }
        if (uncertainPublication === app.id && confirmed(result.app, app.id) && result.app.jobId === app.jobId &&
          ["queued", "published", "demo"].includes(result.app.deployState)) setUncertainPublication(undefined);
        return result.app;
      }
    } catch (error) { if (selectionRef.current === selection) setPollError(problem(error)); }
    finally { if (selectionRef.current === selection) setAppLoading(false); }
  }

  function personalize(template: CampaignTemplate, adopting?: true) {
    setError(""); setCampaignStale(false);
    setCampaign({ ...template, appId: activeApp?.id, expectedJobId: activeApp?.jobId, adopting });
  }

  // Only a definite version refusal can carry edits into a comparison. A lost
  // response still follows receipt recovery and never creates a second write.
  function rememberQuizConflict(error: RequestError, attempted: CampaignInput) {
    const original = activeApp?.campaign ?? campaign?.saved?.campaign ?? (!activeApp && campaign ? {
      id:campaign.id, version:campaign.version, business:"", color:brand.color, destination:"", question:campaign.question,
    } : undefined);
    const changed = activeApp ? "stale_campaign" : "draft_changed";
    if (!campaign?.adopting && original && error.status === 409 && error.code === changed) {
      if (activeApp?.jobId) setStaleLinkJob(activeApp.jobId);
      setCampaignStale({ original, attempted });
      setError("A newer version was saved. Refresh to compare your edits. Nothing was submitted.");
    } else {
      setCampaignStale(true);
      setError(problem(error));
    }
  }

  async function refreshQuiz() {
    if (!customerId || busy || writePending.current) return;
    if (typeof campaignStale !== "object" || uncertainWrite) {
      setCampaign(null);
      if (activeApp) {
        await openApp(activeApp);
        if (campaign?.adopting) await refreshLimits("templates");
      } else await load();
      return;
    }
    if (!activeApp) {
      await quizAction("resume", undefined, campaignStale);
      return;
    }
    setAction("compare");
    try {
      const latest = await openApp(activeApp);
      if (!mounted.current || customerIdRef.current !== customerId) return;
      const copy = latest?.campaign;
      // A different version may have reordered or replaced the answers.
      // Keep the old form readable, but never combine links by array index.
      if (copy && campaign && copy.id === campaign.id && copy.version !== campaign.version) {
        setCampaignStale(true);
        setError("Another tab changed the template version. These answers can’t be combined automatically.");
        return;
      }
      if (!confirmed(latest, activeApp.id) || !copy || copy.id !== campaign?.id || copy.version !== campaign.version ||
          latest.jobId === campaign.expectedJobId || latest.status?.status !== "completed") {
        setError("Couldn’t confirm a newer finished quiz. Your edits are still here. Check the build and refresh again.");
        return;
      }
      setCampaign({ ...copy, appId:latest.id, expectedJobId:latest.jobId, comparison:campaignStale });
      setCampaignStale(false);
    } finally { setAction(""); }
  }

  async function quizAction(kind: "save" | "resume" | "discard" | "review_update", details?: CampaignInput, comparison?: QuizComparison) {
    if (!customerId || writePending.current || busy || !canManageQuiz) return;
    const update = kind === "review_update" ? workspace?.quizDraft?.update : undefined;
    if (kind === "review_update" && (!update || restoredPilot)) return;
    const replace = kind === "save" && campaign?.saved?.update;
    let revision = kind === "save" ? campaign?.saved?.revision ?? null : workspace?.quizDraft?.revision;
    if ((!comparison && revision === undefined) || (kind === "save" && (!canSaveQuiz || !details || !campaign || campaignStale))) return;
    if (kind === "discard" && !window.confirm("Discard this saved quiz and its links? This won’t change any apps or credits.")) return;
    writePending.current = true;
    setAction(kind); setError("");
    try {
      if (comparison) {
        const latest = await refreshLimits("templates");
        if (!mounted.current || customerIdRef.current !== customerId) return;
        if (!latest?.title || latest.revision === campaign?.saved?.revision) {
          setError("Couldn’t find a newer copy of this quiz. Your edits are still here. Check the saved quiz before continuing.");
          return;
        }
        revision = latest.revision;
      }
      const { draft } = await request<{ draft: QuizDraft | null }>("/api/workspace/quiz-draft",
        { action: replace ? "replace" : kind, revision, campaign: details, version: update?.version }, AbortSignal.timeout(15000), customerId);
      if (!mounted.current || customerIdRef.current !== customerId) return;
      if (kind === "discard" ? draft !== null : !draft || !uuid.test(draft.revision) ||
          !draft.template?.title || draft.template.id !== draft.campaign?.id || draft.template.version !== draft.campaign.version ||
          (!!draft.update !== !!update) || ((update || kind === "resume") && draft.revision !== revision) ||
          (update && (draft.template.version !== update.version || draft.template.title !== update.title || draft.campaign.routes)) ||
          (replace && (draft.revision === revision || draft.template.id !== details?.id || draft.template.version !== details?.version))) throw new Error();
      if ((kind === "resume" || update) && draft) {
        if (comparison && (draft.template.id !== campaign?.id || draft.template.version !== campaign.version)) {
          setError("You saved a different quiz. Your edits are still here. Cancel to return to the saved quiz.");
          return;
        }
        setCampaignStale(false);
        setCampaign({ ...draft.template, saved: draft, comparison });
        return;
      }
      setWorkspace(current => current?.user.id === customerId ? { ...current,
        quizDraft: draft ? { revision: draft.revision, templateId: draft.template.id, title: draft.template.title,
          needsDestination: draft.campaign.destination === "" ? true : undefined } : undefined } : current);
      if (kind === "save") {
        setCampaign(null);
        if (!quizOnly && funding !== "ready") showAccount();
        else dashboard();
        requestAnimationFrame(() => draftPanel.current?.focus());
      }
    } catch (error) {
      if (!mounted.current || customerIdRef.current !== customerId) return;
      if (accessRefusal(error)) void refreshLimits();
      if (comparison) {
        setError("Couldn’t open the latest quiz. Your edits are still here. Refresh again to check.");
        return;
      }
      if (details && error instanceof RequestError && ["draft_changed","stale_template"].includes(error.code || "")) {
        return rememberQuizConflict(error, details);
      }
      setError(error instanceof RequestError ? problem(error) : "Couldn’t confirm your saved quiz. Reload the workspace to check the last save. Unsaved changes will be lost.");
    } finally {
      writePending.current = false;
      if (mounted.current) setAction("");
    }
  }

  function acceptBuild(customer: string, ref: BuildReference, receipt: BuildReceipt) {
    const app = receipt?.app;
    if (!mounted.current || customer !== customerIdRef.current || receipt?.requestId !== ref.requestId ||
      !app || typeof app.id !== "string" || !uuid.test(app.id) || (ref.appId && app.id !== ref.appId) ||
      !confirmed(app, app.id) || !receipt.limits) return false;
    // Ignore reads that predate this exact receipt, including limits and an
    // open-app response from a different selection.
    ++selectionRef.current;
    ++limitsRequestRef.current;
    setAppLoading(false); setLimitsLoading(false); setLimitsError(false);
    setWorkspace(previous => previous ? { ...previous, limits: receipt.limits,
      quizDraft: campaign?.saved && previous.quizDraft?.revision === campaign.saved.revision ? undefined : previous.quizDraft } : previous);
    if (ref.appId) retireOtherChecks(ref.appId);
    updateApp(app); setActiveApp(app); setView("apps"); setCampaign(null);
    clearSubmittedText(ref.requestId); setError(""); setPollError("");
    rememberBuild(customer, null); setMissingBuild(null);
    void refreshCredits();
    return true;
  }

  async function recoverBuild(customer: string, ref: BuildReference) {
    setAction("receipt");
    try {
      const receipt = await request<BuildReceipt | {state:"rejected";requestId:string;appId:string|null}>(
        "/api/workspace/build-receipt?requestId=" + encodeURIComponent(ref.requestId),
        undefined, AbortSignal.timeout(15000), customer);
      if (receipt && "state" in receipt) {
        if (receipt.state !== "rejected" || receipt.requestId !== ref.requestId ||
            receipt.appId !== (ref.appId ?? null) || !mounted.current || customerIdRef.current !== customer) {
          throw new Error("Receipt did not match this request.");
        }
        // A browser may miss the reconciliation result. Only the exact
        // recorded refusal can dismiss that tab's unresolved reference.
        rememberBuild(customer,null); setMissingBuild(null);
        setReceiptMessage(ref.appId ? "Edit declined. Your saved version is unchanged." : "Build declined. No new app was created.");
        setError(""); setCampaign(null);
        void refreshLimits();
        return;
      }
      if (acceptBuild(customer, ref, receipt)) {
        // After a reload we only know the request ID. A concurrent tab may
        // have saved a newer quiz while the original receipt was outstanding.
        if (!campaign && workspace?.quizDraft) await load();
        return;
      }
      const app = receipt?.app;
      // A saved placeholder proves only the local reservation. Keep this tab's
      // reference until the matching upstream outcome is known.
      if (mounted.current && customer === customerIdRef.current && receipt?.requestId === ref.requestId &&
          app && uuid.test(app.id) && (!ref.appId || ref.appId === app.id) &&
          ["pending", "unknown"].includes(app.submissionState || "") && typeof app.name === "string" &&
          typeof app.prompt === "string" && Array.isArray(app.messages)) {
        updateApp(app);
        setActiveApp(app);
        setView("apps");
      }
    } catch { /* Unknown, offline or not saved yet. This is never permission to repeat a write. */ }
    if (!mounted.current || customerIdRef.current !== customer) return;
    setMissingBuild(ref); setCampaign(null); setError("");
    void refreshLimits();
  }

  async function checkBuildReceipt() {
    if (!missingBuild || !customerId || writePending.current || appLoading) return;
    writePending.current = true;
    try { await recoverBuild(customerId, missingBuild); }
    finally { setAction(""); writePending.current = false; }
  }

  async function reconcile(held: WorkspaceApp) {
    const kind = held.receiptCheck;
    if (!customerId || customerId !== customerIdRef.current || workspace?.credential?.expired ||
        !kind || !Object.hasOwn(receiptLabel, kind) || !uuid.test(held.id) || writePending.current || appLoading) return;
    writePending.current = true;
    const selection = ++selectionRef.current;
    const current = () => mounted.current && customerIdRef.current === customerId && selection === selectionRef.current;
    setAction("reconcile"); setReceiptMessage(""); setError(""); setPollError("");
    try {
      // This endpoint looks up the server's original operation. Never send a
      // prompt, a deployment target, or a caller-selected reference.
      const result = await request<ReceiptResult>(
        `/api/workspace/apps/${encodeURIComponent(held.id)}/reconcile`, {}, AbortSignal.timeout(20000), customerId);
      if (!current()) return;
      if (result?.state === "held") {
        setReceiptMessage("Still waiting for confirmation. Check again later or contact support. No new request was sent.");
        return;
      }
      const rejected = result?.state === "rejected";
      const removed = rejected && kind === "build";
      if ((!rejected && result?.state !== "accepted") ||
          (result.requestId !== undefined && (typeof result.requestId !== "string" || !uuid.test(result.requestId))) ||
          (removed ? result.app !== null : !confirmed(result.app, held.id))) {
        throw new Error("Unexpected receipt.");
      }
      if (kind === "deploy") {
        const allowed = rejected ? ["idle"] : ["queued", "published"];
        if (result.app?.jobId !== held.jobId || !allowed.includes(result.app.deployState)) throw new Error("Unexpected publication.");
      }
      // Home is authoritative for identity, app membership and released limits.
      // A missing app alone is never evidence of a rejected submission.
      const home = await readWorkspace(customerId, AbortSignal.timeout(15000));
      if (!current()) return;
      if (home?.user?.id !== customerId || home.provisioned !== true || home.administratorOnly ||
          home.mode !== workspace?.mode || !Array.isArray(home.apps) || typeof home.limits?.paused !== "boolean" ||
          home.limits.apps !== home.apps.length) throw new Error("Unexpected workspace.");
      const saved = home.apps.find(app => app.id === held.id);
      if (removed ? !!saved : !confirmed(saved, held.id) || saved.jobId !== result.app?.jobId ||
          saved.deployState !== result.app?.deployState || saved.simulated !== held.simulated) {
        throw new Error("Receipt no longer matches this workspace.");
      }
      ++limitsRequestRef.current;
      setLimitsLoading(false); setLimitsError(false); setWorkspace(home);
      if (kind === "deploy") {
        if (uncertainPublication === held.id) setUncertainPublication(undefined);
      } else if (missingBuild && result.requestId === missingBuild.requestId &&
          (kind === "edit" ? missingBuild.appId === held.id : !missingBuild.appId)) {
        rememberBuild(customerId, null);
        setMissingBuild(null);
      }
      if (!activeApp || activeApp.id === held.id) {
        setView("apps"); setActiveApp(saved ?? null);
      }
      if (!rejected && kind !== "deploy") clearSubmittedText(result.requestId);
      const message = rejected
        ? kind === "build" ? "Build declined. The temporary app was removed."
          : kind === "edit" ? "Edit declined. Your last confirmed version was restored."
          : "Publication declined. Your saved app is unchanged."
        : kind === "deploy" ? publicationAccepted
          : kind === "edit" ? "Edit accepted. Check the app for progress." : "Build accepted. Check the app for progress.";
      setReceiptMessage(message);
      if (!home.credential?.expired) void refreshCredits();
    } catch {
      if (current()) setReceiptMessage("We couldn’t verify the receipt. Reload the workspace to check the saved result. If the request is still on hold, check again or contact support.");
    } finally {
      writePending.current = false;
      if (mounted.current) setAction("");
    }
  }

  async function generate(event: FormEvent, details?: CampaignInput) {
    event.preventDefault();
    const text = (activeApp ? editPrompt : prompt).trim();
    if (action === "checkingApps" || !customerId || (!details && !text) || writePending.current || activeApp?.deployState === "queued" || isBuilding || appLoading || !canGenerate) return;
    if (activeApp && !canEdit) return;
    const tracker = !activeApp && !details && demo ? trackerSource : undefined;
    if (tracker && (trackerStale || refreshingTemplates || templateCheck === "failed")) return;
    if (details && (!campaign || campaign.saved?.update || campaignStale || details.id !== campaign.id || details.version !== campaign.version || activeApp?.id !== campaign.appId)) return;
    // Resuming uses the saved answers. A fresh copy of the same template
    // is a different build, even when the two quizzes share a title.
    const separateBuild = supervised && !activeApp && !(details && campaign?.saved);
    const setAsideDraftRevision = separateBuild ? quiz?.revision : undefined;
    if (setAsideDraftRevision && !window.confirm(
      `Use your one approved build for this ${details ? "fresh template" : "new prompt"}? You won’t be able to resume your saved quiz afterward. Choose Cancel to keep both options open.`
    )) return;
    const ref = { requestId: crypto.randomUUID(), appId: activeApp?.id };
    submittedText.current = details ? null : { ...ref, text };
    writePending.current = true; setAction("generate"); setError(""); setPollError(""); setReceiptMessage("");
    rememberBuild(customerId, ref);
    try {
      const body = { ...ref, setAsideDraftRevision, ...(details
        ? { campaign: details, expectedJobId: campaign?.expectedJobId, draftRevision: campaign?.saved?.revision,
            ...(campaign?.adopting && { adoptTemplate: true }) }
        : { prompt: text, expectedJobId: activeApp?.jobId, ...(tracker && { tracker }) }) };
      const result = await request<BuildReceipt>("/api/workspace/generate", body, AbortSignal.timeout(90000), customerId);
      if (!acceptBuild(customerId, ref, result)) await recoverBuild(customerId, ref);
    } catch (error) {
      if (!definiteBuildRefusal(error)) {
        await recoverBuild(customerId, ref);
        return;
      }
      rememberBuild(customerId, null);
      if (!mounted.current || customerIdRef.current !== customerId) return;
      if (tracker && error instanceof RequestError && error.code === "stale_template") {
        await refreshLimits("templates");
        if (mounted.current && customerIdRef.current === customerId) {
          setError("This tracker changed or was withdrawn. No app was built. Review your wording before choosing another version.");
        }
        return;
      }
      if (separateBuild && error instanceof RequestError && error.code === "draft_changed") {
        // Refresh the saved quiz summary without replacing unsent text or
        // treating this separate form as an edit to the other tab's save.
        await refreshLimits("templates");
        if (mounted.current && customerIdRef.current === customerId) {
          setError("Your saved quiz changed. No build started. Review your workspace before choosing what to build.");
        }
        return;
      }
      // A post-dispatch refusal spends the pilot approval, even for a 402.
      // Keep the form locked until the server has checked this attempt.
      if (supervised && !ref.appId && error instanceof RequestError && error.code === "build_rejected") {
        await refreshLimits();
        if (!mounted.current || customerIdRef.current !== customerId) return;
        setCampaign(null);
        requestAnimationFrame(() => document.getElementById("first-build-result")?.focus());
        return;
      }
      void refreshLimits();
      if (accessRefusal(error)) return;
      if (!details && activeApp && error instanceof RequestError && error.status === 409 && error.code === "workspace_changed") {
        setPollError(problem(error));
        return;
      }
      if (fundingRefusal(error)) {
        // A temporary hold is not a changed template. Keep the draft in place
        // and refresh only the balance, without replaying the rejected write.
        void refreshCredits();
        setError("This build didn’t start. Review your workspace credits before submitting again.");
        return;
      }
      if (details && error instanceof RequestError && [403,404,409,410].includes(error.status)) return rememberQuizConflict(error, details);
      setError(problem(error));
    }
    finally { setAction(""); writePending.current = false; }
  }

  async function publish() {
    if (!activeApp?.jobId || appLoading || pollError || actionsOnHold || writePending.current || uncertainWrite || reviewRequired) return;
    if (supervised) {
      if (!pilotPublish || !review || !canSubmit || !window.confirm("Publish this version to a public URL? Anyone with the link can open it. Continue only if you reviewed the private preview and it contains fictional data.")) return;
      // A native confirmation can keep the deadline timer from firing.
      if (remainingReviewTime(review)<=0) {
        setClosedReview(review.reference);
        return;
      }
    }
    writePending.current = true; setAction("publish"); setError(""); setReceiptMessage("");
    try {
      const { app } = await request<{ app: WorkspaceApp }>(`/api/workspace/apps/${encodeURIComponent(activeApp.id)}/deploy`,
        { expectedJobId: activeApp.jobId, ...(supervised && {reviewRef}) }, AbortSignal.timeout(90000), workspace?.user.id);
      if (!mounted.current || customerIdRef.current !== customerId) return;
      if (app?.id !== activeApp.id || app.jobId !== activeApp.jobId || !["queued", "published", "demo"].includes(app.deployState)) {
        throw new Error("Could not confirm this publication.");
      }
      retireOtherChecks(app.id);
      updateApp(app);
    } catch (error) {
      if (accessRefusal(error)) { void refreshLimits(); return; }
      if (!mounted.current || customerIdRef.current !== customerId) return;
      if (error instanceof RequestError && error.status === 409 &&
          (error.code === "stale_publication" || error.code === "workspace_changed")) {
        setPollError(problem(error));
        return;
      }
      const uncertain = !(error instanceof RequestError) || !error.code || error.status < 400 ||
        (error.status >= 500 && !["publication_unavailable","model_unverified","draft_verification_failed"].includes(error.code));
      if (uncertain) {
        setUncertainPublication(activeApp.id);
        // Read the local app once to surface any durable publication hold.
        // Only a deliberate receipt check can reconcile an ambiguous hold.
        try {
          const { app } = await request<{ app: WorkspaceApp }>(
            `/api/workspace/apps/${encodeURIComponent(activeApp.id)}`, undefined, AbortSignal.timeout(15000), customerId);
          if (mounted.current && customerIdRef.current === customerId && app.id === activeApp.id && app.jobId === activeApp.jobId &&
              app.deployState === "queued" && needsAttention(app)) updateApp(app);
        } catch { /* Keep the original hold until the user checks it. */ }
      } else setError(problem(error));
    }
    finally {
      setAction(""); writePending.current = false;
      if (supervised && mounted.current) void refreshLimits();
    }
  }

  async function buyPack(pack: CreditPack) {
    if (writePending.current || !canBuyPack || !workspace || !packs?.packs.includes(pack)) return;
    writePending.current = true;
    const revision = ++purchaseRequestRef.current;
    // The first positive balance normally opens Apps. Once the buyer starts
    // checkout, keep the receipt in view until they choose where to go next.
    setView(current => current === "initial" ? "credits" : current);
    setNewOrderId(undefined);
    setAction(`purchase:${pack.id}`); setPurchase(null); setPurchaseError(""); setOfferNotice(""); setPurchaseUncertain(true); setPurchasePollPaused(false);
    purchaseDeadlineRef.current = Date.now() + 120_000;
    try {
      // The server selects the creator, price, quantity, return URL and durable
      // idempotency key. This action is never replayed automatically.
      const result = await request<{ purchase: Purchase }>("/api/workspace/purchases", {
        packId: pack.id, priceCents: pack.priceCents, credits: pack.credits, previousPurchaseId: purchase?.id ?? null,
      }, undefined, workspace.user.id);
      if (!mounted.current) return;
      if (revision === purchaseRequestRef.current) {
        setNewOrderId(result.purchase.id);
        acceptPurchase(result.purchase);
      } else void refreshPurchase();
    } catch (error) {
      if (mounted.current && revision === purchaseRequestRef.current) {
        // An offer can change before dispatch or at the final check in Core.
        // Read the journal again, including any rejected intent. A supervised
        // dispatch consumes the approval even when no checkout opened.
        const changed = error instanceof RequestError && error.status === 409 && error.code === "quote_changed";
        if (changed || (!supervised && error instanceof RequestError && error.status === 503 && error.code === "purchase_unavailable")) {
          setPacks(null); setPurchaseUncertain(Boolean(supervised)); setPurchaseLoaded(false);
          if (supervised) {
            setOfferNotice(problem(error));
          } else {
            setOfferNotice((changed ? "This pack changed." : "This pack is unavailable.") +
              " No checkout started from this request. Review the current price and credits before choosing a pack.");
            void refreshPacks();
          }
          void refreshPurchase();
          return;
        }
        if (accessRefusal(error)) {
          setPurchaseUncertain(false);
          void refreshLimits(); void refreshPurchase();
          return;
        }
        setPurchaseError(`${problem(error)} ${supervised ? "Refresh your purchase to check the original order." : "Refresh purchase before trying another pack."}`);
        setPurchaseUncertain(true);
      }
    } finally { if (mounted.current) setAction(""); writePending.current = false; }
  }

  async function checkPurchase() {
    // Stop the pending timer during a manual check. Resume only if a
    // current response confirms the checkout can still be tracked.
    setPurchasePollPaused(true);
    purchaseDeadlineRef.current = Date.now() + 120_000;
    const next = await refreshPurchase();
    if (next !== undefined && next?.readAvailable !== false) setPurchasePollPaused(false);
    return next;
  }

  async function continueSupervisedCheckout() {
    // A foreground tab can outlive both the polling window and approval.
    // Do not leave a reusable payment URL in its markup.
    if (!supervised || purchaseLoading || !checkoutUrl || !purchase?.receiptId) return;
    // A buyer may go back to their editor during the receipt check.
    // Never send the newly selected view away, even if this order is valid.
    const selection = selectionRef.current;
    const current = await checkPurchase();
    if (selectionRef.current !== selection) return;
    if (!current?.readAvailable || returnedToOrder(current.id) || current.checkoutPaused || current.checkoutState !== "open" ||
        current.purchaseStatus !== "pending" || current.creditsGranted || current.id !== purchase.id ||
        current.receiptId !== purchase.receiptId || current.packId !== purchase.packId ||
        current.priceCents !== purchase.priceCents || current.credits !== purchase.credits) return;
    const destination = safeCheckoutUrl(current.checkoutUrl);
    if (!mounted.current) return;
    if (deadline !== undefined && performance.now() >= deadline) { expireView(); return; }
    if (destination) window.location.assign(destination);
  }

  function dashboard() { selectionRef.current += 1; setActiveApp(null); setView("apps"); setError(""); setPollError(""); setAppLoading(false); }
  const demo = workspace?.mode === "demo";
  const demoIdeas = [...examples.map((item, index) => ({...item, icon: [Code2, Folder, LayoutGrid][index]}))
    .sort((a,b) => Number(b.name === brand.name) - Number(a.name === brand.name)),
    {title:"Progress tracker", prompt:trackerExample, icon:Check}];
  const suggestions = demo ? demoIdeas : ideas;
  const customPrompt = !!trackerSource || (!!prompt && !suggestions.some(idea => idea.prompt === prompt));
  const suggestion = demo && activeApp?.simulated && !activeApp.campaign
    ? examples.find(item => item.title === activeApp.name && item.prompt === activeApp.prompt)
    : undefined;
  const funding: WorkspaceFundingState = creditLoading ? "checking" : creditError || (!demo && account?.balance.status === "simulated") ? "unknown" : workspaceFundingState(account);
  // The ledger's balance is before reservations. Display the independent
  // admission reading when holds matter. Never derive it from gross usage.
  const metrics = !demo && !creditLoading && !creditError ? account?.meter?.metrics : undefined;
  const splitBalance = metrics && (metrics.available_for_admission.status !== "known" ||
    metrics.available_for_admission.value !== metrics.spendable.value);
  const balance = splitBalance ? metrics.available_for_admission.value : account?.balance.credits;
  const balanceValue = creditLoading ? "Reading…" : funding === "unknown" || balance == null ? "Unavailable" :
    <>{formatCredits(balance)} <small>credits</small></>;
  const breakdown = splitBalance && [
    metrics.spendable.value == null ? "Spendable unknown" : formatCredits(metrics.spendable.value) + " before holds",
    metrics.reservations.value == null ? "Holds unknown" : formatCredits(metrics.reservations.value) + " on hold",
  ].join(" · ");
  const limitsUnknown = limitsError || !limits;
  const actionsOnHold = paused || builderHeld || limitsUnknown;
  const missingOnRestore = restoredPilot && workspace?.setupStatus === "new";
  const setupHeld = workspace && !workspace.provisioned && (restoredPilot || workspace.setupStatus !== "new");
  const showWorkspaceTools = workspace?.provisioned && !workspace.credential?.expired;
  const dailyFull = !!limits && limits.builds >= limits.dailyLimit;
  const libraryFull = !!limits && limits.apps >= limits.appLimit;
  const firstApp = Boolean(workspace && workspace.apps.length === 0);
  const pilotBuildUsed = Boolean(supervised && (supervised.build === "used" || !firstApp || limits?.apps));
  // The list may be older than the limits, e.g. a build from another tab.
  // Only the host's refusal record can distinguish a decline from missing data.
  const missingPilotApp = supervised?.build === "used" && firstApp && !activeApp;
  const declinedFirstBuild = missingPilotApp && supervised.buildDeclined === true && limits?.apps === 0;
  const settledPack = !unverifiedReturn && purchaseLoaded && !purchaseError && !purchaseUncertain &&
    purchase?.readAvailable && purchase.purchaseStatus === "completed" && purchase.creditsGranted;
  const pilotPaid = settledPack && !purchaseLoading;
  const stage = restoredPilot ? undefined : supervised?.continuation;
  // Match the approval to the exact completed version. Both the approval and
  // original payment are verified again by the host on every submission.
  const matchesApproval = (app: WorkspaceApp) => supervised?.build === "used" && stage?.state === "one" &&
    app.id === stage.appId && app.jobId === stage.expectedJobId && app.privatePreview &&
    app.status?.status === "completed" && app.deployState === "idle" && !needsAttention(app);
  const stageMatches = activeApp && matchesApproval(activeApp);
  // A spent approval proves only that the attempt was used. Keep receipt,
  // refund and link checks authoritative, including after a page refresh.
  const publishApprovalUsed = supervised?.build === "used" && stage?.stage === "publish" &&
    stage.state === "used" && activeApp?.id === stage.appId && activeApp.jobId === stage.expectedJobId &&
    activeApp.status?.status === "completed" && activeApp.deployState === "idle" && !activeApp.publishedUrl &&
    !activeApp.publicationRef && !activeApp.publicationFailed && !reviewRequired && !uncertainWrite &&
    !appLoading && !pollError && action !== "publish";
  const pilotEdit = stageMatches && stage?.stage === "edit";
  const reviewOnHold = stageMatches && stage?.stage === "publish" && !!pollError;
  const showPublish = stageMatches && stage?.stage === "publish" && settledPack && !actionsOnHold && action!=="publish" && !pollError;
  const pilotPublish = showPublish && !purchaseLoading && !limitsLoading;
  const cannotCreate = actionsOnHold || dailyFull || libraryFull || pilotBuildUsed;
  const restricted = actionsOnHold || (workspace?.provisioned && !workspace.credential?.expired && ((pilotBuildUsed && !pilotEdit) || dailyFull || (!activeApp && libraryFull)));
  // A positive balance alone never releases a supervised build. Saving a
  // template and reviewing an existing order remain independent of approval.
  const pilotOrderStarted = Boolean(supervised && (pilotBuildUsed || purchase || purchaseWriting || purchaseUncertain || supervised.checkout === "used"));
  const pilotBuildAllowed = !supervised || (!restoredPilot && pilotPaid && !limitsLoading &&
    (pilotEdit || (supervised.build === "one" && !activeApp && !pilotBuildUsed)));
  const canGenerate = Boolean(pilotBuildAllowed && workspace?.provisioned && !workspace.credential?.expired && !restricted && !uncertainWrite && !reviewRequired && funding === "ready");
  // A new creator lands on Credits. Honor explicit navigation to the
  // template editor even at zero balance. canGenerate still gates all writes.
  const showQuizLink = quizLink && !restoredPilot && !pilotBuildUsed && !restricted && !reviewRequired &&
    !uncertainWrite && !unverifiedReturn && (demo || (purchaseLoaded && !purchasePending && !purchaseError && purchase?.readAvailable !== false));
  // A round trip to the account stays in this tab. Resolve the ID against
  // the current workspace and use the normal app read on return.
  const returnApp = typeof view === "object" ? workspace?.apps.find(app => app.id === view.creditsFrom) : undefined;
  const showCredits = typeof view === "object" || view === "credits" || (view === "initial" && firstApp && !activeApp && !showQuizLink &&
    (restoredPilot || ((!quizOnly || unverifiedReturn) && !(supervised && prompt) && funding !== "ready" && !(creditLoading && workspaceFundingState(account) === "ready"))));
  const busy = Boolean(action);
  const canEdit = canGenerate && !!activeApp?.jobId && !pollError && !activeApp.deployIssue && !busy && !isBuilding && !appLoading && activeApp.deployState !== "queued";
  const creditBlock = supervised && pilotBuildAllowed && workspace?.provisioned && !workspace.credential?.expired &&
    !restricted && !uncertainWrite && !reviewRequired && !pollError && !appLoading && funding !== "ready";
  const returnToPrompt = useRef<string | null>(null);
  useEffect(() => {
    if (creditLoading || !returnToPrompt.current) return;
    const id = returnToPrompt.current;
    returnToPrompt.current = null;
    if (canGenerate && document.activeElement === document.body) document.getElementById(id)?.focus();
  }, [creditLoading, canGenerate]);
  const creditReminder = creditBlock && <div className={styles.creditReminder}>
    <div role="status" id="credit-block">
      <strong>{funding === "checking" ? "Checking your workspace credits…"
        : funding === "reserved" ? "Your credits are reserved for work in progress."
        : funding === "empty" ? `You have no credits available for this ${pilotEdit ? "edit" : "build"}.`
        : funding === "negative" ? "Your workspace balance is below zero."
        : "Your credit balance is unavailable."}</strong>
      <p>{funding === "reserved" ? "Refresh when the other work finishes."
        : funding === "negative" || funding === "empty" ? "Review Credits & account with your agency. Don’t pay again."
        : "Your text stays in this tab. Refreshing won’t submit it."}</p>
    </div>
    <button type="button" className={styles.refreshLimits} disabled={busy} aria-disabled={creditLoading}
      aria-busy={creditLoading} onClick={() => {
        if (creditLoading) return;
        returnToPrompt.current = pilotEdit ? "edit-prompt" : "new-app-prompt";
        void refreshCredits();
      }}>
      <RefreshCw size={15} aria-hidden="true" className={creditLoading ? styles.spinner : undefined} />Refresh credits
    </button>
  </div>;
  const customerName = workspace?.user.name?.split(" ")[0] || "there";
  const privateDraft = !demo && (workspace?.privatePreview || activeApp?.privatePreview);
  const noPreview = activeApp?.status?.status === "failed" || activeApp?.status?.status === "cancelled";
  const basePreview = privateDraft || noPreview ? null : activeApp?.status?.app?.preview_url;
  // A simulated edit changes the saved HTML at the same owner-only endpoint.
  const previewUrl = demo && basePreview?.startsWith("/api/workspace/") && activeApp?.status?.status === "completed"
    ? basePreview + "?revision=" + encodeURIComponent(activeApp.updatedAt)
    : basePreview;
  const publicationChecked = !appLoading && !pollError && !activeAttention && !activeApp?.deployIssue;
  // An accepted request can still end without a draft. Only report a final
  // outcome for this saved app and job, never for an unresolved submission.
  const stoppedRequest = noPreview && !workspace?.credential?.expired &&
    !uncertainWrite && !reviewRequired && publicationChecked && activeApp && !activeApp.simulated &&
    activeApp.deployState === "idle" && !activeApp.publishedUrl && confirmed(activeApp, activeApp.id) &&
    activeApp.status?.app_id && (!activeApp.status.app || activeApp.status.app.id === activeApp.status.app_id) ? activeApp : null;
  const stoppedBuild = supervised && privateDraft ? stoppedRequest : null;
  const stoppedEdit = !supervised && !!stoppedRequest?.unpublishedChanges;
  useEffect(() => {
    // A recovered receipt may still be announcing "Check the app for progress".
    if (stoppedRequest) setReceiptMessage("");
  }, [stoppedRequest]);
  const publishedUrl = publicationChecked ? safePreviewUrl(activeApp?.publishedUrl) : null;
  // Only the current production receipt supplies a visitor URL. Never copy a
  // draft origin, a previous release, or the owner-only demo address.
  const publicLink = !demo && activeApp && !activeApp.simulated && activeApp.deployState === "published" &&
    !activeApp.deployIssue && !activeApp.unpublishedChanges && confirmed(activeApp, activeApp.id) &&
    activeApp.status?.status === "completed" && publishedUrl?.startsWith("https://") ? publishedUrl : null;
  const draftJob = privateDraft && activeApp && publicationChecked && !busy && !uncertainWrite && !reviewRequired &&
    confirmed(activeApp, activeApp.id) && activeApp.status?.status === "completed" &&
    (activeApp.deployState === "idle" || (activeApp.deployState === "published" && publishedUrl))
    ? activeApp.jobId : null;
  const draftUpdate = activeApp?.unpublishedChanges && activeApp.status?.status === "completed" && !activeAttention;
  // A previous demo can still open at the same URL after a new edit. Only
  // compare a publication from this job, with the same gates as the open link.
  const quizRelease = demo
    ? activeApp?.simulated && activeApp.deployState === "demo" && publishedUrl && !activeApp.unpublishedChanges
      ? activeApp.updatedAt : null
    : publicLink && activeApp?.publicationRef;
  const checkableQuiz = activeApp && confirmed(activeApp, activeApp.id) && activeApp.jobId !== staleLinkJob &&
    !busy && !uncertainWrite && !reviewRequired && activeApp.deployState !== "queued" && !workspace?.credential?.expired;
  const purchaseReadUnavailable = Boolean(purchaseError) || purchase?.readAvailable === false;
  // The ledger is current, but this installation's order journal stops at
  // the backup. Only a successful empty read can establish the latter.
  const emptyRestoredHistory = restoredPilot && purchaseLoaded && purchase === null &&
    !purchaseReadUnavailable && !purchaseUncertain && !purchaseWriting && !purchaseLoading && !unverifiedReturn;
  const checkoutHeld = (restoredPilot || pilotBuildUsed || actionsOnHold || supervised?.checkout === "closed" || purchase?.checkoutPaused) && purchase?.checkoutState === "open" && purchase.purchaseStatus === "pending";
  const checkoutUrl = purchase?.checkoutState === "open" && purchase.purchaseStatus === "pending" && !checkoutHeld && !checkingReturnedOrder && !limitsLoading && !purchase.creditsGranted && !purchaseReadUnavailable && !unverifiedReturn ? safeCheckoutUrl(purchase.checkoutUrl) : null;
  const pilotOrderAllowed = !supervised || (!restoredPilot && supervised.checkout === "one" && !pilotOrderStarted && !limitsLoading);
  // The same order can still settle after the buyer closes Whop or signs
  // in on another device. Only offer a new pack once that order is clear.
  const showPackOffers = demo || (purchaseLoaded && !purchasePending && !purchaseReadUnavailable);
  const resumedOrder = purchase?.checkoutState === "open" && purchase.purchaseStatus === "pending" &&
    purchase.id !== newOrderId && !checkoutHeld && !unverifiedReturn;
  const reversed = purchase?.purchaseStatus === "refunded" || purchase?.purchaseStatus === "partially_refunded";
  const needsPaymentCheck = !purchaseWriting && (resumedOrder || checkingReturnedOrder || purchaseReadUnavailable ||
    (purchasePending && purchase?.checkoutState !== "open"));
  const purchaseHeading = purchaseWriting ? "Preparing your checkout" : purchaseReadUnavailable ? "Purchase status unavailable"
    : checkoutHeld ? "Checkout on hold" : waitingForPayment ? "Waiting for payment confirmation" : purchaseLabel(purchase);
  const purchaseRefresh = <button className={resumedOrder ? styles.primaryButton : styles.secondaryButton}
    onClick={() => void checkPurchase()} disabled={busy || purchaseLoading} aria-busy={purchaseLoading}>
    <RefreshCw size={14}/>Refresh purchase</button>;
  const canBuyPack = Boolean(pilotOrderAllowed && !demo && !actionsOnHold && !unverifiedReturn && packs?.checkoutAvailable && !packs.simulated && showPackOffers && !purchaseLoading && !busy);
  const onAccountPage = workspace?.provisioned && !workspace.credential?.expired && showCredits && !activeApp;
  // A fresh tab can be watching a pending order without a checkout return.
  // Keep its receipt visible when the first credits arrive. Explicit navigation wins.
  useEffect(() => {
    if (onAccountPage && purchasePending) setView(current => current === "initial" ? "credits" : current);
  }, [onAccountPage, purchasePending]);
  const firstPackHold = supervised && !pilotBuildUsed && pilotPaid && funding !== "ready";
  const checkBalance = onAccountPage ? "Refresh balance" : creditBlock ? "Refresh credits" : "Credits & account → Refresh balance";
  const onboarding = firstApp && !restoredPilot && !unverifiedReturn && showPackOffers && !restricted;
  // A paid receipt, available credits and permission to build are independent.
  // Only the first buyer sees this advice, and never from a restored or stale order.
  const guideBuyer = onAccountPage && firstApp && supervised && !demo && !quizOnly && !pilotBuildUsed &&
    !restoredPilot && !restricted && !uncertainWrite && !reviewRequired && !purchaseWriting &&
    !needsPaymentCheck && !limitsLoading && pilotPaid;
  const balanceReason = funding === "reserved" ? "Your credits are on hold for work in progress."
    : funding === "negative" ? "Your workspace balance is below zero."
    : funding === "empty" ? "You have no credits available."
    : "Your available balance could not be verified.";
  const balanceStep = guideBuyer && <p className={styles.balanceStep} id="balance-next-step" role="status">
    <strong>Payment confirmed.</strong>{" "}
    {funding === "checking" ? "Checking available credits…"
      : funding !== "ready" ? <>{balanceReason} {funding === "reserved"
        ? "Choose Refresh balance after the work finishes."
        : "Choose Refresh balance. If it still looks wrong, contact your agency."} Don’t pay again.</>
      : canGenerate ? "Your first build is approved. Review your idea before using credits."
      : <>Your first build still needs approval. Ask your agency, then choose Refresh limits in <a href="#workspace-limits">Workspace limits</a>.</>}
  </p>;
  const templates = workspace?.templates ?? [];
  const appQuiz = activeApp?.campaign;
  const newerQuiz = appQuiz && activeApp.status?.status === "completed" && templateCheck !== "failed"
    ? templates.find(t => t.id === appQuiz.id && t.version > appQuiz.version) : undefined;
  const trackers = demo && !restricted ? workspace?.trackers ?? [] : [];
  const trackerStale = !!trackerSource && !trackers.some(t => t.id === trackerSource.id && t.version === trackerSource.version);
  const templateCount = templates.length + trackers.length;
  const refreshingTemplates = templateCheck === "checking" && limitsLoading;
  useEffect(() => {
    if (templateCheck === "done" && document.activeElement === document.body) templateTarget.current?.focus();
  }, [templateCheck]);
  const templateStatus = templateCheck === "failed" ? "Couldn’t check templates. Try again."
    : refreshingTemplates ? "Checking…"
    : templateCheck !== "done" ? (templateCount ? "" : demo ? "Expecting a template from your agency?" : "Expecting a quiz from your agency?")
    : !templateCount ? "No templates are shared with you yet. Check with your agency."
    : templateCount === 1 ? "1 template available" : templateCount + " templates available";
  const editQuizButton = (template: CampaignTemplate, adopting?: true) =>
    <button className={styles.secondaryButton} type="button" disabled={!canEdit || !!(adopting && refreshingTemplates)}
      onMouseDown={event => {
        // Refocusing the builder checks access and can disable this button
        // between mouse down and click. Open the form before that check.
        if (event.button === 0 && document.hasFocus() && document.activeElement instanceof HTMLIFrameElement) {
          event.preventDefault();
        }
      }}
      onClick={event => {
        personalize(template, adopting);
        if (document.activeElement instanceof HTMLIFrameElement) event.currentTarget.focus({ preventScroll: true });
      }}>{adopting ? "Review template update" : "Edit campaign"}</button>;
  const templateRefresh = <div className={styles.templateRefresh}>
    <button type="button" className={styles.refreshLimits} onClick={() => void refreshLimits("templates")}
      aria-busy={refreshingTemplates} disabled={busy || limitsLoading || uncertainWrite || Boolean(reviewRequired)}>
      <RefreshCw size={14} aria-hidden="true" className={refreshingTemplates ? styles.spinner : undefined} />Refresh templates
    </button>
    <span role="status">{templateStatus}</span>
  </div>;
  const refreshButton = <button type="button" className={styles.refreshLimits} onClick={() => void refreshLimits()}
    disabled={busy || limitsLoading} aria-busy={limitsLoading}>
    <RefreshCw size={14} aria-hidden="true" className={limitsLoading ? styles.spinner : undefined} />{builderHeld ? "Refresh access" : "Refresh limits"}
  </button>;
  // A full navigation would discard unsent ideas and edits, even from
  // Credits & account. Keep the workspace open and the draft in this tab.
  const helpProps = prompt || editDrafts.size || campaign ? {
    target: "_blank", rel: "noopener noreferrer",
    title: "Opens in a new tab so your draft stays here.",
  } : {};
  const buildSupport = missingPilotApp && showWorkspaceTools && !restoredPilot && !actionsOnHold &&
    !unverifiedReturn && !uncertainWrite && !reviewRequired;
  const hasOrderPanel = Boolean(purchase || purchaseUncertain || purchaseError || !purchaseLoaded);
  const pilotNotice = restoredPilot ? <section id="supervised-pilot" className={styles.restriction} role="status">
    <ShieldCheck size={19} aria-hidden="true" />
    <div className={styles.heldRequest}>
      <h2>Restored pilot</h2>
      <p>This builder is running from a backup. New workspaces, purchases, builds, edits and publishing are closed on this copy. Don’t pay again.</p>
      <p>Check saved work and receipts with your agency. Recent changes may be missing.</p>
      <a href="/help#restored-pilot" {...helpProps}>Recovery help <ArrowUpRight size={13} aria-hidden="true" /></a>
    </div>
  </section> : buildSupport ? <section id="supervised-pilot" className={styles.restriction} role="status" aria-labelledby="first-build-result">
    <CircleAlert size={19} aria-hidden="true" />
    <div className={styles.heldRequest}>
      <h2 id="first-build-result" tabIndex={-1}>{declinedFirstBuild ? "First build declined" : "Check your first build"}</h2>
      <p>{declinedFirstBuild ? "No app was created. Your one build request was used."
        : "Your one build request was used. Refresh saved apps to check for a result."} Don’t pay or submit again. Ask your agency to review the original receipt and your balance.</p>
      {declinedFirstBuild && !onAccountPage && prompt.trim() && <KeepAppIdea idea={prompt} />}
      <div className={styles.limitActions}>
        <button type="button" className={styles.refreshLimits} disabled={busy} onClick={() => {
          showAccount();
          requestAnimationFrame(() => {
            const target = document.getElementById("purchase-heading") ?? balancePanel.current;
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: "start" });
          });
        }}>
          <Coins size={14} aria-hidden="true" />{hasOrderPanel ? "Review receipt" : "Review credits"}
        </button>
        <a href="/help#build-declined-help" {...helpProps}>Get billing help <ArrowUpRight size={13} aria-hidden="true" /></a>
        {onAccountPage && <button type="button" className={styles.refreshLimits} disabled={busy} onClick={() => {
          dashboard();
          void load("apps");
        }}><RefreshCw size={14} aria-hidden="true" />Refresh saved apps</button>}
      </div>
    </div>
  </section> : supervised && !missingPilotApp && !setupHeld && !activeApp?.deployIssue && !reviewOnHold && !actionsOnHold && !workspace?.credential?.expired && !unverifiedReturn &&
    <section id="supervised-pilot" data-compact={onAccountPage || undefined} className={styles.restriction} role="status">
      <ShieldCheck size={19} aria-hidden="true" />
      <div>
        <h2>Supervised pilot</h2>
        <p>{quizOnly ? workspace?.provisioned
          ? "Checkout and building are closed. You can try a quiz and save it here for free."
          : "You can try a quiz for free after setup. There’s nothing to buy."
          : publishedUrl ? "Open the public link in a signed-out browser. Check the content and every destination before sharing it."
          : awaitingPublish ? "Publication is pending. Wait for the public link before sharing anything."
          : publishApprovalUsed ? <span data-testid="publish-support"><strong>Publishing approval used.</strong> There’s no confirmed link to share. Ask your agency to check the original request. Don’t pay or submit again.{" "}
            <a href="/help#publish-support">What to send your agency</a></span>
          : dailyFull && (supervised.build === "one" || (stage?.state === "one" && stage.stage === "edit")) ?
            <>You’ve reached the daily build limit. Edits count too. The limit resets <time dateTime={limits.resetsAt}>{resetLabel(limits.resetsAt)}</time>. Refresh limits then to check whether your approval is still valid.</>
          : stage?.state === "one" && !pilotPaid ? "Check your original pack receipt in Credits & account before continuing."
          : firstPackHold ? funding === "checking" ? "Payment confirmed. Checking available credits…"
            : <>Payment confirmed. {balanceReason} Choose <strong>{checkBalance}</strong>. Don’t pay again.</>
          : creditBlock ? `You need available credits to send this ${pilotEdit ? "edit" : "build"}. Choose Refresh credits below to check your balance.`
          : stage?.state === "one" && stage.stage === "edit" ? "One edit is approved for the saved version. Review the private draft first. The edit uses credits. Publishing stays off."
          : showPublish && review && !canSubmit ? "Your draft is saved. Ask your agency to review this version before publishing."
          : stage?.state === "one" && stage.stage === "publish" && !publishedUrl && !awaitingPublish && action!=="publish" ? "One publication is approved for the edited version. Review the private draft first. Anyone with the published link can open it."
          : pilotBuildUsed ? "Your first build request has been used. Further edits and publication each require separate approval."
          : !workspace?.provisioned ? "You can create a workspace and prepare a quiz for free. Checkout and building require separate approvals."
          : pilotBuildAllowed ? "One new build is approved. Check the available balance and review your work before submitting."
          : purchasePending || purchaseReadUnavailable || purchaseUncertain ? "Check the original order in Credits & account. Wait for payment confirmation and build approval."
          : pilotOrderStarted && purchaseLoading ? "Checking the original order…"
          : pilotOrderStarted ? pilotPaid ? "Payment confirmed. Ask your agency to have the hosting operator approve the first build. Then choose Refresh limits."
            : "No further orders or builds are available. Check your receipt or contact support."
          : supervised.checkout === "one" && packs?.checkoutAvailable ? "One checkout is approved. Check the pack and total before paying. Building needs separate approval."
          : "Checkout and building are closed. You can still personalize and save a quiz."}</p>
        {!onAccountPage && workspace?.provisioned && <div className={styles.limitActions}>{refreshButton}</div>}
      </div>
    </section>;
  const publicationApp = workspace?.apps.find(app => app.id === uncertainPublication);
  const heldKind = reviewRequired?.receiptCheck;
  const checkable = heldKind && Object.hasOwn(receiptLabel, heldKind) ? receiptLabel[heldKind] : null;
  const heldRequest = reviewRequired && <section id="held-request" className={styles.restriction} aria-labelledby="held-heading">
    <CircleAlert size={19} aria-hidden="true" />
    <div className={styles.heldRequest}>
      <h2 id="held-heading">{checkable ? `Check your ${checkable}` : "This request needs review"}</h2>
      <p><strong>{reviewRequired.name}</strong></p>
      <p>{checkable
        ? "This request may already be running. Checking its receipt won’t send it again. Other builds, edits and publishing are on hold."
        : "We can’t verify this older request here. Give support the app reference below before trying another build, edit or publication."}</p>
      <p>App reference <code>{reviewRequired.id}</code></p>
      <div className={styles.limitActions}>
        {checkable && !workspace?.credential?.expired &&
          <button type="button" className={styles.refreshLimits} disabled={busy || appLoading} aria-busy={action === "reconcile"}
            onClick={() => void reconcile(reviewRequired)}>
            <RefreshCw size={14} aria-hidden="true" className={action === "reconcile" ? styles.spinner : undefined} />
            {action === "reconcile" ? "Checking receipt…" : `Check ${checkable} receipt`}
          </button>}
        <a href="/help" {...helpProps}>Get help <ArrowUpRight size={13} aria-hidden="true" /></a>
      </div>
    </div>
  </section>;
  const confirmation = !reviewRequired && (missingBuild || publicationApp) && <section id="submission-check" role="status" className={styles.restriction}>
    <CircleAlert size={19} aria-hidden="true" />
    <div>
      <h2>{missingBuild ? "Check your last build" : "Check your last publication"}</h2>
      {missingBuild ? <>
        <p>We couldn’t confirm your request. It may already be running. Check the receipt before sending it again. If it’s still missing, give support this reference.</p>
        <p style={{overflowWrap:"anywhere"}}><code>{missingBuild.requestId}</code></p>
      </> : <p>Open the original app to check publication. If it’s still unconfirmed, contact support before publishing again.</p>}
      <div className={styles.limitActions}>
        <button type="button" className={styles.refreshLimits} disabled={busy || appLoading}
          onClick={() => { if (missingBuild) void checkBuildReceipt(); else if (publicationApp) void openApp(publicationApp); }}>
          <RefreshCw size={14} aria-hidden="true" className={action === "receipt" ? styles.spinner : undefined} />
          {missingBuild ? (action === "receipt" ? "Checking receipt…" : "Check build receipt") : "Check publication"}
        </button>
        <a href="/help" {...helpProps}>Get help <ArrowUpRight size={13} aria-hidden="true" /></a>
      </div>
    </div>
  </section>;
  const restriction = restricted && (!supervised || actionsOnHold) && <section id="workspace-restriction" role="status" className={styles.restriction}>
    <CircleAlert size={19} aria-hidden="true" />
    <div>
      <h2>{limitsUnknown ? "Check your workspace limits" : paused ? "New actions are paused" : builderHeld ? "This builder is read-only" : dailyFull ? "Daily build limit reached" : "App limit reached"}</h2>
      <p>{limitsUnknown ? "We couldn’t check your access. Refresh your limits before trying a new action."
        : paused ? "Ask your administrator to resume access. Your saved work and credits stay in this workspace."
        : builderHeld ? <>{workspace?.builderAccess === "inactive" ? "Contact your administrator to restore access." : "We couldn’t verify builder access. Try refreshing in a moment."} {workspace?.credential?.expired
          ? "Once the builder is available, refresh access and renew your workspace to see your apps, credits and receipts."
          : workspace?.provisioned ? "You can review saved apps, credits and receipts. New builds, changes and purchases are paused." : "Workspace setup is paused."}</>
        : dailyFull ? <>Builds and edits reopen <time dateTime={limits.resetsAt}>{resetLabel(limits.resetsAt)}</time>. Buying credits won’t increase this limit.</>
        : "Open a saved app to edit it, or ask your administrator for more space. Buying credits won’t add app slots."}</p>
      <div className={styles.limitActions}>{!onAccountPage && refreshButton}<a href="/help" {...helpProps}>Get help <ArrowUpRight size={13} aria-hidden="true" /></a></div>
    </div>
  </section>;

  const returnWarning = returnHint && liveCustomer && workspace?.provisioned && purchaseReadUnavailable ?
    <section id="purchase-return-retry" className={styles.purchaseCard} aria-labelledby="return-heading">
      <div className={styles.purchaseHeading}><CircleAlert size={19} aria-hidden="true"/><h2 id="return-heading" aria-live="polite">{purchaseLoading ? "Checking your order…" : "We couldn’t check your payment yet"}</h2></div>
      <p>Don’t pay again. Check the original order here. This only reads its status. If it’s still unavailable, tell your agency when you tried to pay.</p>
      <div className={styles.purchaseActions}>
        <button className={styles.secondaryButton} type="button" disabled={busy || purchaseLoading} aria-busy={purchaseLoading} onClick={() => void checkPurchase()}>
          <RefreshCw size={14} aria-hidden="true"/>Check original order
        </button>
        <a className={styles.billingHelp} href="/help#payment-pending" target="_blank" rel="noopener noreferrer">Get billing help <ArrowUpRight size={14} aria-hidden="true"/></a>
      </div>
    </section> : <section id="purchase-return-warning" className={styles.purchaseCard} role="alert">
    <div className={styles.purchaseHeading}><CircleAlert size={19} aria-hidden="true"/><h2>Check your payment reference</h2></div>
    <p>We couldn’t match this return to the latest receipt in this workspace. Don’t pay again. Check the original account and contact support with your receipt and payment time.</p>
    <div className={styles.purchaseActions}><a className={styles.secondaryButton} href="/workspace">Return to workspace</a><a className={styles.billingHelp} href="/help" {...helpProps}>Get billing help <ArrowUpRight size={14}/></a></div>
  </section>;

  function showAccount() {
    selectionRef.current += 1;
    if (activeApp) setView({ creditsFrom: activeApp.id });
    else if (typeof view !== "object") setView("credits");
    setActiveApp(null); setError("");
    setAppLoading(false);
    void refreshLimits();
    if (!showCredits && !demo && workspace?.provisioned && !unverifiedReturn && !purchaseLoading && !purchaseWriting) void checkPurchase();
  }

  const quiz = workspace?.quizDraft;
  // The private quiz draft uses neither an app slot nor a build request.
  // Supervised pilots retain their existing limits and approval sequence.
  const canManageQuiz = showWorkspaceTools && !activeApp && !actionsOnHold && (!supervised || !restricted) &&
    !reviewRequired && !uncertainWrite && !unverifiedReturn;
  const canSaveQuiz = canManageQuiz && (!quiz || campaign?.saved);
  // The modal makes Workspace limits inert. Reuse its read-only check here.
  // A settled receipt triggers a fresh credit read. Keep failed reads retryable.
  const quizApproval = campaign && !campaign.saved?.update && !campaignStale && !activeApp &&
    supervised?.checkout === "used" && !restoredPilot && !pilotBuildUsed && !quizOnly &&
    !paused && !builderHeld && !dailyFull && !libraryFull && !unverifiedReturn && !reviewRequired &&
    !uncertainWrite && !purchaseUncertain && !reversed && (settledPack || purchaseReadUnavailable) &&
    (funding === "ready" || funding === "checking") ? {
      checking: limitsLoading || purchaseLoading || creditLoading,
      unavailable: limitsError || purchaseReadUnavailable,
      refresh: () => void refreshLimits(),
    } : undefined;
  const linked = showQuizLink && canManageQuiz && templates.find(item => quizFragment(item) === quizLink);
  const currentCheck = appCheck && appCheck.apps === workspace?.apps ? appCheck : undefined;
  // The agency shares a template version. Only this workspace can identify
  // existing copies, and opening one still requires the normal app read.
  const matchingApps = linked && workspace && !refreshingTemplates && templateCheck !== "failed"
    ? workspace.apps.filter(app => app.campaign?.id === linked.id) : [];
  const readyQuiz = (app: WorkspaceApp) =>
    confirmed(app, app.id) && app.status?.status === "completed" && app.deployState !== "queued" &&
    !app.deployIssue && !app.publicationFailed && !currentCheck?.failed.has(app.id);
  const existingQuizzes = matchingApps.flatMap(app => {
    const copy = app.campaign;
    return linked && copy && copy.version <= linked.version && readyQuiz(app)
      ? [{ app, copy }] : [];
  });
  // A manager returning without a link can update their own copy even
  // when they have no room for another app. Opening still only reads it.
  const quizUpdates = workspace && showWorkspaceTools && !activeApp && !showCredits && !showQuizLink &&
    !restoredPilot && !actionsOnHold && !dailyFull && !reviewRequired && !uncertainWrite && !unverifiedReturn &&
    !refreshingTemplates && templateCheck !== "failed" && funding === "ready" &&
    (!supervised || (settledPack && stage?.stage === "edit"))
    ? workspace.apps.flatMap(app => {
        const copy = app.campaign;
        if (!copy || !readyQuiz(app) || (supervised && !matchesApproval(app))) return [];
        const newer = templates.find(t => t.id === copy.id && t.version > copy.version);
        return newer ? [{ app, copy, newer }] : [];
      }) : [];
  // Only match a visible template ID. Two clients or two templates may use
  // the same title. Never replace a save or select an app from the URL.
  const linkedSave = !!linked && !refreshingTemplates && templateCheck !== "failed" &&
    quiz?.templateId === linked.id && !!(quiz.title || quiz.update);
  const hasEarlier = linked && existingQuizzes.some(({copy}) => copy.version < linked.version);
  const savedContents = quiz && canManageQuiz && <>
      <div role="status"><strong>{quiz.update ? `Updated template · ${quiz.update.title}` : quiz.title ? `Quiz saved · ${quiz.title}` : "Saved quiz unavailable"}</strong>
        <p>{quiz.update ? "Review the new answers with your business name, color and main link. Your saved quiz stays as it is until you replace it."
          : !quiz.title ? "This template changed or is no longer shared. Check with your agency or discard this save to start over."
          : restoredPilot ? "Resume to review the answers and links saved in this backup. Builds remain closed."
          : quizOnly ? "Resume to change your answers and test the results. Saving is free."
          : quiz.needsDestination ? "Resume your quiz to add a booking or funnel link before building. Saving uses no credits."
          : "Review your answers and links before building. Saving uses no credits."}</p></div>
      <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => void quizAction("discard")}>Discard quiz</button>
      {quiz.update && <button type="button" className={styles.primaryButton} disabled={busy} onClick={() => void quizAction("review_update")}>
        Review updated quiz <ArrowRight size={15} aria-hidden="true" /></button>}
      {quiz.title && <button type="button" className={styles.primaryButton} disabled={busy} onClick={() => void quizAction("resume")}>
        Resume quiz <ArrowRight size={15} aria-hidden="true" /></button>}
  </>;
  const savedQuiz = savedContents &&
    <section className={styles.savedQuiz} ref={draftPanel} tabIndex={-1} aria-label="Saved quiz">
      {savedContents}
    </section>;
  const openQuizButton = (app: WorkspaceApp, copy: NonNullable<WorkspaceApp["campaign"]>, target?: number) =>
    <button key={app.id} type="button" className={styles.secondaryButton} disabled={busy}
      onClick={() => void openApp(app)}>
      <span>Open existing quiz · <bdi>{copy.business}</bdi>
        <span className={styles.quizVersion}><bdi>{copy.title}</bdi> · <span>v{copy.version}{target && ` → v${target}`}</span></span>
        <small>{appStatus(app)} · {relativeDate(app.updatedAt)} · <bdi>{copy.question}</bdi></small>
      </span>
      <ArrowRight size={16} aria-hidden="true" />
    </button>;
  const linkedQuiz = showQuizLink && canManageQuiz &&
    <section className={styles.savedQuiz} aria-label="Quiz from your agency"
      ref={linkedSave ? draftPanel : undefined} tabIndex={linkedSave ? -1 : undefined}>
      <div role="status">
        {refreshingTemplates ? <strong>Checking this quiz…</strong>
          : templateCheck === "failed" ? <strong>Couldn’t check this quiz. Refresh templates to try again.</strong>
          : linked ? <>
            <small className={styles.sharedLabel}>Shared quiz · Version {linked.version}</small>
            {!linkedSave && <strong><bdi>{linked.title}</bdi></strong>}
            {existingQuizzes.length ? <p>
              {hasEarlier ? <>Open your existing quiz, then choose <strong>Review template update</strong> for an older version. </>
                : <>Your app already uses this version. Open it to pick up where you left off. </>}
              Opening it won’t spend credits or change what visitors see.
            </p> : matchingApps.length ? <p>Check the status of your existing quiz in Your apps before starting another copy.</p>
              : !linkedSave && <p>{quiz ? "Trying this template won’t change your saved quiz. To continue your saved work, use the controls below."
                : "Add your brand and try each answer for free. This won’t publish an app or spend credits."}</p>}
            {!!matchingApps.length && quiz && !linkedSave && <p>Your saved quiz is separate. Check it below.</p>}
          </> : <>
            <strong>This quiz link is unavailable.</strong>
            <p>Check that you signed in with the invited account. Ask your agency for the current link.</p>
          </>}
      </div>
      {!!existingQuizzes.length && <div role="group" aria-label="Existing quizzes" className={styles.existingQuizzes}>
        {existingQuizzes.map(({ app, copy }) => openQuizButton(app, copy))}
      </div>}
      {linkedSave && savedContents}
      {linked && !linkedSave && !refreshingTemplates && templateCheck !== "failed" &&
        <button type="button" className={matchingApps.length ? styles.secondaryButton : styles.primaryButton}
          disabled={busy} aria-haspopup="dialog" onClick={() => personalize(linked)}>
          {matchingApps.length ? "Start a new copy" : "Try this quiz"} <ArrowRight size={15} aria-hidden="true" />
        </button>}
    </section>;
  const addQuizLink = Boolean(savedQuiz && quiz?.title && quiz.needsDestination);
  const accountHeading = !onboarding || supervised ? "Credits & account"
    : funding === "ready" ? "You have credits available."
    : funding === "negative" ? "Review your workspace balance."
    : funding === "empty" ? addQuizLink ? "Finish your quiz for free." : "Add credits. Bring your idea to life."
    : funding === "reserved" ? "Your credits are in use."
    : "Let’s check your credits.";

  const checkingApps = action === "checkingApps";
  const pendingApps = workspace?.apps.some(hasPendingProgress);
  const cardStatus = (app: WorkspaceApp) => currentCheck?.failed.has(app.id) ? "Status unavailable" : appStatus(app);
  const savedApps = workspace && !activeApp && !showCredits && <>
    <div className={styles.sectionHeading}>
      <div>
        <h2>Your apps <span>{workspace.apps.length}</span></h2>
        <p role="status" aria-live="polite">
          {checkingApps ? "Checking your saved apps…" :
            currentCheck?.failed.size ? "Some statuses are unavailable. Your apps are saved. Refresh again or open an app to check." :
            currentCheck?.remaining ? `Checked ${currentCheck.checked} apps. Refresh again to check more.` :
            pendingApps ? "Refresh to check progress. This won’t start another build or publication." :
            currentCheck?.checked ? "Status updated. Open an app to see the result." :
            missingPilotApp ? "No app is listed here. Refresh checks for saved work without starting another build." :
            demo && workspace.apps.length ? "Open a saved app to see your local demo." :
            restricted ? "Open an app to review your saved work." : "Come back to an idea and keep going."}
        </p>
      </div>
      <button className={styles.checkApps} aria-label="Refresh saved apps" onClick={() => void load("apps")} disabled={busy}>
        <RefreshCw aria-hidden="true" className={checkingApps ? styles.spinner : undefined} size={15} /> {missingPilotApp ? "Refresh saved apps" : "Refresh"}
      </button>
    </div>
    {workspace.apps.length ? <div className={styles.appsGrid}>{workspace.apps.map((app, index) => <button className={styles.appCard} key={app.id} onClick={() => void openApp(app)} disabled={busy}><div className={styles.appArtwork} data-tone={index % 3}><div className={styles.artworkWindow}><div><span /><span /><span /></div><Globe2 size={28} /><span /><span /></div><span className={styles.appOpen}>Open app <ArrowUpRight size={15} /></span></div><div className={styles.appCardBody}><div><h3>{app.name}</h3><ArrowUpRight size={16} /></div><p>{app.prompt}</p>
      {editDrafts.has(app.id) && missingBuild?.appId !== app.id && !needsAttention(app) && <span className={styles.unsentEdit}>Unsent edit · this tab</span>}
      <div><span key={cardStatus(app)} className={styles.statusPill} data-working={hasPendingProgress(app)}>{cardStatus(app)}</span><time dateTime={app.updatedAt}>{relativeDate(app.updatedAt)}</time></div></div></button>)}</div> : !missingPilotApp && <div className={styles.emptyApps}><div><Folder size={23} /></div><h3>Your next idea belongs here.</h3><p>{supervised ? "Your app will appear here after an approved build." : "Build your first app above. It will be saved here so you can return, edit and publish."}</p></div>}
  </>;

  if (retiringTo) return <main role="status">Session ended. <a href={retiringTo}>Return to the workspace</a></main>;
  return <main className={styles.shell} data-brand={brand.color} style={brandStyle(brand)}>
    <a href="#workspace-main" className={styles.skipLink}>Skip to workspace</a>
    <header className={styles.header}>
      <a href="/workspace" className={styles.logo} aria-label={`${brand.name} home`}>
        {brand.logo ? <img data-agency-logo="" src={brand.logo} alt="" width={36} height={36} style={{flexShrink:0}}/> :
          brand.mark ? <b className={styles.monogram}>{brand.mark}</b> : <BrandMark size={30}/>}
        <span className={styles.brandText}>
          <span className={styles.brandTitle}>{brand.name === "Open Overskill" ? <BrandName lightClassName={styles.logoLight} /> : brand.name}</span>
          <span className={styles.headerLabel}>POWERED BY OVERSKILL</span>
        </span>
      </a>
      <div className={styles.headerActions}>{workspace?.operator && <a href="/admin">Admin</a>}<a href="/help" {...helpProps} className={styles.guideLink}>Help <ArrowUpRight size={14} /></a><ThemeToggle /></div>
    </header>

    {loading ? <div className={styles.loading} id="workspace-main" role="status"><Loader2 size={22} className={styles.spinner} /><h1>Opening your workspace</h1><p>Finding your apps and account.</p></div>
      : !workspace ? <section className={styles.signIn} id="workspace-main">
        <div className={styles.signInStory}>
          <span className={styles.eyebrow}><span /> YOUR BUILDER. YOUR WORKSPACE.</span>
          <h1>{brand.welcome}</h1>
          <p>{identity?.demoAvailable ? "Try building an app with a fictional account. You can save your edits and reopen them on this computer." :
            hosted ? "Sign in to check your workspace or return to your saved apps. Your agency controls when you can buy credits, build and publish." :
            "Start with your own workspace. Add Overskill credits when you’re ready, then build, edit and publish your apps here."}</p>
          <OnboardingProgress step={0} demo={Boolean(identity?.demoAvailable && !identity?.loginAvailable)} />
          <div className={styles.productSketch} aria-hidden="true">
            <div className={styles.sketchToolbar}><span /><span /><span /><small>EXAMPLE PROJECT</small></div>
            <div className={styles.sketchPrompt}><Sparkles size={17} /> A client portal that feels like our brand.</div>
            <div className={styles.sketchApp}><div className={styles.sketchSidebar}><span /><span /><span /><span /></div><div><div className={styles.sketchTitle}>Good things, in progress.</div><div className={styles.sketchCards}><span><Folder size={18} />Projects</span><span><MessageSquare size={18} />Feedback</span><span><Check size={18} />Milestones</span></div><div className={styles.sketchLine} /><div className={styles.sketchLine} /></div></div>
            <div className={styles.sketchFoot}><Check size={13} /> Your idea. Your app.</div>
          </div>
          <span className={styles.powered}>POWERED BY OVERSKILL</span>
        </div>
        <div className={styles.signInCard} data-recovery={signInIssue ? "" : undefined}>
          <div className={styles.cardIcon}>{signInIssue ? <ShieldCheck size={23}/> : <UserRound size={23} />}</div>
          {signInIssue ? <div className={styles.recovery} role="alert">
            <h2>{signInIssues[signInIssue][0]}</h2><p>{signInIssues[signInIssue][1]}</p>
          </div> : hosted ? <>
            <h2>Use your invited account</h2>
            <p>Sign in with the account your agency approved and verify your email. A preview code alone won’t open a client workspace.</p>
          </> : identity?.demoAvailable && !identity.loginAvailable ? <>
            <h2>Choose a demo role</h2>
            <p>Alice manages the agency’s templates. Bob and Cara are clients with separate workspaces.</p>
          </> : <>
            <h2>Start with your account.</h2><p>Sign in or create an account with this builder’s secure sign-in provider. Your apps and credits stay in your own workspace.</p>
          </>}
          {error && <ErrorNotice message={error} onRefresh={() => void load()} />}
          {unverifiedReturn && <div className={styles.buyerNotice}><Coins size={17} aria-hidden="true"/><span>Returning from checkout? Use the original buyer’s account. Check your receipt before paying again.</span></div>}
          {quizLink && !unverifiedReturn && <p>Sign in to check whether this quiz is available to you.</p>}
          {identity?.loginAvailable ? <a className={styles.primaryButton} onClick={() => rememberQuizLink(unverifiedReturn || adminRetry ? "" : quizLink)} href={unverifiedReturn ? `/api/customer/login?purchase_id=${returnHint}` : adminRetry ? "/api/customer/login?return=admin" : "/api/customer/login"}>Continue securely <ArrowRight size={16} /></a> : !identity?.demoAvailable && <div className={styles.availabilityNote}>Customer sign-in is not connected in this installation yet.</div>}
          {identity?.demoAvailable && <>
            {identity.loginAvailable && <div className={styles.divider}><span>EXPLORE THE LOCAL DEMO</span></div>}
            <div className={styles.personas}>
              <button onClick={() => void sessionAction("alice")} disabled={busy}><span className={styles.personaAvatar}>A</span><span><strong>Continue as Alice</strong><small>Agency administrator</small></span>{action === "alice" ? <Loader2 size={17} className={styles.spinner} /> : <ChevronRight size={17} />}</button>
              <button onClick={() => void sessionAction("bob")} disabled={busy}><span className={styles.personaAvatar}>B</span><span><strong>Continue as Bob</strong><small>First client</small></span>{action === "bob" ? <Loader2 size={17} className={styles.spinner} /> : <ChevronRight size={17} />}</button>
              <button onClick={() => void sessionAction("cara")} disabled={busy}><span className={styles.personaAvatar}>C</span><span><strong>Continue as Cara</strong><small>Second client</small></span>{action === "cara" ? <Loader2 size={17} className={styles.spinner} /> : <ChevronRight size={17} />}</button>
            </div>
            <p className={styles.demoFootnote}>Anyone using this demo can choose any role. Use sample data. Builds are simulated and apps stay on this computer.</p>
          </>}
          {!identity && !error && <button className={styles.secondaryButton} onClick={() => void load()}>Refresh sign-in options</button>}
          {signInIssue ? <div className={styles.signInSupport}>Need a hand? <a href={"mailto:"+brand.support}>Contact {brand.name}</a></div> :
          <div className={styles.accountPromise}><ShieldCheck size={16} /><span>{identity?.demoAvailable
            ? "Demo credits are simulated. No purchase is needed."
            : hosted ? "New workspaces start with 0 credits. Signing in and creating a workspace won’t charge you."
            : "New live workspaces start with 0 credits. Choose an existing Overskill pack after signing in."}</span></div>}
          <a className={styles.integratorLink} href="/help"><Code2 size={15} /><span>Questions about your account or credits?<strong>Get help <ArrowUpRight size={13} /></strong></span></a>
        </div>
      </section> : workspace.administratorOnly ? <section className={styles.loading} id="workspace-main">
        <h1>Manage {brand.name}</h1>
        <p>This account manages branding, templates and client access. Sign in with a creator account to build an app or buy credits.</p>
        <a href="/admin" className={styles.primaryButton}>Open admin <ArrowRight size={16} /></a>
        <button className={styles.secondaryButton} disabled={busy} onClick={() => void sessionAction("logout")}>Sign out</button>
        {error && <ErrorNotice message={error} onRefresh={() => void load()} />}
      </section> : <>
        {demo && <div className={styles.demoBanner}><span className={styles.demoTag}>LOCAL DEMO</span><span>Fictional customers. Saved demo apps. No real generation, payments or publication.</span></div>}
        <div className={styles.layout}>
          <aside className={styles.sidebar}>
            <div className={styles.customer}>
              <span className={styles.customerAvatar}>{customerName[0]?.toUpperCase()}</span>
              <div>
                <strong>{workspace.user.name}</strong>
                {workspace.provisioned && (hosted && !demo
                  ? <AccountCheck key={workspace.user.id} user={workspace.user}/>
                  : <span>{demo ? "Demo workspace" : "Personal workspace"}</span>)}
              </div>
            </div>
            {showWorkspaceTools && <>{!quizOnly && !restoredPilot && !missingPilotApp && <button className={styles.newButton} onClick={dashboard} disabled={busy || cannotCreate}><Plus size={17} /> New app</button>}
            <nav className={styles.navigation} aria-label="Workspace">
              <button aria-current={!showCredits ? "page" : undefined} onClick={dashboard} disabled={busy}><LayoutGrid size={17} /> Your apps <span>{workspace.apps.length}</span></button>
              <button aria-current={showCredits ? "page" : undefined} onClick={showAccount} disabled={busy}><Coins size={17} /> Credits & account</button>
            </nav></>}
            <div className={styles.sidebarBottom}>
              {showWorkspaceTools && <div id="workspace-balance" className={styles.balanceCard}>
                <span>{demo ? "DEMO BALANCE" : splitBalance ? "AVAILABLE AFTER HOLDS" : "WORKSPACE BALANCE"}</span>
                <strong>{balanceValue}</strong>
                {breakdown && <p className={styles.creditSummaryNote}>{breakdown}</p>}
                <button onClick={showAccount} disabled={busy}>View account <ArrowRight size={13} /></button>
              </div>}
              <button className={styles.signOut} onClick={() => void sessionAction("logout")} disabled={busy}>{action === "logout" ? <Loader2 size={15} className={styles.spinner} /> : <LogOut size={15} />} Sign out</button>
            </div>
          </aside>

          <section className={styles.main} id="workspace-main">
            {error && !campaign && <ErrorNotice message={error} onRefresh={() => { if (activeApp) void openApp(activeApp); else void load(); }} />}
            {!demo && <div className={styles.previewNotice} role="note">
              <CircleAlert size={17} aria-hidden="true" />
              {restoredPilot || quizOnly ? <p><strong>Use fictional content only.</strong> Keep client data and secrets out of this pilot.</p> : privateDraft ?
                <p><strong>Use fictional content only.</strong> Private previews require access to your workspace. Publishing creates a separate public link. Keep client data and secrets out of this pilot.</p> :
                <p><strong>Use fictional content only.</strong> Anyone with a hosted preview link can view the draft. Other creators may be able to copy the app before or after publication. Keep client work, personal data and secrets out of this pilot.</p>}
            </div>}
            {!workspace.credential?.expired && confirmation}
            {!workspace.credential?.expired && heldRequest}
            <div role="status" aria-live="polite" aria-atomic="true">
              {receiptMessage && <p id="receipt-result" ref={receiptStatus} tabIndex={-1} className={styles.receiptResult}><span>{receiptMessage}</span></p>}
            </div>
            {restriction}
            {stoppedBuild && <section id="build-stopped" className={styles.restriction} role="status" aria-labelledby="build-stopped-heading">
              <CircleAlert size={19} aria-hidden="true" />
              <div className={styles.heldRequest}>
                <h2 id="build-stopped-heading">{stoppedBuild.status?.status === "cancelled" ? "Build cancelled" : "Build failed"}</h2>
                <p>This request used your approval. Don’t buy another pack or submit again. Review usage and holds in <strong>Credits &amp; account</strong>, then contact your agency with the app reference and approximate time.</p>
                <p>App reference <code>{stoppedBuild.id}</code></p>
                <div className={styles.limitActions}>
                  <button type="button" className={styles.refreshLimits} disabled={busy} onClick={showAccount}>
                    <Coins size={14} aria-hidden="true" /> Review credits
                  </button>
                  <a href="/help#build-stopped-help" {...helpProps}>Get help <ArrowUpRight size={13} aria-hidden="true" /></a>
                  <button type="button" className={styles.refreshLimits} disabled={busy} onClick={() => void openApp(stoppedBuild)}>
                    <RefreshCw size={14} aria-hidden="true" /> Check build status
                  </button>
                </div>
              </div>
            </section>}
            {(!stoppedBuild || restoredPilot) && pilotNotice}
            {firstApp && (!linkedQuiz || showCredits) && !setupHeld && !quizOnly && !restoredPilot && !restricted && !workspace.credential?.expired && <div className={styles.onboardingRail}><OnboardingProgress step={!workspace.provisioned ? 1 : funding === "ready" && pilotBuildAllowed ? 3 : 2} demo={demo} /></div>}
            {workspace.provisioned && workspace.credential?.expired ? <div className={styles.onboarding}>
              <span className={styles.cardIcon}><ShieldCheck size={24}/></span>
              <h1>Renew workspace access</h1>
              <p>Your access expired on {new Date(workspace.credential.expiresAt!).toLocaleDateString()}. Verify your original account to reconnect for up to 30 days. Your saved apps and credits stay here. Renewal is free.</p>
              <div className={styles.verifiedAccount}><ShieldCheck size={16}/><span>Original account<strong>{workspace.user.email}</strong></span></div>
              {!actionsOnHold && (workspace.credential.verifiedForRenewal
                ? <button className={styles.primaryButton} onClick={()=>void renew()} disabled={busy}>{action==="renew" ? "Renewing…" : "Confirm renewal"}</button>
                : <a className={styles.primaryButton} href={`/api/customer/login?return=renew${unverifiedReturn ? "&purchase_id=" + returnHint : ""}`}>Verify your account <ArrowRight size={16}/></a>)}
              <small>Need help? <a href="/help">Contact support</a> with account reference {workspace.user.id}.</small>
            </div> : !workspace.provisioned && unverifiedReturn ? <div className={styles.accountPage}>{returnWarning}</div>
              : setupHeld ? <div className={styles.onboarding} data-setup={missingOnRestore ? "restored" : "held"} role="region" aria-labelledby="setup-heading">
              <span className={styles.cardIcon}><ShieldCheck size={24} /></span>
              <h1 id="setup-heading">{missingOnRestore ? "Check your original workspace" :
                workspace.setupStatus === "pending" ? "Checking workspace setup" :
                workspace.setupStatus === "failed" ? "Workspace setup needs support" : "Workspace setup needs review"}</h1>
              <p>{missingOnRestore ? "This backup has no workspace for your account. It may have been saved before setup. Share the account reference below privately with your agency so they can check your original account." :
                workspace.setupStatus === "pending" ? "Your request may still be processing. Wait a moment, then check its status here." :
                workspace.setupStatus === "failed" ? "We couldn’t finish setup. Send your account reference privately to your agency through Help. Keep this account and check back after they reply." :
                "Ask your administrator to locate your original workspace. Send them the account reference below, then check here once they confirm access."}</p>
              <SetupAccount key={workspace.user.id} id={workspace.user.id}/>
              <div className={styles.setupActions}>
                {workspace.setupStatus === "failed" && <a className={styles.primaryButton} href="/help#setup-support">Contact support <ArrowRight size={16} aria-hidden/></a>}
                <button className={workspace.setupStatus === "failed" ? styles.secondaryButton : styles.primaryButton} disabled={busy} onClick={()=>void load()}><RefreshCw size={16}/> Check workspace status</button>
              </div>
              <small>{missingOnRestore ? "Checking status won’t create a workspace. Keep this account and don’t pay again." :
                workspace.setupStatus === "failed" ? "Checking status won’t restart setup or buy credits." : <>Keep using this account. Setup never purchases credits. <a href="/help">Contact support</a></>}</small>
            </div>
              : !workspace.provisioned ? <div className={styles.onboarding} data-setup={demo ? undefined : "new"}>
              <span className={styles.cardIcon}><Folder size={24} /></span><span className={styles.eyebrow}>YOUR ACCOUNT IS READY</span>
              <h1>Create your app workspace.</h1>
              <p id="workspace-setup-notice">
                {supervised && !restoredPilot && !actionsOnHold && <span className={styles.referenceCheck}>
                  Choose <strong>Copy reference</strong> and share it privately with your agency. Once they confirm it matches, choose <strong>Create workspace</strong>.
                </span>}
                {demo ? "Return here to manage your apps, build conversations and credits." :
                  "Creating a workspace sends Overskill your verified email, a workspace name based on your profile name and a stable creator ID."}
              </p>
              {demo ? <div className={styles.verifiedAccount}><ShieldCheck size={16} /><span>Fictional demo account<strong>{workspace.user.email}</strong></span></div>
                : <SetupAccount key={workspace.user.id} id={workspace.user.id} email={workspace.user.email}/>}
              <button className={styles.primaryButton} onClick={() => void provision()} aria-describedby="workspace-setup-notice workspace-setup-credits" disabled={busy || actionsOnHold}>{action === "provision" ? <Loader2 size={17} className={styles.spinner} /> : <Plus size={17} />} {action === "provision" ? "Creating workspace…" : `Create ${demo ? "demo " : ""}workspace`}</button>
              <small id="workspace-setup-credits">{demo ? "This creates local demo data with simulated credits only." : "New live workspaces start with 0 credits. Creating a workspace does not buy a pack."}</small>
            </div> : showCredits && !activeApp ? <div className={styles.accountPage}>
              {workspace.credential?.expiresAt && <p className={styles.pageDescription}>Workspace access expires {new Date(workspace.credential.expiresAt).toLocaleDateString()}. <a href="/help" {...helpProps}>How to renew</a></p>}
              <span className={styles.eyebrow}>{onboarding ? "YOUR WORKSPACE IS READY" : "YOUR WORKSPACE"}</span>
              <h1>{accountHeading}</h1>
              {unverifiedReturn ? returnWarning : <p className={styles.pageDescription}>{
                needsPaymentCheck ? <>{purchaseHeading}. {resumedOrder && !checkingReturnedOrder && !purchaseReadUnavailable ? "Already paid or unsure? Don’t pay again." : "Don’t pay again."} <a className={styles.billingHelp} href="#purchase-heading">Review purchase</a></>
                : emptyRestoredHistory ? "Your balance comes from the current workspace. Purchase records come from the backup."
                : restoredPilot ? "Check your balance and any existing receipts here. Your credits stay with this workspace."
                : quizOnly ? "Your quiz is free. Open Your apps to try a template or resume a saved quiz."
                : supervised ? "Credits belong to this workspace. Your administrator approves each pilot step separately."
                : onboarding ? funding === "ready"
                ? demo ? "Your demo balance is simulated. No purchase is needed." : generationCostNotice
                : funding === "negative" ? "Check your recent activity and payment history. Your workspace is saved."
                : funding === "empty" && addQuizLink ? "You can save changes and try each answer with zero credits. Choose a pack when you’re ready to build the app."
                : funding === "empty" ? "Choose an existing Overskill pack for this workspace. Wait for payment confirmation and an available balance before starting a build."
                : funding === "reserved" ? "Credits are reserved for work already in progress. Refresh after it finishes to see what remains available."
                : splitBalance ? "We couldn’t verify how many credits are available after holds. Refresh your balance before starting a build."
                : "Your balance is not available yet. We’ll keep your workspace here while you refresh its status." : "Credits for the apps you build here. Everything stays with your workspace."}</p>}
              {savedQuiz}
              {!quiz && onboarding && (funding === "empty" || !pilotBuildAllowed) && !uncertainWrite && !reviewRequired &&
                (templates.length && templateCheck !== "failed"
                  ? <button className={styles.continueBuilding} ref={templateTarget} onClick={() => {
                      dashboard();
                      requestAnimationFrame(() => document.getElementById("campaign-library-heading")?.focus());
                    }} disabled={busy}>{supervised ? "Try a template" : "Try a template before buying"} <ArrowRight size={15} /></button>
                  : templateRefresh)}
              {funding === "negative" && !unverifiedReturn && !demo && <div className={styles.balanceReview} role="status">
                <strong>Your workspace balance is below zero.</strong>
                <p>{supervised ? "Builds are paused. Contact support to review any unexpected charges." : "Builds and edits are paused. Check unexpected charges with support before buying another pack."}</p>
                <a href="/help#negative-balance" {...helpProps}>Review billing help</a>
              </div>}
              {returnApp && !unverifiedReturn ? (
                <button type="button" className={styles.returnApp} onClick={() => void openApp(returnApp)} disabled={busy}>
                  <ArrowLeft size={16} aria-hidden="true" />
                  <span>Return to {returnApp.name}</span>
                </button>
              ) : !guideBuyer && !limitsLoading && funding === "ready" && !unverifiedReturn && (!firstApp || canGenerate) && (
                <button className={styles.continueBuilding} onClick={dashboard} disabled={busy}>
                  {firstApp ? "Build your first app" : "Back to your apps"}<ArrowRight size={16} />
                </button>
              )}
              <p className={styles.pageDescription}>Account reference <code style={{overflowWrap:"anywhere"}}>{workspace.user.id}</code></p><div className={styles.accountGrid}><section className={styles.accountDetails} aria-label="Workspace credits" aria-describedby={guideBuyer ? "balance-next-step" : undefined} ref={balancePanel} tabIndex={-1}>
                {firstApp ? <div id="first-app-balance">
                  <h2 className={styles.creditSummaryTitle}>{demo ? "Simulated demo balance" : splitBalance ? "Available after holds" : "Your workspace balance"}</h2>
                  <div className={styles.creditSummaryBalance} aria-live="polite">{balanceValue}</div>
                  {breakdown && <p className={styles.creditSummaryNote}>{breakdown}</p>}
                  {balanceStep || <p className={styles.creditSummaryNote}>{demo ? "Demo credits have no cash value and cannot fund live builds."
                    : funding === "reserved" ? "Your credits are on hold for work in progress. Refresh balance after the work finishes."
                    : splitBalance && funding === "ready" ? "Credits on hold are already excluded from the available amount."
                    : splitBalance ? "Open Usage and billing details to review pending holds and recent usage."
                    : supervised ? "A balance alone doesn’t authorize a build." : "Credits stay with this workspace and fund its builds and edits."}</p>}
                  {guideBuyer && funding === "ready" && canGenerate && <button className={styles.continueBuilding} onClick={dashboard} disabled={busy}>Build your first app<ArrowRight size={16} /></button>}
                  <button className={styles.creditRefresh} onClick={() => void refreshCredits()} disabled={busy || creditLoading}><RefreshCw size={13} className={creditLoading ? styles.spinner : undefined} />{creditLoading ? "Reading credits…" : "Refresh balance"}</button>
                  <details className={styles.creditDetails}><summary>Usage and billing details</summary><CreditAccountNotice account={account} loading={creditLoading} error={creditError} demo={demo} provisioned={workspace.provisioned} disabled={busy} onRefresh={() => void refreshCredits()} /></details>
                </div> : <CreditAccountNotice account={account} loading={creditLoading} error={creditError} demo={demo} provisioned={workspace.provisioned} disabled={busy} onRefresh={() => void refreshCredits()} />}
              </section><section className={styles.identityCard}><ShieldCheck size={22} /><h2>Your account</h2><dl><div><dt>Name</dt><dd>{workspace.user.name}</dd></div><div><dt>Email</dt><dd>{workspace.user.email}</dd></div><div><dt>Workspace</dt><dd>{demo ? "Isolated demo workspace" : "Your isolated app workspace"}</dd></div></dl><p>Apps and access are tied to this signed-in account.</p></section></div>
              {!unverifiedReturn && <>
              {emptyRestoredHistory && <section className={styles.purchaseCard} aria-labelledby="backup-purchase-heading">
                <div className={styles.purchaseHeading}><CircleAlert size={19} aria-hidden="true" />
                  <h2 id="backup-purchase-heading" aria-live="polite">No purchase record in this backup</h2>
                </div>
                <p>A payment could have happened later. Your balance alone can’t confirm it. <strong>Don’t pay again.</strong> If you paid, keep your confirmation and send your agency the account reference above and the approximate payment time privately.</p>
                <div className={styles.purchaseActions}>
                  <a className={styles.billingHelp} href="/help#restored-pilot" {...helpProps}>Get billing help <ArrowUpRight size={14} aria-hidden="true" /></a>
                </div>
              </section>}
              {!demo && hasOrderPanel && <div className={styles.purchaseCard}>
              <section aria-labelledby="purchase-heading">
                <div className={styles.purchaseHeading}>
                  <span className={styles.packIcon} aria-hidden="true">
                    {purchaseLoading ? <Loader2 size={20} className={styles.spinner}/> : purchaseReadUnavailable ? <CircleAlert size={21}/> :
                      purchase?.creditsGranted ? <Check size={21} className={styles.confirmedIcon}/> : <Coins size={21}/>}
                  </span>
                  <div><span className={styles.eyebrow}>LATEST CREDIT-PACK PURCHASE</span>
                    <h2 id="purchase-heading" tabIndex={-1} aria-live="polite">{purchaseHeading}</h2>
                  </div>
                </div>
                {purchaseReadUnavailable ? <p className={styles.purchaseStale}>
                  {purchase?.purchaseStatus && "Showing the last confirmed status. "}Don’t pay again. Choose <strong>Refresh purchase</strong> to check the original order. If you already paid, contact support.
                </p> : checkoutHeld ? <p>You can still refresh this receipt. Don’t use an earlier payment link. Check with your administrator before paying.</p>
                  : waitingForPayment ? <p>We haven’t received confirmation for this order yet. Don’t pay again. Choose <strong>Refresh purchase</strong> to check the same receipt. If you left checkout unfinished or you’re unsure, get billing help.</p>
                  : supervised && purchase?.checkoutState === "rejected" ? <p>{offerNotice || "Checkout was declined. Contact support with your request reference."}</p>
                  : <p>{purchase?.message || (purchaseUncertain ? supervised ? "Checking the original checkout. Don’t pay again." : "We are checking whether your checkout was created. Refresh this purchase before starting another one." : "Checking for an existing purchase before creating a checkout.")}</p>}
                {purchase && <dl className={styles.purchaseDetails}>
                  {purchase.credits != null && <div><dt>Original pack</dt><dd>{purchase.credits.toLocaleString()} credits</dd></div>}
                  {purchase.priceCents != null && <div><dt>Original price</dt><dd>{money({ priceCents: purchase.priceCents, currency: purchase.currency })}</dd></div>}
                  <div><dt>{purchaseReadUnavailable ? "Last confirmed payment status" : "Payment status"}</dt><dd>{paymentStatus(purchase.purchaseStatus)}</dd></div>
                  <div><dt>Requested (UTC)</dt><dd><time dateTime={purchase.createdAt}>{purchase.createdAt.slice(0,19).replace("T"," ")}</time></dd></div>
                  <div className={styles.receiptReference}><dt>{purchase.receiptId ? "Receipt reference" : "Request reference"}</dt><dd><code>{purchase.receiptId || purchase.id}</code></dd></div>
                </dl>}
                {purchaseError && <p className={styles.purchaseError} role="alert"><CircleAlert size={15}/>{purchaseError}</p>}
                {purchasePending && <p className={styles.purchaseFootnote}>{purchasePollPaused ? "Automatic status checks have paused. Refresh purchase to check again." : "Checking status for up to two minutes. A checkout return does not confirm payment or add credits."}</p>}
                <div className={styles.purchaseActions}>
                  {resumedOrder && purchaseRefresh}
                  {checkoutUrl && supervised && purchase && <SupervisedCheckout
                    key={JSON.stringify([purchase.id, purchase.receiptId, purchase.packId, purchase.credits, purchase.priceCents, resumedOrder])}
                    idea={prompt} hasEdits={editDrafts.size > 0} resumed={resumedOrder}
                    loading={purchaseLoading} onContinue={continueSupervisedCheckout} />}
                  {checkoutUrl && !supervised && <a className={resumedOrder ? styles.secondaryButton : styles.primaryButton} onClick={() => setNewOrderId(undefined)} href={purchaseLoading ? undefined : checkoutUrl} aria-disabled={purchaseLoading} target="_blank" rel="noopener noreferrer">Continue on Whop <ArrowUpRight size={15}/></a>}
                  {(purchase?.creditsGranted || reversed) && !purchaseWriting && !purchaseReadUnavailable &&
                    <button type="button" className={styles.secondaryButton} onClick={() => {
                      balancePanel.current?.focus({preventScroll:true});
                      balancePanel.current?.scrollIntoView({block:"start"});
                    }}>View balance</button>}
                  {!resumedOrder && purchaseRefresh}
                  {(!buildSupport || needsPaymentCheck) && <a className={styles.billingHelp} href={needsPaymentCheck ? "/help#payment-pending" : "/help"} {...helpProps}>Get billing help <ArrowUpRight size={14}/></a>}
                </div>
                {purchase && !purchaseWriting && <BillingSupport key={workspace.user.id + purchase.id + purchase.receiptId}
                  accountId={workspace.user.id} order={purchase}/>}
              </section>
              {purchase && !purchaseWriting && <PreviousPurchases key={workspace.user.id + purchase.id}
                accountId={workspace.user.id} read={readActivity} refreshBalance={refreshCredits} price={money}/>}
              </div>}
              </>}
              <section id="workspace-limits" tabIndex={-1} className={styles.limits} aria-labelledby="limits-heading">
                <div className={styles.limitsHeader}><h2 id="limits-heading">Workspace limits</h2>{refreshButton}</div>
                {limits && !limitsError ? <>
                  <div className={styles.limitGrid} aria-live="polite" aria-busy={limitsLoading}>
                    <LimitCount label="Saved apps" count={limits.apps} maximum={limits.appLimit} />
                    <LimitCount label="Build requests today" count={limits.builds} maximum={limits.dailyLimit} />
                  </div>
                  {restoredPilot ? <p>These counts come from the backup. Remaining capacity cannot reopen builds here.</p>
                    : buildSupport ? <p>Even if today’s count is zero, your pilot build request has been used. The daily reset won’t restore it.</p>
                    : supervised ? <p>The pilot permits one initial build. Any follow-up needs separate approval. A request limit does not cap the cost.</p>
                    : <p>New builds and edits each count once. Your daily count resets <time dateTime={limits.resetsAt}>{resetLabel(limits.resetsAt)}</time>.</p>}
                  <p>Unconfirmed requests still count. These limits are separate from your credits.</p>
                  <BuildActivity key={workspace.user.id + limits.resetsAt + limits.builds} read={readActivity} />
                </> : <p>Refresh to check your latest limits.</p>}
              </section>
              {!restoredPilot && !unverifiedReturn && showPackOffers && !actionsOnHold && !pilotOrderStarted && (!supervised || !!packsError || !!packs?.packs.length) && <>
              <div className={styles.sectionHeading} id="credit-packs"><div><h2>Credit packs</h2><p>{supervised
                ? supervised.checkout === "one" && packs?.checkoutAvailable ? "Review the approved pack and total before continuing to Whop." : "Review current prices here. Wait for approval before buying."
                : packs?.simulated ? "This demo uses a simulated balance. No purchase is needed." : funding === "negative" ? "New credits apply to this workspace’s existing balance. Check your available credits before building." : "One-time packs from Overskill. Choose the amount that fits your next build."}</p></div><button className={styles.iconButton} aria-label="Refresh credit packs" onClick={() => void refreshPacks()} disabled={busy}><RefreshCw size={16} /></button></div>
              {offerNotice && <p className={styles.reviewNote} role="status">{offerNotice}</p>}
              {packsError && <ErrorNotice message={packsError} onRefresh={() => void refreshPacks()} />}
              {packs && <div className={styles.packGrid}>{packs.packs.map(pack => <article className={styles.packCard} key={pack.id}><span className={styles.packIcon}><Coins size={20} /></span><h3>{pack.name}</h3>{supervised && <small style={{overflowWrap:"anywhere"}}>Pack ID {pack.id}</small>}<strong>{pack.credits.toLocaleString()} <small>credits</small></strong><p>{pack.description || "Credits for building and editing apps."}</p>{!demo && !packs.simulated && <div className={styles.packPrice}>{money(pack)}</div>}<button className={canBuyPack ? styles.primaryButton : styles.secondaryButton} onClick={() => void buyPack(pack)} disabled={!canBuyPack}>{demo || packs.simulated ? "Demo · no purchase" : supervised && (supervised.checkout !== "one" || !packs.checkoutAvailable) ? "Checkout closed" : !packs.checkoutAvailable ? "Checkout not connected" : "Buy existing pack"}</button></article>)}</div>}
              {packs?.packs.length === 0 && <div className={styles.emptyPacks}><Coins size={25} /><div><h3>{packs.simulated ? "Try the builder with demo credits." : "No packs are available to this workspace yet."}</h3><p>{packs.simulated ? "The live builder will display the existing Overskill catalog here. Demo credits have no cash value." : "Refresh later to check the catalog. Your existing balance is shown above."}</p></div></div>}
              <div className={styles.billingNote}><CircleAlert size={17} /><p>{packs?.message || (supervised && !packs?.checkoutAvailable ? "Checkout requires your administrator’s approval." : packs?.checkoutAvailable && !demo && !packs.simulated ? "Review and pay on Whop. Credits become available when Overskill confirms the purchase and updates your workspace balance." : "Pack checkout is not connected in this reference installation. No purchase or automatic top-up can be started from this page.")}</p></div>
              </>}
            </div> : activeApp ? <div className={styles.editor}>
              <div className={styles.editorHeader}><button className={styles.backButton} onClick={dashboard} disabled={busy}><ArrowLeft size={16} /><span>Your apps</span></button><div className={styles.editorTitle}><h1>{activeApp.name}</h1><span className={styles.statusPill} data-working={isBuilding}>{isBuilding ? <Loader2 size={12} className={styles.spinner} /> : <Circle size={8} fill="currentColor" />} {activeApp.deployState === "published" && !publicationChecked ? appLoading ? "Checking publication" : "Check publication" : appStatus(activeApp)}</span></div><div className={styles.editorHeaderActions}><button className={styles.iconButton} aria-label="Refresh app" onClick={() => { setPollRevision(value => value + 1); void openApp(activeApp); }} disabled={busy || appLoading}><RefreshCw size={16} className={appLoading ? styles.spinner : undefined} /></button>{!supervised && <button className={styles.primaryButton} onClick={() => void publish()} disabled={busy || actionsOnHold || uncertainWrite || Boolean(reviewRequired) || appLoading || Boolean(pollError) || !activeApp.jobId || isBuilding || activeApp.status?.status !== "completed" || activeApp.deployState !== "idle"}>{action === "publish" ? <Loader2 size={16} className={styles.spinner} /> : <Rocket size={15} />}{action === "publish" ? "Requesting…" : activeApp.deployState === "demo" ? "Demo published" : activeApp.deployState === "published" ? publicationChecked ? "Published" : "Check publication" : activeApp.deployIssue ? "Check publication" : awaitingPublish ? "Publishing…" : demo ? "Publish demo" : "Publish"}</button>}</div></div>
              {pollError && !activeApp.deployIssue && <ErrorNotice message={pollError} onRefresh={() => { setPollRevision(value => value + 1); void openApp(activeApp); }} />}
              {activeApp.deployIssue && <div className={styles.publishNotice} data-public="true" data-held="true">
                <CircleAlert size={17} aria-hidden/>
                <span role="alert">{appLoading ? "Checking publication…" : pollError && trackedPublication
                  ? `We couldn’t refresh the status. ${activeApp.deployIssue}` : pollError || activeApp.deployIssue}</span>
                {trackedPublication && <a href={activeApp.publicationFailed ? "/help#publication-failed" : "/help#publication-unconfirmed"} {...helpProps}>Publication help <ArrowUpRight size={14} aria-hidden="true"/></a>}
                <button ref={linkAction} type="button" className={styles.copyPublic} disabled={busy || appLoading}
                  onClick={() => { focusLinkFor.current = activeApp.id; void openApp(activeApp); }}>
                  <RefreshCw size={15} aria-hidden/> {activeApp.publicationFailed ? "Check request again" : "Check link again"}
                </button>
              </div>}
              {!supervised && publicationChecked && (draftUpdate || stoppedEdit) && <div className={styles.publishNotice} data-draft="true" data-stopped={stoppedEdit || undefined}>
                {stoppedEdit ? <><CircleAlert size={17} aria-hidden="true" /><div role="status">
                  <h2>{activeApp.status?.status === "cancelled" ? "Edit cancelled" : "Edit failed"}</h2>
                  <p>Your previous version may still be live. Check it before sharing the link.</p>
                </div></> : <><Code2 size={16} aria-hidden="true" /><span role="status">{demo
                  ? "Unpublished changes. The demo link still shows the previous version."
                  : "Unpublished changes. Review this preview before publishing the update."}</span></>}
                {demo && <a href={`/api/workspace/apps/${encodeURIComponent(activeApp.id)}/preview?published=1`} target="_blank" rel="noreferrer">Previous demo<ArrowUpRight size={14} /></a>}
                {activeApp.jobId && <PreviousRelease key={JSON.stringify([workspace.user.id,activeApp.id,activeApp.jobId,activeApp.status?.status])}
                  stopped={stoppedEdit}
                  appId={activeApp.id} appName={activeApp.name} jobId={activeApp.jobId} demo={demo}
                  customerId={workspace.user.id} disabled={busy || uncertainWrite || isBuilding} request={request} />}
              </div>}
              {showPublish && <div className={styles.publishNotice} data-approval="true" id="publication-review"
                role="group" aria-label="Publication review" tabIndex={-1}>
                <Globe2 size={16} aria-hidden="true" />
                <span role="status">{!pilotPublish ? "Checking your publishing access…" : !review
                  ? "Choose View private draft to check the approved version before publishing."
                  : !review.cutoff ? "We can’t confirm the deadline. Reload the preview. If it’s still missing, contact your agency."
                  : !canSubmit ? "The deadline to publish this version passed. Ask your agency for a new review. Your draft is saved."
                  : <><strong>Request publication by <time dateTime={review.cutoff.submitBy}>
                    {new Date(review.cutoff.submitBy).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit",timeZoneName:"short"})}
                  </time></strong><br/><span>Check each result and link before you publish.</span></>}</span>
                <button type="button" className={styles.primaryButton}
                  onMouseDown={event => {
                    // Returning from the preview refreshes access. Let the click reach
                    // confirmation first. Keyboard focus stays on the button during rechecks.
                    if (event.button === 0 && document.hasFocus() && document.activeElement instanceof HTMLIFrameElement) {
                      event.preventDefault();
                    }
                  }}
                  aria-disabled={!pilotPublish || undefined}
                  onClick={event => {
                    if (!pilotPublish) return;
                    void publish();
                    if (document.activeElement instanceof HTMLIFrameElement) event.currentTarget.focus({ preventScroll: true });
                  }}
                  disabled={!canSubmit || busy || actionsOnHold || uncertainWrite || !!reviewRequired || !publicationChecked || isBuilding}>
                  {action === "publish" ? "Requesting…" : "Publish publicly"}
                </button>
              </div>}
              {publicationChecked && (publishedUrl || awaitingPublish) && <div className={styles.publishNotice} data-public={publicLink ? "true" : undefined} key={publishedUrl ? "confirmed" : "pending"}>
                {publishedUrl ? <Check size={16} aria-hidden="true" /> : <Loader2 size={16} aria-hidden="true" className={styles.spinner} />}
                <span role="status">{activeApp.deployState === "demo" ? "Demo publishing complete. This is a local preview, not a public website." : activeApp.deployState === "published" ? "Your app is published." : "Publishing was requested. Refresh to check its status."}</span>
                {demo && publishedUrl && <a href={publishedUrl} target="_blank" rel="noreferrer">Open demo<ArrowUpRight size={14} /></a>}
                {publicLink && activeApp.jobId && activeApp.publicationRef && <PublicLink key={activeApp.publicationRef}
                  id={activeApp.id} jobId={activeApp.jobId} customerId={workspace.user.id} url={publicLink} release={activeApp.publicationRef}
                  disabled={busy || uncertainWrite} onError={hidePublicLink} actionRef={linkAction} />}
                {!supervised && publishedUrl && (activeApp.deployState === "demo" || activeApp.deployState === "published") && <AppDomains
                  key={workspace.user.id + ":" + activeApp.id} appId={activeApp.id} appName={activeApp.name}
                  customerId={workspace.user.id} disabled={busy || actionsOnHold || uncertainWrite || appLoading || isBuilding || activeAttention} request={request}
                />}
              </div>}
              <div className={styles.editorGrid}><section className={styles.conversation}>
                {activeApp.campaign && <div className={styles.savedCampaign}>
                  <div><span>Template v{activeApp.campaign.version} · {activeApp.campaign.title}</span><strong>{activeApp.campaign.business}</strong></div>
                  {(!supervised || pilotEdit) && <>
                    {editQuizButton(activeApp.campaign)}
                    <p>{demo ? "Use Edit campaign to update this preview. Chat edits are simulated." : pilotEdit ? "Use Edit campaign to change the saved quiz and links. You can use your one edit here or in chat." : "Check the generated app and destination before publishing."}</p>
                  </>}
                  {(!supervised || pilotEdit) && activeApp.status?.status === "completed" && <>
                    {newerQuiz && <section className={styles.quizOffer}>
                      <strong>Agency update · v{newerQuiz.version}</strong>
                      <p><bdi>{newerQuiz.headline}</bdi></p>
                      {editQuizButton(newerQuiz, true)}
                    </section>}
                    {templateRefresh}
                  </>}
                  {publicationChecked && activeApp.status?.status === "completed" &&
                    (staleLinkJob && activeApp.jobId === staleLinkJob ? <div>
                      <p role="status">The quiz changed. Refresh this app before checking links again.</p>
                      <button type="button" className={styles.secondaryButton} disabled={busy || appLoading}
                        onClick={() => void openApp(activeApp)}>Refresh quiz links</button>
                    </div> : <CampaignReview key={JSON.stringify([workspace.user.id, workspace.mode, activeApp.id, activeApp.jobId,
                      activeApp.campaign, quizRelease, checkableQuiz])}
                      copy={activeApp.campaign} demo={demo} preview={!!(checkableQuiz && (draftJob || safePreviewUrl(previewUrl)))}
                      published={!!(checkableQuiz && quizRelease)} older={!!draftUpdate} />)}
                </div>}
                <div className={styles.conversationHeading}><MessageSquare size={16} /><h2>Build conversation</h2><span>{demo ? "SIMULATED" : brand.assistant}</span></div>
                <div className={styles.messages} aria-busy={isBuilding || action === "generate"}>
                  {activeApp.messages.length ? activeApp.messages.map(message => <Message assistant={brand.assistant} key={message.id} message={message} busy={isBuilding} />) : <div className={styles.userMessage}><span>YOU</span><p>{activeApp.prompt}</p></div>}
                  {isBuilding && <div className={styles.buildProgress} role="status"><Loader2 size={16} className={styles.spinner} /><span>{activeApp.status?.message || "Your app is taking shape…"}</span></div>}
                </div>
                {demo && activeApp.tracker && !restricted && <TrackerActions key={activeApp.jobId} prompt={activeApp.prompt}
                  disabled={busy || isBuilding || appLoading} drafting={!!editPrompt} onEdit={() => {
                    setEditPrompt(activeApp.prompt);
                    document.getElementById("edit-prompt")?.focus();
                  }} />}
                {suggestion && <button className={styles.demoEdit} type="button" aria-label="Try example edit"
                  disabled={!!editPrompt || busy || isBuilding || appLoading} onClick={()=>{
                    setEditPrompt(suggestion.edit);
                    document.getElementById("edit-prompt")?.focus();
                  }}><Sparkles size={14}/> Try example edit · {suggestion.edit}</button>}
                {supervised && !pilotEdit ? <div className={styles.inlineNote}>{publishedUrl ? "Published" : activeApp.publicationFailed ? "Sharing on hold" : activeApp.deployIssue ? "Link unconfirmed" : awaitingPublish ? "Publishing" : stoppedBuild ? "Draft unavailable" : "Preview only"} · Powered by Overskill</div> : <form className={styles.editComposer} onSubmit={generate}>
                  <label htmlFor="edit-prompt">What would you like to change?</label>
                  {editDraft && !appLoading && editDraft.jobId !== activeApp.jobId &&
                    <p role="status" className={styles.reviewNote}>This app changed since you started typing. Review the latest preview before sending your edit.</p>}
                  <textarea id="edit-prompt" value={editPrompt} onChange={event => setEditPrompt(event.target.value)}
                    placeholder={activeApp.tracker ? "Choose Edit tracker to load all the steps…" : activeApp.campaign ? demo ? "Try a simulated chat edit…" : "Make the quiz answers easier to read on a phone…" : "Make the heading larger and the header green…"}
                    maxLength={10000} rows={activeApp.tracker && editPrompt ? 7 : 3} disabled={busy || isBuilding || appLoading} />
                  {!demo && <p id="edit-cost" className={styles.inlineNote}>{generationCostNotice}</p>}
                  <div><span>{demo ? "Simulated edit" : "Powered by Overskill"}</span>
                    <button aria-label="Send app changes" aria-describedby={demo ? undefined : creditBlock ? "credit-block edit-cost" : "edit-cost"} type="submit" disabled={!editPrompt.trim() || !canEdit}>{action === "generate" ? <Loader2 size={17} className={styles.spinner} /> : <ArrowUp size={17} />}</button>
                  </div>
                </form>}
                {creditReminder}
                {!supervised && !canGenerate && !uncertainWrite && !reviewRequired && !restricted && !creditLoading && <div className={styles.inlineNote}><FundingNextStep funding={funding} showPackOffers={showPackOffers} disabled={busy} onAccount={showAccount} onRefresh={() => void refreshCredits()} /></div>}
              </section>
              <div className={styles.preview}>
                {noPreview && !stoppedBuild ? <div className={styles.draftWaiting} role="status">
                  <CircleAlert size={23} aria-hidden="true" />
                  <p>{stoppedEdit ? "This edit didn’t produce a new preview." : "This request didn’t produce a preview."}</p>
                </div> : !privateDraft ? <PreviewPanel key={activeApp.jobId} url={previewUrl} busy={isBuilding || action === "generate"} demo={demo} /> :
                  draftJob ? <PrivateDraft key={JSON.stringify([workspace.user.id, activeApp.id, draftJob])}
                    publication={showPublish && review ? !review.cutoff ? "unknown" : canSubmit ? "open" : "closed" : undefined}
                    appId={activeApp.id} jobId={draftJob} customerId={workspace.user.id} request={request} onReview={setServedReview}/> :
                    <div className={styles.draftWaiting} role="status">
                      <ShieldCheck size={23} aria-hidden="true"/>
                      <p>{stoppedBuild ? "There’s no private preview available for this request." :
                        activeApp.publicationFailed ? "There’s no confirmed link for this version. Checking the request won’t publish it again." :
                        activeApp.deployIssue ? "You can check the link without publishing again." :
                        reviewOnHold ? "Choose Refresh state above to check the saved version." :
                        isBuilding || action === "generate" ? "Your private draft will be available when this build finishes." :
                        awaitingPublish || action === "publish" ? "Checking publication…" :
                        appLoading || busy ? "Checking the latest version…" : "Refresh the app to check whether your draft is ready."}</p>
                    </div>}
              </div></div>
            </div> : <div className={styles.dashboard}>
              {linkedQuiz}
              {quizUpdates.length > 0 && <section className={`${styles.savedQuiz} ${styles.agencyUpdates}`} aria-label="Agency updates">
                <div>
                  <strong>{quizUpdates.length === 1 ? "Your agency updated a template you use" : "Your agency has updates for " + quizUpdates.length + " quizzes"}</strong>
                  <p>Open your quiz and choose <strong>Review template update</strong>. Reviewing is free. {supervised
                    ? "Applying changes uses your approved edit and credits. Publishing needs separate approval."
                    : "Visitors won’t see changes until you publish."}</p>
                </div>
                <div className={styles.existingQuizzes}>
                  {quizUpdates.map(({ app, copy, newer }) => openQuizButton(app, copy, newer.version))}
                </div>
              </section>}
              {firstApp && canGenerate && <div className={styles.readyNotice}><Check size={17} /><span>{demo ? "Your simulated demo credits are ready. No purchase needed." : "Your workspace has credits. Overskill checks the balance again when you submit."}</span></div>}
              {pilotBuildUsed ? <><h1 className={styles.visuallyHidden}>Your workspace</h1>{savedApps}</> : <>
              {restoredPilot ? <>
                <div className={styles.welcome}>
                  <span className={styles.eyebrow}>YOUR WORKSPACE</span>
                  <h1>{savedQuiz ? "Review your saved quiz" : "No saved apps in this backup"}</h1>
                  {!savedQuiz && <p>If you expected to see an app, ask your agency to check the original workspace.</p>}
                </div>
                {!linkedSave && savedQuiz}
              </> : quizOnly && firstApp ? <>
                <div className={styles.welcome}>
                  <span className={styles.eyebrow}>YOUR WORKSPACE</span>
                  <h1>{savedQuiz ? "Continue your quiz" : "Try a shared quiz"}</h1>
                  {!savedQuiz && <p>{!canManageQuiz ? "Check your workspace access before starting."
                    : templates.length ? "Pick a template, change the question and try each answer. Use fictional details."
                    : "Ask your agency to share a quiz, then refresh templates."}</p>}
                </div>
                {!linkedSave && savedQuiz}
              </> : <>
              {restricted ? <>
                <h1 className={styles.visuallyHidden}>Your workspace</h1>
                {!firstApp && savedApps}
                <div className={styles.draftHeading}><h2>Draft a new idea</h2><p>Keep this tab open. Unsent prompts aren’t saved.</p></div>
              </> : supervised && savedQuiz && canGenerate ? <div className={styles.welcome}>
                <h1>{quiz?.title ? "Continue your quiz" : "Choose your first build"}</h1>
                <p>You have one approved build. If you use it for a new prompt or a fresh template, you won’t be able to resume your saved quiz.</p>
              </div> : addQuizLink ? <div className={styles.welcome}>
                <span className={styles.eyebrow}>YOUR WORKSPACE</span>
                <h1>Continue your quiz</h1>
                <p>You can also start a new app below.</p>
              </div> : <div className={styles.welcome}><span className={styles.eyebrow}>{firstApp ? "BUILD YOUR FIRST APP" : "YOUR IDEAS START HERE"}</span><h1>What will you build, {customerName}?</h1><p>Describe it. Shape it. Make it yours.</p></div>}
              {!linkedSave && savedQuiz}
              {trackers.length > 0 && <TrackerLibrary key={customerId} items={trackers}
                disabled={busy || uncertainWrite || Boolean(reviewRequired) || refreshingTemplates || templateCheck === "failed"}
                onUse={({id, version}, text) => {
                  if (prompt.trim() && prompt !== text && !window.confirm("Replace your unsent app description with these steps?")) return false;
                  setNewDraft({text, tracker:{id,version}});
                  setError("");
                  requestAnimationFrame(() => promptRef.current?.focus());
                  return true;
                }} />}
              <form className={styles.newComposer} onSubmit={generate}>
                {demo && trackerSource && <div className={styles.trackerDraft}>
                  <span role="status">{trackerStale ? "This version is no longer shared. Save your wording before clearing it or choosing a new version."
                    : templateCheck === "failed" ? "Refresh templates to check this version."
                    : `Agency tracker · Version ${trackerSource.version}. Review your steps before building your copy.`}</span>
                  <button type="button" disabled={busy} onClick={() => {
                    if (prompt.trim() && !window.confirm("Clear this unsent tracker and your changes?")) return;
                    setNewDraft({text:""}); setError(""); promptRef.current?.focus();
                  }}>Clear tracker</button>
                </div>}
                <label className={styles.visuallyHidden} htmlFor="new-app-prompt">Describe your new app</label>
                <textarea ref={promptRef} id="new-app-prompt" value={prompt} onChange={event => {
                  const text = event.target.value;
                  setNewDraft(previous => text ? {...previous,text} : {text:""});
                }} placeholder="An app for my business that…" rows={demo && prompt.startsWith(trackerStart) ? 7 : 3} maxLength={10000} disabled={busy} />
                {demo && prompt.startsWith(trackerStart) && <p className={styles.inlineNote}>Use fictional names. Keep the first line, Client and Title. Add 2–6 different steps, each starting with a dash and a space. This demo turns your wording into a checklist without AI.</p>}
                {!demo && <p id="build-cost" className={styles.inlineNote}>{generationCostNotice}</p>}
                <div className={styles.composerFooter}><span><Sparkles size={14} />{demo ? "Local demo · simulated generation" : "Powered by Overskill"}</span>
                  <button className={styles.primaryButton} type="submit" aria-describedby={demo ? undefined : creditBlock ? "credit-block build-cost" : "build-cost"} disabled={!prompt.trim() || busy || !canGenerate || (!!trackerSource && (trackerStale || refreshingTemplates || templateCheck === "failed"))}>{action === "generate" ? <Loader2 size={16} className={styles.spinner} /> : <ArrowUp size={16} />}{action === "generate" ? "Starting…" : "Build app"}</button>
                </div>
              </form>
              {creditReminder}
              {!supervised && !canGenerate && !uncertainWrite && !reviewRequired && !restricted && <div className={styles.inlineNote}>{creditLoading ? "Checking your workspace credits…" : <FundingNextStep funding={funding} showPackOffers={showPackOffers} disabled={busy} onAccount={showAccount} onRefresh={() => void refreshCredits()} />}</div>}
              {!restricted && <div className={styles.ideas}>{suggestions.map(idea => <button key={idea.title} onClick={() => { setNewDraft({text:idea.prompt}); promptRef.current?.focus(); }} disabled={busy || customPrompt}><idea.icon size={14} />{idea.title}<Plus size={13} /></button>)}</div>}
              </>}
              {(!restricted || (canManageQuiz && !quiz)) && <CampaignLibrary demo={demo} quizOnly={quizOnly}
                showWaitingExample={Boolean(quizOnly && canManageQuiz && firstApp && !quiz && !quizLink && !campaign &&
                  !limitsLoading && !error && !templates.length && (templateCheck === "idle" || templateCheck === "done"))}
                templates={templates} refresh={templateRefresh} onSelect={personalize}
                disabled={busy || uncertainWrite || Boolean(reviewRequired) || refreshingTemplates || templateCheck === "failed"} />}
              {!restricted && !restoredPilot && !(quizOnly && firstApp) && savedApps}
              </>}
              <footer className={styles.workspaceFooter}><span>POWERED BY OVERSKILL</span><a href="/help" {...helpProps}>Get help with {brand.name} <ArrowUpRight size={13} /></a></footer>
            </div>}
          </section>
          {campaign && !workspace.credential?.expired && <CampaignEditor key={campaign.expectedJobId ?? campaign.saved?.revision ?? "new"}
            adopting={campaign.adopting} comparison={campaign.comparison} quizOnly={quizOnly} privatePreview={privateDraft} template={campaign} copy={activeApp?.campaign} defaultColor={brand.color} demo={demo} supervised={restoredPilot ? "restored" : supervised?.build}
            saved={campaign.saved?.campaign} saving={action === "save"}
            updating={campaign.saved?.update} previousQuestion={campaign.saved?.previousQuestion} previousButton={campaign.saved?.previousButton}
            previousLinks={campaign.saved?.previousLinks}
            onSave={canSaveQuiz ? details => void quizAction("save", details) : undefined}
            approval={quizApproval}
            busy={busy} canGenerate={activeApp ? canEdit : canGenerate} onSubmit={generate}
            error={error || (builderHeld ? "This builder is read-only. Close this form to refresh access."
              : quizApproval && limitsError ? ""
              : restricted && canSaveQuiz ? dailyFull ? "Daily build limit reached. You can still save your quiz for free."
                : "App limit reached. You can still save your quiz for free."
              : restricted ? "Close this form to check your workspace limits before sending another request." : "")}
            stale={!!campaignStale || uncertainWrite || !!(campaign.adopting &&
              (activeApp?.jobId !== campaign.expectedJobId || activeApp?.id !== campaign.appId ||
               newerQuiz?.version !== campaign.version || newerQuiz.id !== campaign.id))}
            funding={restricted || reviewRequired ? undefined : funding} onRefreshCredits={() => { setError(""); void refreshCredits(); }}
            onDismiss={() => { setCampaign(null); if (!uncertainWrite) setError(""); }}
            onRefresh={() => void refreshQuiz()} />}
        </div>
      </>}
  </main>;
}

// A different tab or template may have used the attempt. Offer only the
// local composer text. Never reconstruct the request from a receipt.
function KeepAppIdea({ idea }: { idea: string }) {
  const [visible, setVisible] = useState(false);
  const [notice, setNotice] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  function selectText() {
    field.current?.focus();
    field.current?.select();
  }
  useLayoutEffect(() => { if (visible) selectText(); }, [visible]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(idea);
      setNotice("App idea copied. Paste it somewhere private.");
    } catch {
      setNotice("Automatic copy is unavailable. Copy the selected text manually.");
      if (visible) selectText();
      else setVisible(true);
    }
  }
  return <div className={styles.keepIdea}>
    <strong>Keep your app idea</strong>
    <p id="idea-help">This text is only in this tab. Copy it before reloading, leaving or signing out.</p>
    <div className={styles.limitActions}>
      <button type="button" className={styles.secondaryButton} onClick={copy}>
        <Copy size={14} aria-hidden />Copy app idea
      </button>
      <button type="button" className={styles.refreshLimits} aria-expanded={visible}
        onClick={() => { setNotice(""); setVisible(!visible); }}>{visible ? "Hide text" : "Show text"}</button>
    </div>
    {visible && <textarea ref={field} rows={4} readOnly autoComplete="off" spellCheck={false}
      aria-label="App idea in this tab" aria-describedby="idea-help" value={idea} />}
    <span role="status">{notice}</span>
  </div>;
}

function SupervisedCheckout({ idea, hasEdits, resumed, loading, onContinue }: {
  idea: string; hasEdits: boolean; resumed: boolean; loading: boolean; onContinue: () => Promise<void>;
}) {
  // The warning and acknowledgments live only on this view of this order.
  // Copy only the new idea, on request. Never add it to a receipt or URL.
  const hasIdea = Boolean(idea.trim());
  const hasText = hasIdea || hasEdits;
  const [copyNote, setCopyNote] = useState("");
  const [readyToLeave, setReadyToLeave] = useState(false);
  async function copyIdea() {
    try {
      await navigator.clipboard.writeText(idea);
      setCopyNote("App idea copied. Paste it somewhere private before continuing.");
    } catch {
      setCopyNote("Copy from Your apps instead.");
    }
  }
  return <>
    {hasText && <div className={styles.unsentCheckout}>
      <strong>Keep your unsent work</strong>
      <p id="checkout-text-notice">Whop opens in this tab. You’ll lose any unsent text.{hasEdits &&
        " In Your apps, copy any edits marked “Unsent edit” before leaving."}</p>
      {hasIdea && <>
        <button type="button" className={styles.secondaryButton} onClick={copyIdea}>
          <Copy size={14} aria-hidden/>Copy app idea
        </button>
        <span role="status">{copyNote}</span>
      </>}
      <label className={styles.paymentCheck}>
        <input type="checkbox" aria-describedby="checkout-text-notice" checked={readyToLeave}
          onChange={event => setReadyToLeave(event.target.checked)} />
        I’ve kept what I need. I’m ready to leave this tab.
      </label>
    </div>}
    <button className={resumed ? styles.secondaryButton : styles.primaryButton} type="button"
      disabled={loading || (hasText && !readyToLeave)} onClick={() => {
        setReadyToLeave(false);
        void onContinue();
      }}>Continue on Whop <ArrowUpRight size={15}/></button>
  </>;
}

function ErrorNotice({ message, onRefresh }: { message: string; onRefresh: () => void }) {
  return <div className={styles.error} role="alert"><CircleAlert size={17} /><span>{message}</span><button onClick={onRefresh}><RefreshCw size={13} />Refresh state</button></div>;
}

function TrackerLibrary({items, disabled, onUse}: {
  items: TrackerTemplate[]; disabled: boolean; onUse: (item: TrackerTemplate, text:string) => boolean;
}) {
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const key = (item: TrackerTemplate) => item.id + "/" + item.version;
  const current = items.find(item => selected === key(item));
  useEffect(() => {
    if (current) field.current?.focus();
    else if (selected) { setSelected(""); setName(""); }
  }, [selected, !!current]);
  const client = name.trim();
  const brief = current ? [trackerStart, "Client: " + client, "Title: " + current.title,
    ...current.steps.map(step => "- " + step)].join("\n") : "";
  const valid = !!client && !/^sample\s+client$/iu.test(client) && !!parseTracker(brief);
  return <section className={styles.trackerLibrary} aria-labelledby="tracker-library">
    <h2 id="tracker-library">Agency trackers</h2>
    <p>Make a checklist for your customers. Changes stay in your copy.</p>
    {items.map(item => {
      const open = current === item;
      return <article key={key(item)}>
        <div className={styles.trackerRow}>
          <div><h3>{item.title}</h3><span>{item.steps.length} steps · Version {item.version}</span></div>
          <button type="button" className={styles.secondaryButton} aria-expanded={open} disabled={disabled}
            onClick={() => { setName(""); setSelected(open ? "" : key(item)); }}>{open ? "Cancel" : "Use tracker"}</button>
        </div>
        {open && <form onSubmit={event => {
          event.preventDefault();
          if (!disabled && valid && onUse(item,brief)) { setName(""); setSelected(""); }
        }}>
          <ol>{item.steps.map(step => <li key={step}>{step}</li>)}</ol>
          <label htmlFor="tracker-name">Client name for tracker</label>
          <input id="tracker-name" ref={field} value={name} placeholder="Summit Roofing" autoComplete="off"
            disabled={disabled} aria-describedby="tracker-tip" aria-invalid={!!client && !valid}
            onChange={event => setName(event.target.value)} />
          <p id="tracker-tip">{client && !valid ? "Choose a different fictional name in plain text, up to " + (60-item.title.length) + " characters."
            : "Your customers will see this business name. Use a fictional one for the demo. You can edit the steps before building."}</p>
          <button className={styles.primaryButton} disabled={disabled || !valid}>Use in new app <ArrowRight size={15} aria-hidden="true"/></button>
        </form>}
      </article>;
    })}
  </section>;
}

function TrackerActions({ prompt, drafting, disabled, onEdit }: {
  prompt: string; drafting: boolean; disabled: boolean; onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const copy = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (open) {
      copy.current?.focus();
      copy.current?.select();
    }
  }, [open]);
  return <div className={styles.trackerActions}>
    <button type="button" disabled={disabled || drafting} onClick={onEdit}>Edit tracker</button>
    <button type="button" disabled={disabled} aria-expanded={open} onClick={() => setOpen(!open)}>Reuse tracker</button>
    {open && <div>
      <p>Copy the saved wording into a new app. Replace Sample Client and check the title and steps for client details before sharing. No access or checkmarks transfer.</p>
      <textarea aria-label="Reusable tracker prompt" ref={copy} readOnly rows={6}
        value={prompt.replace(/^Client: .*$/m, "Client: Sample Client")} />
    </div>}
  </div>;
}

function Message({ message, busy, assistant }: { assistant: string; message: ChatMessage; busy: boolean }) {
  const user = message.role === "user";
  return <article className={user ? styles.userMessage : styles.assistantMessage}><span>{user ? "YOU" : assistant}</span>{message.content && <p>{message.content}</p>}{message.flow?.map((block, index) => block.type === "message" ? block.content !== message.content && <p key={index}>{block.content}</p> : <div key={index} className={styles.tools}>{block.tools?.map((tool, toolIndex) => <span key={toolIndex}>{["completed", "complete"].includes(tool.status || "") ? <Check size={12} /> : tool.status === "running" && busy ? <Loader2 size={12} className={styles.spinner} /> : <Circle size={10} />}{tool.name?.replaceAll("_", " ") || "Build step"}</span>)}</div>)}</article>;
}

// The common invitation address can reopen an existing session. Let a client
// check it without leaving an app, looking up purchases or switching accounts.
function AccountCheck({user}: {user: Customer}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const panel = dialog.current;
    if (!open || !panel) return;
    panel.showModal();
    const hide = () => { if (document.hidden) panel.close(); };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [open]);

  return <>
    <button ref={trigger} type="button" aria-haspopup="dialog" className={styles.checkAccount} onClick={() => setOpen(true)}>
      Check account <ChevronRight size={13} aria-hidden/>
    </button>
    {open && <dialog ref={dialog} className={styles.accountDialog} aria-labelledby="account-check-heading"
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      onClose={() => {
        setOpen(false);
        trigger.current?.focus({preventScroll:true});
      }}>
      <div>
        <h2 id="account-check-heading">Your signed-in account</h2>
        <p>Compare this email with the account your agency invited. Share the reference only in private.</p>
        <SetupAccount id={user.id} email={user.email}/>
        <p>Wrong account? Save your work, sign out, then open the workspace link in a private window with the invited account.</p>
        <button className={styles.secondaryButton} type="button" onClick={() => dialog.current?.close()}>Close</button>
      </div>
    </dialog>}
  </>;
}

function SetupAccount({id, email}: {id:string; email?:string}) {
  const [feedback, setFeedback] = useState("");
  async function copyReference() {
    try {
      await navigator.clipboard.writeText(id);
      setFeedback("Reference copied. Share it privately with your agency.");
    } catch {
      setFeedback("Select the reference above and copy it manually.");
    }
  }
  return <div className={styles.setupAccount}>
    {email && <span>Verified account<strong>{email}</strong></span>}
    <span>Account reference<strong>{id}</strong></span>
    <button type="button" onClick={copyReference}><Copy size={14} aria-hidden/>Copy reference</button>
    <span role="status">{feedback}</span>
  </div>;
}

function OnboardingProgress({ step, demo }: { step: number; demo: boolean }) {
  return <ol className={styles.setupSteps} aria-label={demo ? "Demo setup progress" : "Builder setup progress"}>
    {["Account", "Workspace", demo ? "Demo credits" : "Credits", "Build"].map((label, index) => <li key={label} data-complete={index < step} aria-current={index === step ? "step" : undefined}><span aria-hidden="true">{index < step ? <Check size={12} /> : index + 1}</span><strong>{label}</strong>{index < step && <span className={styles.visuallyHidden}>Complete</span>}</li>)}
  </ol>;
}

function LimitCount({ label, count, maximum }: {label:string; count:number; maximum:number}) {
  return <div className={styles.limitCount}>
    <div><span>{label}</span><strong>{count} of {maximum}</strong></div>
    <div className={styles.limitTrack} aria-hidden="true"><span style={{transform: "scaleX(" + Math.min(1, count / maximum) + ")"}} /></div>
  </div>;
}

function FundingNextStep({ funding, showPackOffers, disabled, onAccount, onRefresh }: { funding: WorkspaceFundingState; showPackOffers: boolean; disabled: boolean; onAccount: () => void; onRefresh: () => void }) {
  if (funding === "negative") return <>Your workspace balance is below zero. <button onClick={onAccount} disabled={disabled}>Review credits &amp; account</button></>;
  if (funding === "empty" && !showPackOffers) return <>Check your current order before building. <button onClick={onAccount} disabled={disabled}>Review purchase</button></>;
  if (funding === "empty") return <>Your workspace needs credits before the next build. <button onClick={onAccount} disabled={disabled}>View existing credit packs</button></>;
  if (funding === "reserved") return <>Your credits are reserved for work in progress. <button onClick={onRefresh} disabled={disabled}>Refresh credits</button></>;
  return <>Builds are paused while your credit balance is unavailable. <button onClick={onRefresh} disabled={disabled}>Refresh credits</button></>;
}
