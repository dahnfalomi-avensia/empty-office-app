# Project instructions

## Branch and pull request workflow

1. Start each change on a new branch from `main`.
2. Before opening the pull request, run checks relevant to the change. For code changes, run `npm test` and `npm run typecheck`. Run the build for the affected app or scanner when the change affects its build or output.
3. Push the branch and open a pull request targeting `main`. Use the `pr` skill to write its description. Record which checks ran, their results, and why any applicable checks could not run.
4. Before merging, verify that all required GitHub checks have passed on the latest pull request commit. Resolve check failures before merging through the pull request.

Use the same format for pull request titles and commit subjects: `<type>: <short imperative summary>`. Choose a lowercase type that fits the change, such as `feat`, `fix`, `docs`, `refactor`, `test`, or `chore`.

Example: `docs: configure agent skills and PR workflow`.

## Agent skills

Use the relevant Matt Pocock skill when the work calls for it, including `diagnosing-bugs` for debugging, `tdd` for test-driven changes, and `code-review` for reviews.

- Before fetching, creating, or updating tracker items, read [the issue tracker guide](docs/agents/issue-tracker.md).
- Before triaging issues, read [the triage label mapping](docs/agents/triage-labels.md).
- Before domain-related exploration or output, read [the domain documentation guide](docs/agents/domain.md).

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
