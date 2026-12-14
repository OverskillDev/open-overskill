#!/usr/bin/env node
// Export only the public showcase. The regular Next application has API routes,
// credentials and a persistent store and must never be deployed as this site.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const inputs = [
  "app/globals.css",
  "components/BrandMark.tsx",
  "components/Showcase.tsx",
  "components/showcase.module.css",
  "lib/builder-config.ts",
  "lib/example-preview.ts",
  "lib/showcase.ts",
  "postcss.config.mjs",
  "public/share.png",
  "tsconfig.json",
];

const layout = `import "./globals.css";

const title = "We open sourced Overskill’s builder UI.";
const description = title + " Try three interactive examples, explore the source and give your customers an AI app builder.";
const url = "https://openoverskill.com";
const images = [url + "/share.png"];

export const metadata = {
  title, description,
  metadataBase: new URL(url),
  alternates: { canonical: url },
  openGraph: { title, description, url, siteName: "Open Overskill", type: "website", images },
  twitter: { card: "summary_large_image", title, description, images },
};
export const viewport = { themeColor: "#17191a" };
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en" className="dark"><body>{children}</body></html>;
}`;

const page = `import { Showcase } from "@/components/Showcase";
export default function Page() { return <Showcase local={false} />; }
`;

function checkExport(output) {
  // Only the root page, Next's static browser assets and a share card belong
  // here. Loopback setup instructions are text, never clickable destinations.
  for (const file of readdirSync(output, { recursive: true })) {
    const path = join(output, file);
    const stat = lstatSync(path);
    if (stat.isDirectory()) continue;
    if (!stat.isFile() || !/^(?:index\.(?:html|txt)|404\.html|share\.png|_next\/static\/.+\.(?:js|css))$/.test(file.replaceAll("\\", "/"))) {
      throw new Error("Unexpected public file " + file);
    }
    if (file === "share.png") continue;
    const text = readFileSync(path, "utf8");
    if (/\/\/(?:localhost\b|127\.0\.0\.1\b|\[::1\])|OVERSKILL_(?:PARTNER_|LIVE_|API_|ENCRYPTION_)|\/api\/(?:operator|workspace|customer)\b/i.test(text)) {
      throw new Error("Local or server-only content found in " + file);
    }
    if (file === "index.html" && /(?:href|src)="\/(?:admin|workspace|guide|api|white-label)\b/i.test(text)) {
      throw new Error("The public showcase links to a local installation route");
    }
  }
  if (!readFileSync(join(output, "index.html"), "utf8").includes("https://openoverskill.com/share.png")
    || !lstatSync(join(output, "share.png")).isFile()) throw new Error("Missing showcase share card");
}

function build(destination) {
  if (!destination || !isAbsolute(destination) || process.argv.length !== 3) {
    throw new Error("Usage: node scripts/build-showcase.mjs /absolute/new-directory");
  }
  const target = join(realpathSync(dirname(resolve(destination))), basename(resolve(destination)));
  if (lstatSync(target, { throwIfNoEntry: false })) throw new Error("Choose a new output directory");
  // Next's chunk IDs depend on the build path. Use a fixed name and fail
  // before cleanup if another build already owns this directory.
  const stage = join(root, ".next-showcase-stage");
  if (target === stage) throw new Error("Choose an output directory outside the staging area");
  mkdirSync(stage, { mode: 0o700 });
  try {
    const digest = createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).update(readFileSync(join(root, "package-lock.json")));
    function put(file, data) {
      const path = join(stage, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data, { flag: "wx" });
    }
    for (const file of inputs) {
      const source = join(root, file);
      if (realpathSync(source) !== source || !lstatSync(source).isFile()) throw new Error("Expected regular file " + file);
      const data = readFileSync(source);
      digest.update(file).update(data);
      put(file, data);
    }
    put("app/layout.tsx", layout);
    put("app/page.tsx", page);
    put("next.config.mjs", `export default {
      output: "export",
      outputFileTracingRoot: process.cwd(),
      generateBuildId: async () => "${digest.digest("hex").slice(0, 20)}",
    };\n`);

    // Do not inherit operator credentials, public environment overrides or a
    // developer's home directory. Resolve dependencies from this checkout.
    execFileSync(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "build"], {
      cwd: stage, stdio: "inherit",
      env: { PATH: process.env.PATH, HOME: stage, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" },
    });
    const output = join(stage, "out");
    checkExport(output);
    mkdirSync(target);
    cpSync(output, target, { recursive: true, force: false, errorOnExist: true });
    console.log("Static showcase ready at " + target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

try {
  build(process.argv[2]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
