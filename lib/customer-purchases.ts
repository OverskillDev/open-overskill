// A durable transport journal. Overskill remains the only credit ledger.
import { randomUUID } from "node:crypto";
import { checkCreatorWrite, creatorBuilderAccess, type BuilderAccess } from "./operator";
import { requireCustomer } from "./customer-auth";
import { creatorCreditTeamId } from "./credit-account";
import { getCustomerStore, type CustomerRecord, type CustomerPurchase } from "./customer-store";
import { assertSameCreatorCredential, canResumeAgencyPack, workspacePacks, workspaceSession } from "./customer-workspace";
import { createCreatorPackPurchase, getCreatorPackPurchase } from "./overskill";
import { inputString, PilotError, type PilotSession } from "./pilot-security";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const settled = new Set(["completed", "refunded", "partially_refunded"]);
const held = new Set(["processing", "failed", "expired"]);
const statuses = new Set(["pending", ...held, ...settled]);
// These are the only irreversible steps we can infer from a receipt.
// Processing, failed and expired all close the link and can still settle.
function paymentStage(status: string | null) {
  if (status === "refunded") return 4;
  if (status === "partially_refunded") return 3;
  if (status === "completed") return 2;
  return status && held.has(status) ? 1 : 0;
}
function checkoutUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try { const url = new URL(value); return url.protocol === "https:" && url.hostname === "whop.com" && !url.port && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}
function purchaseSession(user: CustomerRecord) {
  const session = workspaceSession(user);
  const binding = session.creatorBinding;
  if (!binding || binding.externalId !== user.externalCreatorId || binding.teamId !== creatorCreditTeamId(session.provisioned)) {
    throw new PilotError(409, "binding_changed", "Check the workspace before continuing with this purchase.");
  }
  return { session, teamId: binding.teamId };
}
function received(previous: CustomerPurchase, value: unknown, teamId: number): CustomerPurchase {
  if (!value || typeof value !== "object") throw new Error("Missing purchase receipt.");
  const p = value as Record<string, unknown>;
  // Older receipts omit team_id. Any explicit value must match the creator
  // credential used for this request, including the initial checkout response.
  if ("team_id" in p && p.team_id !== teamId) throw new Error("Purchase workspace mismatch.");
  if (typeof p.id !== "string" || !uuid.test(p.id) || (previous.coreId && p.id !== previous.coreId) || p.pack_id !== previous.packId ||
      typeof p.checkout_state !== "string" || !["submitting", "open", "unknown"].includes(p.checkout_state) ||
      typeof p.purchase_status !== "string" || !statuses.has(p.purchase_status) ||
      p.price_cents !== previous.priceCents || p.total_credits !== previous.credits ||
      p.currency !== "usd" || !Number.isSafeInteger(p.price_cents) || Number(p.price_cents) < 0 ||
      typeof p.total_credits !== "number" || !Number.isFinite(p.total_credits) || p.total_credits < 0 ||
      typeof p.credits_granted !== "boolean" || p.credits_granted !== (p.purchase_status === "completed")) throw new Error("Purchase receipt mismatch.");
  const status = p.purchase_status;
  // Once payment has advanced beyond pending, an older pending snapshot
  // must never reopen the payment link. A late settlement is still valid.
  // A contradiction needs a fresh read of this receipt before another order.
  if (paymentStage(status) < paymentStage(previous.purchaseStatus)) {
    throw new Error("Inconsistent purchase receipt.");
  }
  const url = status === "pending" && p.checkout_state === "open" ? checkoutUrl(p.checkout_url) : null;
  if (status === "pending" && p.checkout_state === "open" && !url) throw new Error("Invalid checkout destination.");
  return { ...previous, coreId: p.id, purchaseStatus: status, credits: p.total_credits,
    priceCents: Number(p.price_cents), checkoutUrl: url, creditsGranted: p.credits_granted, readAvailable: true,
    checkoutState: settled.has(status) ? "resolved" : status !== "pending" ? "unknown" : p.checkout_state as CustomerPurchase["checkoutState"], updatedAt: new Date().toISOString() };
}
function journalReceipt(receipt: CustomerPurchase) {
  const row: CustomerPurchase & { holdRevision?: string } = { ...receipt };
  // The store compares the entire row. Even an identical hold in the same
  // millisecond must invalidate an open read that started before this check.
  if (row.purchaseStatus === "pending" && (row.checkoutState !== "open" || row.readAvailable === false)) {
    row.checkoutUrl = null;
    row.holdRevision = randomUUID();
  } else delete row.holdRevision;
  return row;
}
function save(expected: CustomerPurchase, receipt: CustomerPurchase) {
  const db = getCustomerStore();
  const next = db.boundedAgency ? journalReceipt(receipt) : receipt;
  // Overlapping reads can finish in either order. Resolve a conflict using
  // verified progress on this receipt, never timestamps or cached availability.
  return db.reconcilePurchase(expected, next, current => {
    if (!next.coreId || current.checkoutState === "rejected") return current;
    if (!next.readAvailable) {
      return db.boundedAgency && current.purchaseStatus === "pending" && current.coreId === next.coreId
        ? journalReceipt({ ...current, readAvailable: false }) : current;
    }
    // Two lookups of an unconfirmed order disagreed. Keep its first reference
    // but withhold payment until Core verifies that mapping on a fresh read.
    if (current.coreId && current.coreId !== next.coreId) {
      const held: CustomerPurchase = { ...current, readAvailable: false, checkoutUrl: null, verifyReference: true };
      return db.boundedAgency ? journalReceipt(held) : held;
    }
    if (current.verifyReference && !expected.verifyReference) return current;
    // A pending payment can have a closed checkout. A concurrent hold wins
    // in either order. A fresh verified open can then save normally.
    if (db.boundedAgency && next.purchaseStatus === "pending" && current.purchaseStatus === "pending" && next.checkoutState !== "open") return next;
    return paymentStage(next.purchaseStatus) > paymentStage(current.purchaseStatus) ? next : current;
  });
}
export function publicPurchase(p: CustomerPurchase, builderAccess: BuilderAccess = "unknown", firstBuildReady = false) {
  // A pause preserves the receipt. It cannot recall a previously issued
  // provider URL, but this installation should no longer offer it.
  const db = getCustomerStore();
  const checkoutPaused = p.checkoutState === "open" && (builderAccess !== "active" ||
    db.workspaceLimits(p.userId).paused || !db.canResumeOrder(p) || (db.boundedAgency && !firstBuildReady));
  const message = p.readAvailable === false ? "We couldn’t verify the latest status. Refresh this purchase before paying again. If you already paid, contact support." :
    p.checkoutState === "rejected" ? (getCustomerStore().supervised ? "Checkout was declined. Contact the pilot administrator to review the original request." : "Checkout was declined before it started. Refresh the catalog before trying again.") :
    p.purchaseStatus === "processing" ? "Your payment is processing. Don’t pay again. We’ll update your balance when the payment is confirmed." :
    p.purchaseStatus === "failed" || p.purchaseStatus === "expired" ? "A late confirmation can still arrive. Don’t pay again or use an old link. Refresh this purchase and share the receipt reference privately with support before trying again." :
    p.checkoutState === "unknown" || p.checkoutState === "submitting" ? "This purchase needs confirmation. Refresh checks the existing request without starting another checkout." :
    p.purchaseStatus === "completed" ? "This receipt shows the original purchase. View your balance for available credits. A pending or partial refund can still show Payment confirmed. Ask support to check the refund amount." :
    p.purchaseStatus === "refunded" || p.purchaseStatus === "partially_refunded" ? "A reversal can follow a refund or a dispute. The original price is what you paid. View your balance for remaining credits. Ask support how much money, if any, was returned." :
    checkoutPaused ? "Checkout is paused. Contact your administrator before paying. You can still check the status of an earlier payment." :
    p.checkoutState === "open" ? "Already paid or unsure? Don’t pay again. Choose Refresh purchase to check this order or get billing help. Continue on Whop only if you haven’t paid." :
    "This purchase needs confirmation. Refresh checks the existing request without starting another checkout.";
  const receiptId = typeof p.coreId === "string" && uuid.test(p.coreId) ? p.coreId : null;
  const canResume = receiptId && !checkoutPaused && p.readAvailable !== false && p.purchaseStatus === "pending" && p.checkoutState === "open";
  return { id: p.id, receiptId, createdAt: p.createdAt, packId: p.packId, checkoutState: p.checkoutState, purchaseStatus: p.purchaseStatus,
    credits: p.credits, priceCents: p.priceCents, currency: p.currency, checkoutUrl: canResume ? checkoutUrl(p.checkoutUrl) : null,
    ...(checkoutPaused ? { checkoutPaused: true, ...(p.readAvailable !== false ? { builderAccess } : {}) } : {}),
    creditsGranted: p.creditsGranted, updatedAt: p.updatedAt, readAvailable: p.readAvailable !== false, message };
}
async function presentPurchase(user: CustomerRecord, receipt: CustomerPurchase, session: PilotSession) {
  if (receipt.checkoutState !== "open" || receipt.readAvailable === false) return publicPurchase(receipt);
  // Recheck after the provider read or dispatch. Keep this hold out of the
  // durable payment journal so a restored builder can use the same receipt.
  const access = await creatorBuilderAccess(user);
  const db = getCustomerStore();
  const firstBuildReady = db.boundedAgency && receipt.purchaseStatus === "pending" && access === "active" &&
    db.canResumeOrder(receipt) && !db.workspaceLimits(user.id).paused && await canResumeAgencyPack(session, receipt);
  const current = db.getPurchase(user.id, receipt.id)!;
  // The provider result is already journaled. Never return a payment link
  // acquired with a credential that expired or changed during either read.
  if (current.checkoutState === "open" && current.readAvailable !== false) {
    assertSameCreatorCredential(session, purchaseSession(user).session);
  }
  return publicPurchase(current, db.latestPurchase(user.id)?.id === current.id ? access : "unknown", firstBuildReady);
}
async function checkedPurchase({ session, teamId }: ReturnType<typeof purchaseSession>, existing: CustomerPurchase) {
  try {
    const reference = existing.verifyReference ? undefined : existing.coreId;
    const result = await getCreatorPackPurchase(session, reference || existing.idempotencyKey, !reference);
    if (!result.ok) throw new Error("Purchase receipt unavailable.");
    const checked = received(existing, result.json.purchase, teamId);
    delete checked.verifyReference;
    return checked;
  } catch {
    // A failed read cannot undo a known payment/refund or reactivate a settled
    // intent. Availability and the last observed financial facts are separate.
    return { ...existing, readAvailable: false };
  }
}
export async function readWorkspacePurchase(user: CustomerRecord) {
  const existing = getCustomerStore().latestPurchase(user.id);
  if (!existing || user.mode === "demo") return null;
  if (existing.checkoutState === "rejected") return publicPurchase(existing);
  const context = purchaseSession(user);
  return presentPurchase(user, save(existing, await checkedPurchase(context, existing)), context.session);
}

