# Verification evidence

Date: December 1, 2026. Scope: local implementation only.

## Environment and commands

- Node v24.16.0.
- GitHub CLI 2.89.0.
- gh-aw v1.2.2.
- Docker daemon 29.7.2.
- Local cached probe image:
  `node@sha256:2c87ef9bd3c6a3bd4b472b4bec2ce9d16354b0c574f736c476489d09f560a203`.
- Actionlint 1.7.12 downloaded only into ignored `tests/.tools`, verified against
  official release SHA-256
  `6e7241b51e6817ea6a047693d8e6fed13b31819c9a0dd6c5a726e1592d22f6e9`.
  No global installation or PATH setting was changed.

From the repository root:

```powershell
$env:SHIP_TEST_IMAGE='node@sha256:2c87ef9bd3c6a3bd4b472b4bec2ce9d16354b0c574f736c476489d09f560a203'
node --test --test-reporter=tap
gh aw compile ship-discover --no-check-update
gh aw compile ship-validate --no-check-update
gh aw compile ship-steward --no-check-update
gh aw validate --no-check-update --json
node scripts/ghaw-ship/ship.mjs --pr 123
```

| Check | Result | Evidence |
|---|---|---|
| Full Node suite, including both container probes | 48 passed, 0 failed, 0 skipped | `verification/node-tests.tap` |
| Each of the three exact compile commands | Exit 0 | `verification/compile.txt` |
| Supported gh-aw validation | Three valid workflows; no errors or warnings | `verification/validate.json` |
| Node syntax checks | Production and test modules parse | Captured local command execution |
| Handwritten controller and event workflow actionlint | Exit 0 | Captured local command execution |
| Developer handoff preview | Printed command only, no dispatch | Captured local command execution |
| Standalone actionlint over generated locks | Compatibility findings, not a clean standalone lint | See below |

Without `SHIP_TEST_IMAGE`, the two explicit container probes are skipped rather
than downloading an image implicitly. The recorded full run selected an already
cached image and executed both probes. This does not configure the production
test image, which remains blank and must be approved separately.

## Test matrix

| Required scenario | Local proof |
|---|---|
| Clean PR and actionable findings | Policy fixtures distinguish eligible, human-review-required, and incomplete. Findings need evidence, severity, path, and line. |
| CI failures and bounded repair success/failure | Check failures, repair counters, real Git candidate construction, passing and failing isolated test execution, and failed-receipt blocking. |
| Merge conflicts and escalation | Real conflicting fixture branches produce a two-parent tree; oversized and signing-incompatible fixes reject. |
| Authorized/unauthorized feedback | Current-role checks, edited-command rejection, untrusted affiliation, and prior-feedback deduplication. |
| Stop/resume | Sticky generations, matching resume, and revocation before and after a publication claim. |
| Duplicate/concurrent/out-of-order work | Idempotent reservations, exclusive claims, expected-head state writes, ambiguous-response rejection, stale command ordering, and recursive workflow rejection. |
| New commits invalidate evidence | Head/base/policy/config/repository binding checks and publication rejection after a head change. |
| PR weakens policy | Actual mocked API flow reads policy only from the trusted default revision and classifies control-file changes for human review. |
| Forks and prompt injection | Automatic forks/repairs reject; injected prose does not grant authority or replace policy; nested instruction edits reject. |
| Missing credentials/checks and exhausted limits | Missing token constructor failure, unavailable/indeterminate check fixtures, pagination completeness failure, daily/repair limits. |
| Observe versus enforcement | COMMENT plus neutral observe status, no staged mutation, independent enforcement gates, and separate deduplication identities. |
| Identity and token-trigger limitations | Bot approvals do not satisfy human requirements; self-approval and wrong check-provider cases reject. Actual token-trigger behavior remains unverified. |
| Threat verdicts | Missing, skipped, warning, and failure verdicts reject at custom-output boundaries; only affirmative success proceeds. |
| Test isolation and artifact integrity | Real local container denies host credentials, network, root, writable source and Docker socket; tampered content rejects; Linux mode-loss simulation verifies restoration. |

Unit and mocked-API tests are not proof of GitHub's live behavior or model quality.
The local Git tests create disposable fixture repositories, never commits in
the implementation repository. The container-mode test uses a mock downstream
Docker command inside a real Linux container to isolate file-mode restoration;
the separate isolation test executes the real production container invocation.

## Generated workflow inspection

Inspection and tests cover:

- Read-only agent jobs and absence of repair/approver keys in them.
- Trusted helper checkout rather than PR-head execution.
- Read-only notification bridge with no secrets or trusted artifacts.
- Default staged outputs and explicitly disabled diagnostic issue reporters.
- Strict threat verdict handling, not merely a successful detection job.
- Separate repair preparation, read-only test job, and guarded publisher.
- Reusable caller permissions sufficient for each generated job.
- Separate approval and repair identities, with no merge path.
- Narrow agent networking, bounded tools, turns, time, and credits.

The compiler initially warned about new restricted App-key references. Their
uses were inspected: the pinned App-token action is repository-scoped, each key
is used only in its appropriate post-agent job, and staged mode prevents minting.
No key was created, read, logged, or configured. `--approve` was not used to waive
compiler review.

## Standalone actionlint compatibility

The current standalone release 1.7.12 reports 27 findings across generated locks,
covering compiler-emitted `concurrency.queue`, `cache-mode`, and `job.workflow_*`
context properties. These fields are documented by GitHub but absent from that
linter's schema:

- [Concurrency queue](https://docs.github.com/en/actions/how-tos/writing-workflows/choosing-when-your-workflow-runs/control-workflow-concurrency)
- [Cache modes](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)
- [Job workflow context](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts)

The two handwritten Actions workflows pass standalone actionlint. gh-aw's own
supported validation passes all three agent workflows. Generated safeguards were
not removed, locks were not hand-edited, and no broad lint suppression was added
to produce a green result. Individual zizmor/poutine executions are not claimed
because the gh-aw report did not emit independent scanner receipts.

## Live behaviors not verified

- Copilot entitlement, model access, actual review quality, and provider billing.
- GitHub Actions execution, reusable-workflow contexts, and artifact transfer.
- GitHub App installation identities and resulting push-triggered CI.
- Actual review/check publication, self-approval rejection, stale-review
  dismissal, CODEOWNERS satisfaction, or required-check enforcement.
- Private repository ruleset availability, currently blocked by the plan/access
  response observed in discovery.
- Durable state bootstrap and live concurrent GitHub state updates.
- Immediate stop behavior around a real in-flight API operation.
- Trust of same-repository workflow authors and any protected-environment or
  external-secret isolation needed before credentials are configured.

No commits were pushed, PRs opened, reviews/comments posted, workflows dispatched,
credentials configured, Apps installed, repository settings changed, or
unattended automation enabled.

The compiler also created `.github/aw/actions-lock.json`, containing its pinned
v1.2.2 setup-action revision. This auxiliary native gh-aw configuration remains
inside the repository. A cleanup command was rejected by the host; no alternate
deletion method was attempted. It is tool-generated metadata, not additional
application scaffolding or an activated workflow.
