# GitHub Issues

Issues and specs live in `dahnfalomi-avensia/empty-office-app`. Pass `--repo dahnfalomi-avensia/empty-office-app` to `gh` issue and label commands so the target is explicit.

## Conventions

- Read an issue with `gh issue view <number> --repo dahnfalomi-avensia/empty-office-app --json number,title,body,labels,comments`. Use `gh issue list --repo dahnfalomi-avensia/empty-office-app` with the relevant state and label filters to find issues.
- Publish a spec or ticket with `gh issue create --repo dahnfalomi-avensia/empty-office-app --title "<title>" --body-file <file>`.
- Use GitHub sub-issues for parent-child relationships and native issue dependencies for blockers. If those features are unavailable, link to the parent with `Part of #<number>` and record blockers with `Blocked by: #<number>` in the issue body.
- A ticket is ready to start when all its blockers are closed.
- Use the [triage label mapping](triage-labels.md) for label names.

## Pull requests as a triage surface

**PRs as a request surface: no.**

Pull requests use the repository's review workflow. Use the `pr` skill to write their descriptions.
