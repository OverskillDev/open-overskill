// The hosted process has one builder. A draft host never enters the Next
// router, even for a missing asset, a method override, or a failed handoff.
import process from "node:process";
const slot = Symbol.for("open-overskill.draft-listener.v1");

export function installDraftListener({ origin, draftZone }) {
  if (!draftZone) return;
  const bridge = {builder:origin.origin, zone:draftZone, dispatch:undefined};
  Object.defineProperty(process, slot, {value:bridge});
  const suffix = "." + draftZone + origin.port.replace(/^(.+)$/, ":$1");
  return async function draftRequest(req, res) {
    const end = (status, headers = {}, body) => {
      res.writeHead(status, {
        ...headers, "Cache-Control":"private, no-store", "CDN-Cache-Control":"no-store",
        "Cloudflare-CDN-Cache-Control":"no-store", "Referrer-Policy":"no-referrer",
        "X-Content-Type-Options":"nosniff", "X-Robots-Tag":"noindex, nofollow, noarchive",
        "Cross-Origin-Resource-Policy":"same-origin",
      });
      res.end(body);
    };
    try {
      const host = req.headers.host?.toLowerCase();
      const unique = name => req.headersDistinct[name]?.length === 1;
      if (!bridge.dispatch || !host?.endsWith(suffix) || !/^d-[a-f0-9]{32}$/.test(host.slice(0, -suffix.length)) ||
          !unique("host") || !unique("x-forwarded-proto") || req.headers["x-forwarded-proto"] !== "https" ||
          req.headers.authorization || req.headers["x-overskill-draft"] || req.headers["service-worker"] ||
          req.headers["sec-fetch-dest"] === "serviceworker" || req.headersDistinct.cookie?.length > 1) return end(404);
      const method = req.method;
      const path = req.url;
      let value;
      if (method === "POST") {
        if (!["/__draft/prepare","/__draft/exchange"].includes(path) ||
            !unique("origin") || req.headers.origin !== origin.origin ||
            !unique("content-type") || !/^text\/plain(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"])) return end(403);
        value = "";
        for await (const chunk of req) {
          if (chunk.length + value.length > 43) return end(400);
          value += chunk.toString("utf8");
        }
        if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return end(400);
      } else if (method !== "GET" && method !== "HEAD") return end(404);
      const result = await bridge.dispatch({origin:"https://" + host, path, method, value, cookie:req.headers.cookie || ""});
      const cors = method === "POST" ? { "Access-Control-Allow-Origin":origin.origin,
        "Access-Control-Allow-Credentials":"true", Vary:"Origin" } : {};
      if (!result) return end(method === "POST" ? 403 : 404, cors);
      end(result.status, {...result.headers, ...cors}, result.body);
    } catch {
      if (res.headersSent) res.destroy();
      else end(404);
    }
  };
}
