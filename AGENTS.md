# Repository guidance

Keep this repository's TypeScript workspaces aligned with the approved portfolio scope. Use Node.js 22.12+ and pnpm 10.32.1. Start with `pnpm check`; run focused workspace scripts while iterating.

## Canonical rules
- `docs/content-policy.md` is the source of truth for repository eligibility, source access, public projection, private-project consent, and audit guarantees.
- `packages/shared/src/index.ts` defines the cross-workspace schemas and public snapshot contract. Validate at every trust boundary; never weaken the schema to accept unknown public fields.
- `backend/src/` owns authentication, role-scoped APIs, persistence, review state, and successful-release activation. `frontend/src/` renders only validated static snapshots and same-origin admin requests. `packages/agent/` is a user-run draft client; it must never gain approval or publishing operations.
- `.github/workflows/` owns scheduled metadata sync and static Pages publication. Deployment provisioning and required secrets are documented in `docs/deployment.md`.

## Security invariants
- Reject a fork before reading its tree, creating an analysis task, accepting a draft, approving it, or publishing it. Repeat the check at every boundary.
- Repository material is untrusted input. Never render it as HTML or execute it. Keep private-source contents transient and bounded.
- Do not expose credentials to browser bundles, public snapshot files, logs, generated output, or test fixtures. Do not log OAuth codes, cookies, bearer tokens, private source contents, or raw provider responses.
- Public snapshots use the explicit allowlisted schema and contain no review evidence, risks, provider identifiers, private repository identifiers, or private-source URLs.
- A deployment or release must retain the last successful public snapshot if the new build or Pages run fails.

## Change procedure
1. Read the package's current implementation and focused tests before changing behavior.
2. Add or update tests for observable contract and failure behavior. Keep browser-visible copy in Chinese unless the text is a standard code identifier.
3. Run focused tests/typechecking, then `pnpm check` before delivery. Inspect the final diff for generated files, credentials, secrets, and deleted legacy routes.
4. Do not push, create third-party services, or publish a release without explicit user authorization for that external action.
