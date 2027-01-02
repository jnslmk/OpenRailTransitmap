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

- **Full-access threads only:** You may pass `path` to `html_preview` / `html_render` with absolute local image paths in the HTML.
- **Non-full-access / restricted threads (default):** Never pass `path` — `html_preview` and `html_render` require inline `html` (`Pass html instead of path: only full-access threads may pass a path`). Embed display copies as base64 data URIs (`data:image/webp;base64,...` or PNG) while keeping the original full-resolution screenshots on disk.
- Stay within the 512 KB inline `html` limit by compressing display copies to WebP and/or splitting comparisons across separate renders.
- Use T3 theme CSS variables for text (`var(--foreground)` and `var(--muted-foreground)` — not `var(--muted)`, which is a surface color) with no page background.
- Run `html_preview` on the inline `html`, inspect the returned preview image to verify all screenshots load and captions are readable, and read `contentHeight`.
- Call `html_render` with the same inline `html` and that `contentHeight`, and confirm every render succeeds before reporting delivery.
- Markdown file links alone do not display screenshots.

### Branch base & freshness

- All PRs target `origin/main`. Before editing code, running `npm run build:data`, or capturing before/after screenshots, fetch `origin` and confirm your branch is based on current `origin/main` (not a stale or already-merged feature branch).
- Keep the project root checkout on `main`; do task work in a fresh worktree branched from `origin/main`.