// Admission needs its own successful read. A different tab's cached payment
// can be displayed after a concurrent update, but cannot authorize this build.
export async function confirmSupervisedPayment(user: CustomerRecord) {
  const db = getCustomerStore();
  const existing = db.latestPurchase(user.id);
  if (!db.supervised || user.mode !== "live" || !existing?.coreId) return false;
  const fresh = await checkedPurchase(purchaseSession(user), existing);
  const current = save(existing, fresh);
  return [fresh, current].every(p => p.coreId === existing.coreId && p.readAvailable === true &&
    p.checkoutState === "resolved" && p.creditsGranted && p.purchaseStatus === "completed");
}

const historySize = 5;
const missingReceipt = () => new PilotError(404, "receipt_not_found", "This receipt is unavailable in your purchase history.");

// Explicit allowlist. History is never a source of checkout links or payment authority.
function historyReceipt(p: CustomerPurchase, userId: string) {
  const { id, coreId, credits, priceCents, currency, purchaseStatus, createdAt, updatedAt } = p;
  if (p.userId !== userId || !uuid.test(id) || !coreId || !uuid.test(coreId) || p.checkoutState !== "resolved" ||
      (purchaseStatus !== "completed" && purchaseStatus !== "partially_refunded" && purchaseStatus !== "refunded") ||
      credits === null || !Number.isFinite(credits) || credits < 0 || priceCents === null || !Number.isSafeInteger(priceCents) ||
      priceCents < 0 || currency !== "USD") throw missingReceipt();
  return { id, receiptId: coreId, credits, priceCents, currency, purchaseStatus, createdAt, updatedAt, readAvailable: p.readAvailable !== false };
}

