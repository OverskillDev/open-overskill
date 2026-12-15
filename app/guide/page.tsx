import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { SiteHeader } from "@/components/SiteHeader";
import { overskillLinks } from "@/lib/builder-config";
export const metadata = { title: "API & operator setup" };
export default function GuidePage() {
  return (
    <>
      <SiteHeader />
      <main className="guide">
        <div className="eyebrow">FOR AGENCIES, PLATFORMS & BUILDER OPERATORS</div>
        <h1>
          A working starting point.
          <br />
          <span>Then make it yours.</span>
        </h1>
        <p className="guide-lead">
          Launch a builder with your brand, or bring app building into an
          existing product. Your team owns the experience; Overskill supplies
          the managed generation API.
        </p>
        <section>
          <h2>Set up the operator. Then onboard your customers.</h2>
          <p>
            Clone the public starter and explore the local demo first. Live
            operator access is arranged with the Overskill team: agree your
            partner access, approved origin and customer identity setup before
            enabling real usage. A customer sign-in does not issue a partner
            API key or enroll you in a reseller program.
          </p>
          <p>
            Your customers follow a simpler path inside your builder: verify
            their account, create their own workspace, add an existing
            Overskill credit pack, then build. Each customer's apps and credits
            remain isolated. Customers with an available balance can continue
            without another purchase.
          </p>
          <Link className="text-link" href="/workspace">
            See the customer onboarding flow <ArrowRight size={16} />
          </Link>
        </section>
        <section>
          <h2>01 / Run the starter</h2>
          <p>
            Use Node 22.23 or newer. Run these commands from the root of the
            starter version that includes this guide. Demo mode uses fictional
            customers and simulates generation, credits and publication without
            provider calls.
          </p>
          <pre>
            <code>{"npm ci --include=dev\nnpm run setup\nnpm run doctor -- --customer"}</code>
          </pre>
          <p>
            Check for <code>ready: true</code>, <code>demo: true</code> and{" "}
            <code>target: &quot;customer&quot;</code> before running <code>npm run dev</code>.
            Open <code>http://127.0.0.1:3577/workspace</code> in your browser.
          </p>
          <p>
            Continue as Bob, create a demo workspace, build an app, edit it and
            reopen it after signing out and back in. Cara has a separate workspace.
            The local SQLite store keeps app records. Use the exact
            configured origin: localhost and 127.0.0.1 are different origins.
          </p>
          <Link className="text-link" href="/workspace">
            Open the customer demo <ArrowRight size={16} />
          </Link>
        </section>
        <section>
          <h2>02 / Make the surface yours</h2>
          <div className="guide-files">
            <div>
              <code>lib/builder-config.ts</code>
              <span>Shared brand name, studio label, page metadata and public docs link</span>
            </div>
            <div>
              <code>app/globals.css</code>
              <span>Colors, typography, and motion</span>
            </div>
            <div>
              <code>components/workspace/Workspace.tsx</code>
              <span>Customer dashboard, account view and app editor</span>
            </div>
            <div>
              <code>components/workspace/workspace.module.css</code>
              <span>Customer layout and styling</span>
            </div>
            <div>
              <code>components/builder/</code>
              <span>Prompt, transcript, and preview elements</span>
            </div>
          </div>
          <p>
            Use <Link href="/admin">Admin</Link> to preview and save your workspace brand, support address and limits. The <Link href="/white-label">operator guide</Link> covers plans and access. Rebuild after changing static starter pages. Managed-service
            attribution stays separate. Branding does not change partner
            identity, customer ownership or the workspace that pays for a build.
          </p>
        </section>
        <section id="architecture">
          <h2>03 / Connect to Overskill</h2>
          <p>
            Your browser calls this starter’s server. The server holds the
            partner key and each customer’s encrypted creator key. Each customer
            has an isolated creator workspace; Overskill handles generation,
            hosting and credit enforcement.
          </p>
          <div className="architecture-strip">
            <span>Your UI</span>
            <ArrowRight />
            <span>Your server</span>
            <ArrowRight />
            <span>Overskill API</span>
          </div>
          <p>
            Live partner access is arranged with the Overskill team. Configure
            a trusted OpenID Connect provider, a canonical HTTPS origin,
            server-side encryption and persistent storage. Verified issuer and
            subject identify each customer; matching email addresses do not
            merge accounts. See CUSTOMER_AUTH.md and .env.example for the
            server configuration.
          </p>
          <p>
            Build and rehearse first in a clean checkout without service credentials.
            The rehearsal uses test clients and simulated purchases.
          </p>
          <pre><code>{"npm run build\nnpm run test:hosted"}</code></pre>
          <p>
            For an approved pilot, have the host supply secrets at runtime. The
            doctor checks local settings. The second command asks Overskill to
            confirm the agency workspace, activation and support for client accounts.
            Neither command creates a client or buys anything.
          </p>
          <pre><code>{"npm run doctor -- --customer --production\nnpm run hosted:verify"}</code></pre>
          <p>
            Stop if either check fails. Follow the first installation steps in
            HOSTED_PILOT.md before accepting traffic. Never initialize a second
            database to repair an existing installation.
          </p>
          <p>
            Customer identity, app ownership and pending operations persist
            across restart. The browser cannot select another customer’s
            workspace or payer. The server checks compatible core contracts
            before provisioning, checkout and publication. Keep API keys and
            encryption material out of browser code and source releases.
          </p>
          <p>
            Host one Node process with persistent disk and a TLS reverse proxy.
            The local doctor checks configuration and existing storage
            permissions without contacting providers. It cannot verify a real
            sign-in, payment or deployment. Preview embedding requires an
            approved HTTPS partner origin. Anyone with a standard hosted
            preview link may be able to open it. For private static drafts,
            sign in and choose <strong>View private draft</strong> on the
            latest completed build. A copied link alone does not grant access.
          </p>
          <a
            className="text-link"
            href={overskillLinks.docsUrl}
          >
            Read the partner API contract <ArrowUpRight size={16} />
          </a>
        </section>
        <section id="components">
          <h2>Bring the pieces into your product</h2>
          <p>
            The original local operator sandbox provides Editor and useBuilder
            as a small composition example. These source components are useful
            when integrating into an existing product. The customer reference
            lives separately in components/workspace and uses its durable
            customer routes. There is no separate package to install.
          </p>
          <div className="guide-files">
            <div><code>PromptComposer</code><span>Prompt, suggestions, submission and busy state</span></div>
            <div><code>BuildTranscript</code><span>Build messages and tool progress</span></div>
            <div><code>PreviewPanel</code><span>Preview sizing, external link and embed copy</span></div>
            <div><code>CreditAccountNotice</code><span>Creator workspace, recorded usage, balance and holds</span></div>
          </div>
          <pre><code>{`import { Editor } from "@/components/Editor";

export default function BuilderPage() {
  return <Editor />;
}`}</code></pre>
          <p>
            Keep the original server routes and styles when using Editor.
            Its operator session is local and expires on restart. Individual
            components render the state you pass them; your server handles
            authentication, creator scope, API requests and credit checks.
            See COMPONENTS.md for the prop contracts and integration map.
          </p>
          <Link className="text-link" href="/examples/minimal">
            Try the minimal composition <ArrowRight size={16} />
          </Link>
          <p>
            The customer workspace is the full reference for an agency or
            standalone builder. An existing software platform can adapt the
            interface and server integration to its own verified customer
            identity and product experience.
          </p>
        </section>
        <section id="credits">
          <h2>Know which workspace uses credits</h2>
          <p>
            Each new client workspace starts at zero. The client buys existing
            Overskill credit packs for that workspace. Builds and edits draw
            from the same balance. Other clients and the agency keep their own
            credits. Overskill manages model access. Clients never need to
            supply a model API key.
          </p>
          <p>
            On a compatible, explicitly enabled core backend, the account view
            shows the creator’s available packs and an explicit Whop checkout
            link. Overskill confirms payment, grants credits and handles
            refunds. Returning from checkout does not prove payment. The
            starter records purchase status for recovery; it does not maintain
            a second credit ledger. The local demo creates no purchases.
          </p>
          <p>
            On a compatible backend, the read-only notice shows recorded gross
            generation usage for a dated window, spendable credits and pending
            holds. The pack-funded view shows available credits after holds.
            It leaves out provider balances and automatic billing settings.
            Older servers show only a partial balance. Gross usage excludes
            refunds and non-generation activity. Missing readings stay unknown.
            The service checks available funding again for each build.
          </p>
        </section>
        <section>
          <h2>Before your first real customers</h2>
          <p>
            Configure and verify the real identity provider, persistent host,
            backups, rate limits and recovery procedure. Release the compatible
            core contracts, verify zero-credit onboarding and spending limits, and
            test actual sign-in, purchase, fulfillment, refund, generation and
            publication. The hosted paid experience is pending those checks.
            Merchant onboarding remains a separate rollout.
          </p>
          <p>
            The original exported interface and integration code have an MIT
            license, with separate third-party notices. Overskill’s generation pipelines,
            internal prompts, runtime services, credit ledger and payment
            infrastructure remain managed services. The source license does
            not grant access to private code or managed services.
          </p>
          <a className="text-link" href="https://github.com/OverskillDev/open-overskill">
            Get the original source <ArrowUpRight size={16} />
          </a>
        </section>
      </main>
    </>
  );
}
