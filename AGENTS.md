## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues for `jnslmk/OpenRailTransitmap`. See `docs/agents/issue-tracker.md` before tracker operations.

### Triage labels

Use the five default triage roles. See `docs/agents/triage-labels.md` before applying triage labels.

### Domain docs

Single-context layout. Read `docs/agents/domain.md` before domain exploration or implementation planning.

### Visual verification

Always capture before/after screenshots for user-visible changes (including relevant desktop/mobile states) and include them in the final response.

### Branch base & freshness

- All PRs target `origin/main`. Before editing code, running `npm run build:data`, or capturing before/after screenshots, fetch `origin` and confirm your branch is based on current `origin/main` (not a stale or already-merged feature branch).
- Keep the project root checkout on `main`; do task work in a fresh worktree branched from `origin/main`.
