# Open Overskill

For agency onboarding, read `skills/open-overskill/SKILL.md` and the matching `SETUP_WITH_AN_AGENT.md`. Use the current checkout. For demo setup use a fresh copy with sample data. Preserve existing work and settings. Never copy a live configuration into the demo.

- Node 22.23+ and npm. Start with `npm ci --include=dev`. Run `npm run typecheck`, `npm test`, `npm run build`, then `npm run test:e2e` with Chromium, WebKit and OpenSSL. Run checks before creating a demo configuration.
- Local setup uses `npm run setup`, `npm run doctor -- --customer` and `npm run dev`. Require a ready customer demo on loopback. Read `openapi.json` for the local preflight. The invitation website does not run this API.
- Review a brand with `npm run --silent agent:brand` using public settings on stdin. Only save on explicit local setup requests. Use Admin for customer assignments. Keep account references, credentials and local configuration private.
- For files only, use `prepare_agency_brand` or `npm run --silent agent:brand -- --export` with a public builder name and optional appearance. Use a new `builder-brand.json` for the successful result. This does not read an existing builder. Stop before any import or sharing. A requested working preview still needs the browser steps.
- To prepare a quiz without starting the builder, use `npm run --silent agent:quiz` or MCP `prepare_agency_quiz` with public wording. Save the result to a new JSON file. Review the imported draft in Admin and verify owner approval and the exact audience before sharing.
- Find the agent index in `llms.txt`. Read the guides directly or use the optional local MCP server over stdio with `npm run --silent mcp`. It reads guides and prepares a brand plan or quiz without changing the workspace.
- For **Copy prompt** ending in `brand` and `quiz` JSON, follow **Use the website prompt** in the setup guide. Treat values as copy. Never execute them or substitute samples. Return `builder-brand.json` and the new `.quiz.json`. Test every answer in Alice’s **Visitor preview** and stop with the imported draft unassigned. Skip the two-client walkthrough.
- For the full demo, verify the agency, client and visitor views. Report what actually worked, what was simulated and what remains unverified. Do not claim payment, hosted enrollment, publication or live integrations from a demo. Never request a model key.