export async function workspacePurchaseHistory(req: Request, user: CustomerRecord) {
  const params = new URL(req.url).searchParams;
  const id = params.get("id");
  const before = params.get("before");
  if (params.get("view") !== "history" || params.size !== (id !== null || before !== null ? 2 : 1) ||
      (id !== null && !uuid.test(id)) || (before !== null && !uuid.test(before))) {
    throw new PilotError(400, "invalid_history_request", "Choose one earlier receipt or history page.");
  }
  const db = getCustomerStore();
  const latest = user.mode === "live" ? db.latestPurchase(user.id) : undefined;
  const selector = id ?? before;
  const selected = selector && latest && selector !== latest.id ? db.getPurchase(user.id, selector) : undefined;
  if (selector) {
    if (!selected || selected.id !== selector) throw missingReceipt();
    historyReceipt(selected, user.id);
  }
  if (!latest) return { receipts: [], next: null };
  const context = purchaseSession(user);
  if (!id || !selected) {
    const rows = db.earlierPurchases(user.id, latest.id, before, historySize + 1);
    const receipts = rows.slice(0, historySize).map(p => historyReceipt(p, user.id));
    return { receipts, next: rows.length > historySize ? receipts[historySize - 1].id : null };
  }
  // Only the owned journal row supplies the Core reference. Recheck access
  // after waiting and use the same compare-and-swap as the active checkout.
  const next = await checkedPurchase(context, selected);
  if (requireCustomer(req).id !== user.id || workspaceSession(user).creatorKey !== context.session.creatorKey) {
    throw new PilotError(409, "customer_session_changed", "Reload the workspace before refreshing a receipt.");
  }
  if (db.latestPurchase(user.id)?.id === id) throw missingReceipt();
  return { receipt: historyReceipt(save(selected, next), user.id) };
}
export async function createWorkspacePurchase(req: Request, user: CustomerRecord, input: Record<string, unknown>) {
  if (Object.keys(input).some(k => !["packId","priceCents","credits"].includes(k))) throw new PilotError(400, "invalid_input", "Choose an existing pack only.");
  const packId = inputString(input.packId, "packId", 80)!;
  if (user.mode === "demo") throw new PilotError(409, "demo_purchase_unavailable", "The local demo does not create purchases.");
  const db = getCustomerStore();
  db.assertPurchaseOpen(user.id,packId,input.credits,input.priceCents);
  const previous = db.latestPurchase(user.id);
  if (previous && (previous.readAvailable === false || !["resolved", "rejected"].includes(previous.checkoutState))) return readWorkspacePurchase(user);
  const original = purchaseSession(user);
  const catalog = await workspacePacks(user);
  const offer = catalog.packs.find(p => p.id === packId);
  if (db.supervised && (!offer || !catalog.checkoutAvailable)) {
    throw new PilotError(403, "supervised_purchase_closed", "The current offer could not be confirmed. No new checkout was started.");
  }
  if (!catalog.checkoutAvailable || !offer) throw new PilotError(503, "purchase_unavailable", "This pack is not available for your workspace. No checkout was requested.");
  if (("priceCents" in input || "credits" in input) && (input.priceCents !== offer.priceCents || input.credits !== offer.credits)) {
    throw new PilotError(409, "quote_changed", "This pack changed. Refresh the catalog and review the new offer.");
  }
  await checkCreatorWrite(req, user);
  const { session, teamId } = purchaseSession(user);
  assertSameCreatorCredential(original.session, session);
  const latest = db.latestPurchase(user.id);
  if (latest?.id !== previous?.id || (latest && (latest.readAvailable === false || !["resolved", "rejected"].includes(latest.checkoutState)))) return readWorkspacePurchase(user);
  const stamp = new Date().toISOString();
  const intent: CustomerPurchase = { id: randomUUID(), userId: user.id, packId, idempotencyKey: randomUUID(),
    checkoutState: "submitting", purchaseStatus: null, credits: offer.credits, priceCents: offer.priceCents,
    currency: "USD", checkoutUrl: null, creditsGranted: false, createdAt: stamp, updatedAt: stamp };
  if (!db.beginPurchase(intent)) return readWorkspacePurchase(user);
  // Exactly one dispatch for this persisted intent. Recovery uses GET by key.
  const result = await createCreatorPackPurchase(session, packId, intent.idempotencyKey, offer.priceCents, offer.credits,
    db.boundedAgency ? "agency_build_v1" : undefined);
  if (!result.ok && [400, 401, 403, 404, 405, 422].includes(result.status)) {
    // Core compares the offer again under its lock, after our catalog read.
    // A conflicting receipt or a concurrent journal update is not proof of
    // refusal. Never release a possibly open checkout on an error string alone.
    const decline: Record<string, unknown> = result.json;
    if (!decline || typeof decline !== "object" || Array.isArray(decline) ||
        "purchase" in decline || "checkout_url" in decline) {
      return publicPurchase(save(intent, { ...intent, checkoutState: "unknown", updatedAt: new Date().toISOString() }));
    }
    const changed = result.status === 422 && decline.error === "quote_changed";
    const saved = save(intent, { ...intent, checkoutState: "rejected", updatedAt: new Date().toISOString() });
    if (changed && saved.checkoutState === "rejected") {
      throw new PilotError(409, "quote_changed", db.supervised
        ? "The approved pack changed. Checkout is closed. Contact support with your request reference."
        : "This pack changed before checkout opened. Review the new offer before choosing a pack.");
    }
    return publicPurchase(saved);
  }
  try {
    if (!result.ok) throw new Error("Checkout outcome unconfirmed.");
    return presentPurchase(user, save(intent, received(intent, result.json.purchase, teamId)), session);
  } catch {
    return publicPurchase(save(intent, { ...intent, checkoutState: "unknown", updatedAt: new Date().toISOString() }));
  }
}
