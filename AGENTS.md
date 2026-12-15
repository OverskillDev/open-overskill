# Open Overskill

For agency onboarding, read `skills/open-overskill/SKILL.md` and the matching `SETUP_WITH_AN_AGENT.md`. Use the current checkout. For demo setup use a fresh copy with sample data. Preserve existing work and settings. Never copy a live configuration into the demo.

- Node 22.23+ and npm. Start with `npm ci --include=dev`. Run `npm run typecheck`, `npm test`, `npm run build`, then `npm run test:e2e` with Chromium, WebKit and OpenSSL. Run checks before creating a demo configuration.
- Local setup uses `npm run setup`, `npm run doctor -- --customer` and `npm run dev`. Require a ready customer demo on loopback. Read `openapi.json` for the local preflight. The invitation website does not run this API.
- Review a brand with `npm run --silent agent:brand` using public settings on stdin. Only save on explicit local setup requests. Use Admin for customer assignments. Keep account references, credentials and local configuration private.
- Find the agent index in `llms.txt`. The optional local MCP server runs over stdio using `npm run --silent mcp`. It reads guides and plans setup without changing the workspace.
- Verify the agency, client and visitor views. Report what actually worked, what was simulated and what remains unverified. Do not claim payment, hosted enrollment, publication or live integrations from a demo. Never request a model key.
