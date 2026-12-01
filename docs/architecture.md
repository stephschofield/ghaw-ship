# Architecture and coverage

## Scope and evidence

The design was approved on December 1, 2026 for local implementation only.
Sources:

- [Claude Ship article](https://claude.com/resources/articles/introducing-claude-ship):
  contextual multi-agent review, adversarial validation, repair stewardship,
  policy approval, entrypoints, and controls.
- [gh-aw custom safe outputs](https://github.github.com/gh-aw/reference/custom-safe-outputs/):
  deterministic post-agent jobs and explicit mutation permissions.
- [gh-aw pull request outputs](https://github.github.com/gh-aw/reference/safe-outputs-pull-requests/):
  native review, approval, and branch-push capabilities.
- [gh-aw authentication](https://github.github.com/gh-aw/reference/auth/).
- [gh-aw cost controls](https://github.github.com/gh-aw/reference/cost-management/).
- [GitHub event and token rules](https://docs.github.com/en/actions/how-tos/writing-workflows/choosing-when-your-workflow-runs/triggering-a-workflow).

Implementation syntax was checked against the installed v1.2.2 compiler, its
schema, and versioned upstream references. The compiler takes precedence over
documentation examples that do not compile. In particular, trigger declarations,
strict mode, timeouts, and main permissions are explicit in each main source.
Custom safe jobs require nonempty input schemas. Their subprocesses have explicit
timeouts; the installed schema did not accept a per-custom-job timeout field.

## Components

| Component | Purpose |
|---|---|
| `.github/workflows/ship-events.yml` | No checkout, no secrets, no trusted artifacts. Signals PR/review changes. |
| `.github/workflows/ship-control.yml` | Runs trusted default-branch code; re-fetches evidence and authorizes work. |
| `ship-discover.md` and lock | Candidate discovery. Deep invokes it twice with different `pass` inputs. |
| `ship-validate.md` and lock | Fresh validation session. Every candidate gets exactly one disposition. |
| `ship-steward.md` and lock | Content-only repair proposals, separate test and publish jobs. Never approves or merges. |
| `shared/ship-agent.md` | Copilot, bounded runtime, read-only tools, no external agent network, staged outputs. |
| `.github/ghaw-ship/config.json` | Activation, publication gates, roles, scopes, limits, identities, test configuration. |
| `.github/ghaw-ship/policy.json` | Routine-change eligibility, checks with provider IDs, ownership and risk signals. |
| `.github/aw/actions-lock.json` | Native compiler-generated setup-action pin metadata. |
| `scripts/ghaw-ship/core.mjs` | Pure validation, authorization, policy, and state transitions. |
| `github.mjs` | Bounded GitHub evidence reads and compare-and-swap state ledger. |
| `controller.mjs` | Event admission, reconciliation, commands, deduplication, and reservations. |
| `worker.mjs` | Read-only pre-model admission and structured output validation. |
| `publisher.mjs` | Guarded COMMENT reviews, policy checks, and separately gated approval identity. |
| `repair.mjs` | Git-plumbing candidate generation, isolated tests, and append-only publication. |
| `ship.mjs` | Preview-first developer handoff to an existing PR. |
| `io.mjs` | Bounded regular-file JSON IO and captured Actions output. |

No separate application, database, dashboard, scheduler, or global installation
was added. TokenMasterX is unrelated to the deployed workers and remains local.

## Authority and data flow

1. A manual command or enrolled event reaches the controller on the default branch.
2. The controller reads the current trusted configuration and policy by immutable
   revision. It never trusts a policy file from the PR head.
3. API evidence is associated with repository, PR, head SHA, base SHA, policy blob
   SHA, and configuration blob SHA. The trusted workflow revision is also recorded.
4. Current permissions authenticate commands. Deterministic filters and durable
   reservations run before any model job.
5. Reusable gh-aw workers receive same-run evidence artifacts. They receive only
   read permissions and no repair or approver App keys.
6. Candidate discovery and validation use separate sessions. In Deep mode, the
   specialist does not receive primary discoveries. Different workflow inputs
   give the compiler's internal artifacts different prefixes.
7. Agent output is schema-validated and requires an affirmative threat verdict.
   Missing, skipped, warning, or failed detection cannot authorize custom output
   handling. Missing output or unavailable evidence is incomplete, not evidence
   that the change is clean.
8. Custom safe-output jobs re-fetch trusted policy, head/base, enrollment,
   commands, and durable state before acting.

Ordinary Actions owns orchestration because gh-aw is a single-agent execution
unit, not a native multi-stage waiting engine. Custom safe jobs are used instead
of unguarded native review/push outputs because this project must enforce its own
stop state, exact evidence binding, policy authority, and tested-tree receipt.
The controller's narrowly coded state writer is a separately scoped deterministic
mutation. Its token is repository-scoped; code enforces the state branch/path.

## Durable state and races

The dedicated `ghaw-ship-state` branch stores
`.github/ghaw-ship/state.json`. It is not created by compilation or an ordinary run.
Bootstrap is explicit and must never overwrite existing state.

The ledger uses `createCommitOnBranch` with `expectedHeadOid` for compare-and-swap.
It stores stop generations, command ordering, reservations, repair attempts, and
publication claims/receipts. Recognized rejected compare-and-swap conflicts retry
at most three times, only after proving that the ref moved. A moved ref alone
never authorizes retrying an ambiguous mutation. Missing state or ambiguous
writes fail closed. Mode changes advance the authority generation and invalidate
work admitted under the previous mode.

Claims atomically check the original admission and authority generation; an old
request cannot adopt a new generation after stop/resume or a mode change.
Only one publication claim can be active per PR. A stop immediately prevents new
claims; acknowledgement waits for the active writer to finish or be reconciled.
An already-submitted GitHub API operation cannot be atomically cancelled by a
later comment. An uncertain operation leaves the claim locked for human
reconciliation. It is never automatically retried after a lease timeout.

New revisions invalidate old evidence; new admissions supersede old requests.
No cancellation or concurrency setting is treated as a security boundary.
Pending Actions jobs can be superseded by Actions itself; unused reservations
are deliberately not refunded automatically. State loss cannot erase a stop
or reset the repair budget.

## Policy and approval

Observe mode produces an auditable decision, not an APPROVE review and not a
successful required policy check. Outcomes are `eligible`,
`human_review_required`, `incomplete`, `stale`, or `stopped`.

Routine eligibility initially means small documentation changes with configured
ownership, complete clean validated review, successful named/provider-bound
checks on the exact head, known repository rules, satisfied human requirements,
and confirmed mergeability. Native APPROVED status alone is not proof of human
review: current-head User approvals from currently authorized collaborators are
counted independently. Required code ownership additionally needs a configured
human owner approval and GitHub's native requirements to be satisfied.
Policy changes, unknown rules, unconfigured required
checks, forks, sensitive paths, and actionable findings cannot become routine
approvals.

Enforcement and actual approval are independent gates. An enforcement check is
useful as a merge gate only after GitHub rules actually require it. Actual
APPROVE publication additionally requires a separately installed approver App,
an expected identity different from both the PR author and the repair identity,
and satisfied human/CODEOWNERS requirements. Approval also requires verified
stale-review dismissal and a required `ghaw-ship/policy` check bound to the
GitHub Actions App, with a successful result on the current head.
The evaluator excludes its own result from prerequisite checks to avoid a
self-dependency; it cannot be listed in policy.requiredChecks.
No merge API exists in this project.
Neither automation may bypass repository protection.

## Repair boundaries

Repairs are limited to existing changed text files within configured prefixes.
No new files, file deletions, binary edits, submodules, or symlinked candidate
trees are automatically repaired. Those cases escalate rather than silently
dropping changes. The default denylist includes automation, policy, instructions,
and credential-related control files.

Candidate construction uses Git plumbing without checking out or executing
head code. Simple conflicts preserve both parents; signing and linear-history
requirements can prohibit that representation and cause escalation.

Tests execute in a separate read-only-permission job, inside a non-root
network-disabled, resource-limited container. Only the candidate workspace is
mounted read-only, not credentials, the Docker socket, or the receipt manifest.
The trusted wrapper restores and verifies regular-file Git modes after artifact
download, then records the tested tree, content digest, trusted command
digest, binding, and exit code. Raw untrusted test output is not uploaded.

Linear repairs use GitHub's expected-head commit API. Conflict repairs use an
append-only two-parent commit and a non-force ref update. Explanation, test
evidence, run identity, and undo instructions are in the published commit message.
An App identity is required for repair publication so normal push-triggered CI
is intended to run. This event behavior still requires live verification.

## Capability status

| Capability | Local coverage | Remaining limitation |
|---|---|---|
| Contextual review and levels | Implemented | Model quality and live context retrieval unverified. |
| Independent adversarial validation | Implemented | Model conclusions are not formal proofs. |
| CI/feedback stewardship | Implemented bounded path | CI allowlist and real diagnostics require repository-specific setup. |
| Conflict repair | Partial | Simple text conflicts only; ambiguous/signing/linear-history cases escalate. |
| Policy decisions | Implemented | Missing checks or rule access produce incomplete decisions. |
| Enforcement adapter | Implemented, dormant | GitHub plan, required-check rules, and settings need separate approval. |
| Actual approval | Implemented, dormant | Separate App identity and live self-approval/CODEOWNERS checks required. |
| Entrypoints and controls | Implemented | No proprietary native `/ship` integration. |
| Hard monthly billing cap | Unsupported natively | Requires authoritative external enforcement, not a prompt or local counter. |
| Automatic merging | Intentionally absent | Explicitly outside the approved design. |

Classic commit-status contexts without a verifiable check-run provider are not
silently treated as successful required checks. Configure supported check-run
identities or extend that evidence adapter under a reviewed change.

## Cost and observability

Quick/Standard/Deep have per-agent time, turn, and credit bounds. Threat detection
has its own credit cap. Model sessions are serialized by the engine concurrency
group, and the controller reserves at most ten primary-agent invocations per
rolling day across the repository. Repair attempts survive new bot commits.

gh-aw's daily credit guard is skipped for reusable/dispatched workflows, so it
is not claimed as this architecture's daily or monthly spending authority.
Reservations, per-run credit limits, and Actions timeouts are operational limits.
They are not settled invoice totals or a hard monthly budget. Usage may be absent
or estimated; no missing usage value is reported as zero actual spend.

Decision artifacts, workflow summaries, run URLs, and state receipts provide
audit evidence. Model usage remains available in compiler-generated usage
artifacts. No external observability infrastructure is provisioned.
