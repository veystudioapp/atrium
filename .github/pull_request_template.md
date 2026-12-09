## What this is for

<!-- The diff says what the change does. Say what it is for: the problem, the bug, the thing that was awkward. One or two sentences is plenty. -->

## Notes for the reviewer

<!-- Optional: an approach you rejected, a place you were unsure, a follow-up you deliberately left out. -->

## Checklist

- [ ] `pnpm run hygiene`, `pnpm run oxlint <changed files>` and `pnpm run compile` pass locally (what CI runs)
- [ ] If this touches packaging (`build/`, `product.json`), the Release workflow was run by hand (`workflow_dispatch`) and its installers start
- [ ] No scratch files, and no unrelated formatting churn
