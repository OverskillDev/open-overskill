// Server only. The browser can request a file on its own project host. Only
// Core decides whether the exact completed creator operation may be read.
import { PilotError } from "./pilot-security";

type Target = { appId:string; jobId:string; key:string; builder:string };
export type DraftRevision = {previewVerificationId:number; sourceDigest:string};
export type PublicationWindow = {submitBy:number; expiresAt:number};

// Optional on a private read. Never infer permission from the lifetime of
// the file grant, the draft tab, or a previous successful visit.
function publicationWindow(value:unknown, grantExpiry:number):PublicationWindow | null {
  if (!value || typeof value !== "object") return null;
  const parse = (s:unknown) => {
    const ms = typeof s === "string" && s.length === 24 ? Date.parse(s) : NaN;
    return Number.isFinite(ms) && new Date(ms).toISOString() === s ? ms : NaN;
  };
  const row = value as Record<string,unknown>;
  const checked = parse(row.checked_at), submitBy = parse(row.submit_by), expiresAt = parse(row.expires_at);
  // A valid deadline can be in the past. Keep the draft readable and
  // distinguish that case from a service with no usable deadline.
  if (!(checked >= grantExpiry - 30_000 && checked < grantExpiry &&
      expiresAt - submitBy === 15 * 60_000 && expiresAt <= checked + 7 * 86_400_000)) return null;
  return {submitBy, expiresAt};
}
function unavailable(): never {
  throw new PilotError(409, "draft_unavailable", "The latest draft isn’t verified yet. Check your project and try the preview again.");
}

const includes = (res:Response, header:string, token:string) =>
  res.headers.get(header)?.toLowerCase().split(",").some(part => part.trim() === token);

function privateRead(res: Response) {
  if (res.status !== 200 || res.redirected || res.headers.has("location") || res.headers.has("set-cookie") ||
      !includes(res,"cache-control","private") || !includes(res,"cache-control","no-store") ||
      includes(res,"cache-control","public") || !includes(res,"cdn-cache-control","no-store") ||
      !includes(res,"cloudflare-cdn-cache-control","no-store")) unavailable();
}

// Buffer within the inline limit so authority can be checked once more after
// the last byte arrives. An upstream error body is never returned to a client.
async function bounded(res:Response, limit:number) {
  const reader=res.body?.getReader();
  if (!reader) unavailable();
  const chunks:Buffer[]=[];
  let size=0;
  try {
    for (;;) {
      const item=await reader.read();
      if (item.done) return Buffer.concat(chunks,size);
      size+=item.value.byteLength;
      if (size>limit) unavailable();
      chunks.push(Buffer.from(item.value));
    }
  } finally { await reader.cancel().catch(()=>{}); }
}

async function requestGrant({appId,jobId,key}:Target, expected?:DraftRevision) {
  const label=appId.toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,53}[a-z0-9])?$/.test(label) || !jobId || !key) unavailable();
  const res=await fetch("https://www.overskill.com/api/v1/creator_previews",{
    method:"POST", cache:"no-store", redirect:"error", credentials:"omit", signal:AbortSignal.timeout(10000),
    headers:{"X-API-Key":key,"Content-Type":"application/json",Accept:"application/json"},
    body:JSON.stringify({app_id:appId,job_id:jobId}),
  });
  privateRead(res);
  if (!includes(res,"vary","x-api-key") || !includes(res,"vary","authorization") ||
      !/^application\/json(?:;|$)/i.test(res.headers.get("content-type") || "")) unavailable();
  const data=JSON.parse((await bounded(res,4096)).toString("utf8"));
  const origin="https://preview-"+label+".overskill.app";
  const parts=typeof data?.grant === "string" && /^v1\.([0-9]{10})\.[a-f0-9]{64}$/.exec(data.grant);
  const expiry=parts && Number(parts[1])*1000;
  if (!parts || data.schema!=="creator_preview_v1" || data.app_id!==appId || data.job_id!==jobId ||
      data.origin!==origin || typeof data.expires_at!=="string" || Date.parse(data.expires_at)!==expiry ||
      expiry<=Date.now() || expiry>Date.now()+30_000) unavailable();
  // A new verification can replace a preview without changing its job ID.
  // Older services can still serve ordinary drafts, never a pinned read.
  if (expected && (!Number.isSafeInteger(expected.previewVerificationId) || expected.previewVerificationId <= 0 ||
      typeof expected.sourceDigest !== "string" || !/^[a-f0-9]{64}$/.test(expected.sourceDigest) ||
      data.preview_verification_id !== expected.previewVerificationId || data.source_digest !== expected.sourceDigest)) {
    throw new PilotError(409,"stale_publication","This preview no longer matches the publication approval. Have support verify the latest draft. Nothing was published.");
  }
  return {origin,grant:data.grant as string,expiry,window:expected ? publicationWindow(data.publication_window,expiry) : null};
}

export function draftPath(path:string) {
  if (path==="/") return true;
  return path.length<=512 && /^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(path) &&
    !/^\/(?:api(?:\/|$)|__|_next(?:\/|$)|sw\.js$)/i.test(path);
}

const staticTypes = new Set(["text/html","text/css","application/javascript","text/javascript","application/json",
  "image/svg+xml","image/jpeg","image/png","image/gif","image/webp","image/avif","image/x-icon","image/vnd.microsoft.icon",
  "font/woff","font/woff2","font/ttf","font/otf","application/wasm","audio/mpeg","video/mp4","text/plain"]);

export async function draftFile(target:Target,path:string,method:string,stillCurrent:()=>boolean,expected?:DraftRevision,
  onReview?:(window:PublicationWindow|null)=>void) {
  if (!draftPath(path) || !["GET","HEAD"].includes(method)) unavailable();
  const {origin,grant,expiry,window}=await requestGrant(target,expected);
  if (!stillCurrent()) unavailable();
  const res=await fetch(origin+path,{method,cache:"no-store",redirect:"error",credentials:"omit",
    headers:{"X-Overskill-Draft":grant},signal:AbortSignal.timeout(12000)});
  privateRead(res);
  const mime=res.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
  if (!staticTypes.has(mime) || ((path==="/" || path.endsWith(".html")) && mime!=="text/html")) unavailable();
  if (mime==="text/html") {
    const ancestors=res.headers.get("content-security-policy")?.split(";")
      .map(s=>s.trim().split(/\s+/)).filter(parts=>parts[0]==="frame-ancestors");
    if (ancestors?.length!==1 || !ancestors[0].slice(1).includes(target.builder)) unavailable();
  }
  const body=method==="HEAD" ? undefined : await bounded(res,8*1024*1024);
  if (expiry<=Date.now() || !stillCurrent() || body?.includes(grant) || body?.includes(target.key)) unavailable();
  // The server retains the timing of this exact document. No response
  // fields, headers, or scripts on the draft origin carry review metadata.
  if (expected && path === "/" && (method === "HEAD" || body?.length)) onReview?.(window);
  // Do not forward redirects, cookies, CORS, proof, error or cache headers.
  return {status:200,body,headers:{
    "Content-Type":mime+(mime.startsWith("text/") ? "; charset=utf-8" : ""),
    "Origin-Agent-Cluster":"?1",
    "Permissions-Policy":"camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Content-Security-Policy":"default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors "+target.builder+
      "; sandbox allow-scripts allow-same-origin; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "+
      "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; worker-src 'none'; connect-src 'none'",
  }};
}
