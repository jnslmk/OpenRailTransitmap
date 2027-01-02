## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues for `jnslmk/OpenRailTransitmap`. See `docs/agents/issue-tracker.md` before tracker operations.

### Triage labels

Use the five default triage roles. See `docs/agents/triage-labels.md` before applying triage labels.

### Domain docs

Single-context layout. Read `docs/agents/domain.md` before domain exploration or implementation planning.

### Visual verification

Always capture before/after screenshots for user-visible changes (including relevant desktop/mobile states) and show them inline in the final response.

In T3 Code, always show screenshots inline, never only as file links:

- Build a self-contained HTML page that references the screenshots by absolute local path. In restricted threads or when local paths are rejected, embed display copies as base64 data URIs and keep the original screenshots.
- Run `html_preview` on the HTML, check that the images load, and read its `contentHeight`.
- Call `html_render` with that height and confirm it succeeds before reporting delivery. If the preview exceeds the tool limit, split the screenshots across renders or compress display copies to WebP.
- Markdown file links alone do not display screenshots.

### Branch base & freshness

- All PRs target `origin/main`. Before editing code, running `npm run build:data`, or capturing before/after screenshots, fetch `origin` and confirm your branch is based on current `origin/main` (not a stale or already-merged feature branch).
- Keep the project root checkout on `main`; do task work in a fresh worktree branched from `origin/main`.
