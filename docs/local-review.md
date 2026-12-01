# Local review and resolution

## Review scope

A separate native review worker examined the implementation, generated job
boundaries, tests, and approved requirements. It returned six actionable
findings. The full Compound Engineering multi-agent pipeline did not complete:
that worker could not launch its own reviewer/merge/report agents. This is a
supplemental local review, not a claim that the full CE pipeline passed.

Code review: harness-native fallback. The implementation author validated and
fixed the separate worker's findings, with regression tests and a final manual
diff/requirements audit. No external peer inference or live GitHub write was used.

The [historical report](reviews/2026-12-01-local-readonly/report.md) records the
pre-fix source identity and original findings. Its archived snapshots are not
the current implementation. The resolution table below is the current record.

## Findings resolved locally

| Finding | Resolution | Verification |
|---|---|---|
| Old requests could acquire a claim after revocation | Claim CAS now validates the original generation, current request, and matching reservation atomically. | Controller regression rejects revocation before claim; the after-claim regression remains. |
| Custom output jobs trusted a green detection job rather than its verdict | Detection is strict, and output capture, publication, and testing require the affirmative `success` verdict. Missing, skipped, warning, and failure verdicts reject. | Worker regression plus generated `GH_AW_DETECTION_CONTINUE_ON_ERROR=false` assertions. |
| Nested instruction files were eligible for repair | Shared depth-independent control-path classification protects instructions and control directories in both snapshots and repair validation. | Nested AGENTS, CLAUDE, SKILL, and `.github` repair cases reject. |
| Comment-only reviews erased human approvals | Only decisive review states participate in latest-opinion reconstruction. Current-head, permission, and dismissal checks remain. | Authorized approval followed by COMMENTED remains valid; stale approval still rejects. |
| Observation receipts suppressed enforcement | Publication keys now include effective mode and concrete review/check effects. | Same-head observe-to-enforce test produces the required policy check. |
| Artifact transport lost executable modes | After validating file identity and bytes, the test wrapper restores and verifies trusted regular-file Git modes before execution. | Linux container simulates permission loss and proves 100755/100644 restoration and executable behavior. |

Five behavioral reproductions were observed failing before the fixes and passing
afterward. The executable-mode issue was supported by the pinned artifact
action's documented transport behavior; the added Linux regression tests the
fix. No claim is made that an actual GitHub artifact round trip was executed.

Earlier local checks also caught and fixed ambiguous state retry, repeated
feedback repair, human-versus-bot approval counting, missing stale-approval
requirements, automatic diagnostic issue creation, and reusable permission
ceilings. No justified reported defect remains intentionally deferred.

## Remaining verification boundaries

The final fixes were tested and inspected locally, not independently re-reviewed
by another complete multi-agent panel. Live Actions identities, events, provider
inference, artifact transport, and repository protection remain rollout checks
requiring separate approval. See [verification](verification.md) and
[operations](operations.md).
