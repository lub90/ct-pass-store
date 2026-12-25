## Project settings

- Issue tracker: GitHub issues
- Merge mode: pull request
- Pushing: only when the owner says so
- CI: GitHub Actions

## Development workflow (Superpowers + review gates)

This project uses the review-gates workflow: load the `review-gates` skill at the start of feature work, when writing a plan, after each "(point A)" task and before finishing a development branch, and follow it.

If the `review-gates` skill is not available (it lives in the maintainer's user-level Claude configuration), follow the process in CONTRIBUTING.md, section "Development workflow", which describes the same steps.

Project overrides:
- The skill's default paths apply unchanged: `docs/threat-model.md`, `docs/specs/` (with `<topic>-design.md` and `<topic>-plan.md` for work in progress) and `docs/architecture.md`.
- `security-reviewer` and `test-reviewer` in `.claude/agents/` are this project's own versions and replace the user-level agents of the same name. The security-reviewer's write guard is `.claude/hooks/only-threat-model-writes.sh`.
