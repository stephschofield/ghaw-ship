# Local read-only review

This is the historical pre-fix report. All six findings were subsequently
addressed locally; see [the resolution record](../../local-review.md).
The original verdict and source manifests below are preserved as audit evidence.

**Verdict: Not ready. Six remaining findings: three P1, three P2.**

This is a completed supplemental single-context review, **not a completed CE multi-agent review**. The requested full `ce-code-review mode:agent` pipeline could not run because this host exposes no native subagent launcher. External review routes were prohibited and were not used. No independent reviewer, merge leaf, or report leaf is claimed.

## Reviewed revision

- Repository: `C:\Users\sschofield\repos\ghaw-ship`
- Base and HEAD: `9d33c94ccd3d1d0b55d15348745dd54bec9fed71`
- Branch: `codex/ghaw-ship-local`
- The implementation is untracked. The CE helper's zero-line Git diff was not treated as an empty review.
- Final source identity: `C:\Users\sschofield\repos\ghaw-ship\docs\reviews\2026-12-01-local-readonly\source-manifest-final.json`. No file in that manifest drifted at the final check.
- Requirements: `C:\Users\sschofield\.codex\attachments\b39ef0d3-dc97-4b94-a304-1afbb2502fe0\pasted-text-1.txt`.
- Approved design: `C:\Users\sschofield\repos\ghaw-ship\docs\architecture.md` and `C:\Users\sschofield\repos\ghaw-ship\docs\operations.md`.

The final review includes the main agent's notified human-review, stale-approval, policy self-dependency, permission-ceiling, and review-depth fixes. Findings below are against that updated source, not the initial snapshot.

## Remaining findings

### 1. P1: A revoked request can acquire a write claim in the new generation

**Location:** `C:\Users\sschofield\repos\ghaw-ship\scripts\ghaw-ship\publisher.mjs:21-29`; `C:\Users\sschofield\repos\ghaw-ship\scripts\ghaw-ship\core.mjs:195-206`.

Motivating line:

```js
state.activeWrite = { ...operation, generation: state.generation, at: now };
```

`publicationContext()` checks `request.generation`, but the later CAS reducer that creates the claim does not. If an authorized `mode observe` arrives after that check and before `claimWrite()`, the old enforcing request acquires the new generation. `guardWrite()` compares this freshly copied generation to itself and permits the write. A completed stop/resume cycle in the same interval has the same problem.

**Reproduced:** request generation 0, current generation 1, current mode `observe`, and one synthetic publication operation executed. The existing passing test covers a mode change *after* claiming, not this interval.

**Fix:** carry the request's generation into the operation and validate it, together with current admission/reservation, inside the CAS claim reducer. Do not silently adopt a later generation.

### 2. P1: Custom output jobs ignore negative or unavailable threat verdicts

**Location:** `C:\Users\sschofield\repos\ghaw-ship\scripts\ghaw-ship\worker.mjs:47-58`; `C:\Users\sschofield\repos\ghaw-ship\.github\workflows\ship-steward.lock.yml:2144-2154,2209-2211,2313-2315`.

Generated gate:

```yaml
needs.detection.result == 'success'
```

The generated detection execution and conclusion steps use `continue-on-error: true`; they also pass `GH_AW_DETECTION_CONTINUE_ON_ERROR: "true"`. A successful detection *job* therefore does not prove a clean verdict. Custom jobs receive `GH_AW_DETECTION_CONCLUSION`, but capture, repair, and publication helpers never inspect it. These custom writers can continue with an otherwise valid output when detection reports a threat or cannot establish a verdict.

**Reproduced:** `capture()` accepted and persisted a complete report with `GH_AW_DETECTION_CONCLUSION=failure`. Generated job conditions allow the corresponding successful-job/negative-verdict combination. This was not a live threat-detection execution.

**Fix:** require a documented, affirmative detection verdict at the deterministic output boundary, including missing-verdict rejection. Check generated conditions after any compiler-level change; staged mode and report-as-issue suppression are not verdict gates.

### 3. P1: The repair allowlist still permits nested instruction-file edits

**Location:** `C:\Users\sschofield\repos\ghaw-ship\scripts\ghaw-ship\core.mjs:231-238`; `C:\Users\sschofield\repos\ghaw-ship\.github\ghaw-ship\config.json:31-32`.

Motivating lines:

```js
requireThat(config.repairPrefixes.some(prefix => matchesPrefix(change.path, prefix)) &&
  !config.protectedPrefixes.some(prefix => matchesPrefix(change.path, prefix)), 'Repair touches a protected or unapproved path');
```

The default `docs/`, `src/`, `lib/`, and `tests/` prefixes allow nested instruction files. The protected `AGENTS.md` entry matches only the root file. For example, an existing changed `docs/AGENTS.md` passes repair validation even though the snapshot correctly marks it `controlsChanged: true`. Neither repair construction nor publication subsequently rejects that control change. This violates the approved restriction on repairing instruction/control files.

**Reproduced:** a content replacement for `docs/AGENTS.md`, with the expected blob and `controlsChanged: true`, was accepted by `validateProposal()`.

**Fix:** share a path-level control-file predicate between snapshot classification and repair validation. Apply it at every directory depth. Do not rely solely on root-level prefix entries or an agent's prose instructions.

### 4. P2: A comment-only review erases an otherwise valid human approval

**Location:** `C:\Users\sschofield\repos\ghaw-ship\scripts\ghaw-ship\github.mjs:104-112`.

Motivating line:

```js
if ((latest.get(review.user.login)?.id ?? 0) < review.id) latest.set(review.user.login, review);
```

The revised adapter excludes `PENDING` but lets `COMMENTED` replace an earlier `APPROVED` review from the same user. A non-decisive comment is not a request-changes review or a dismissal. With an authorized current-head approval followed by a comment-only review, and native `reviewDecision: APPROVED`, the adapter incorrectly drops the human approver and blocks eligibility.

**Reproduced:** `humanRequirementsSatisfied` changed from `true` to `false` after adding that comment-only review to the mocked API evidence.

**Fix:** reconstruct the latest effective opinion, preserving dismissal/change-request semantics, rather than taking the newest review of any non-pending state. Keep current-head and current-permission checks.

### 5. P2: An observation receipt suppresses subsequent enforcement publication

**Location:** `C:\Users\sschofield\repos\ghaw-ship\scripts\ghaw-ship\publisher.mjs:72-73`.

Motivating line:

```js
const key = `review:${digest({ binding: decision.binding, findings: review.findings, outcome: decision.outcome })}`;
```

The publication key omits the effective mode and output check identity. Under trusted `approvalMode: enforce`, a PR can first use its permitted `observe` override and publish a neutral `ghaw-ship/observe` check. After an authorized return to enforcement and a new valid admission for the unchanged head, the same findings/outcome produce the same key. Publication returns early, so `ghaw-ship/policy` is never created. The new actual-approval guard then correctly refuses approval, leaving promotion stuck.

**Reproduced through `publishReview()`:** first decision `observe`, second decision `enforce`, zero second-publication writes, and no policy check written. The probe updated the request and ledger generations together.

**Fix:** deduplicate each concrete publication effect, or at least include effective enforcement/check identity and mode. An observation must not fulfill an enforcement receipt.

### 6. P2: Artifact transfer loses executable modes before repair verification

**Location:** `C:\Users\sschofield\repos\ghaw-ship\.github\workflows\ship-steward.md:81-90,116-124`; `C:\Users\sschofield\repos\ghaw-ship\scripts\ghaw-ship\repair.mjs:128-147`.

Motivating integrity check:

```js
requireThat(digest((await readFile(full)).toString('base64')) === expected.get(path).digest, 'Candidate file integrity failed');
```

Candidate construction preserves Git modes, including `100755`, but uploads the workspace as ordinary artifact files. The pinned upload-artifact implementation documents that this transport does not preserve file permissions. After download, executable source files become non-executable. `checkWorkspace()` verifies names and bytes only, and the test job never restores modes from the manifest. Consequently the receipt can name a Git tree that is not the tree's executable behavior actually tested; ordinary script-invoking tests can also fail needlessly.

**Evidence:** static source plus the pinned action's Permission Loss documentation, captured in the reference artifact. No Linux/container execution or live artifact round trip was performed.

**Fix:** preserve the workspace in a mode-preserving archive, or restore and verify approved regular-file modes from the trusted candidate manifest before testing. Include an executable fixture across the actual upload/download boundary.

## Resolved or independently reconfirmed

- Bot-only aggregate approval is no longer accepted as human approval. Current-head, current write/maintain/admin permission, PR-author exclusion, native decision, and configured human-owner gates are present. The comment-only case above remains.
- Actual approval now requires stale-review dismissal, a required provider-bound policy check, and that check's current-head success. Negative stale-dismissal and wrong-provider fixtures pass. The App ID's live verification was reported by the main agent, not independently performed here.
- The policy evaluator no longer requires its own previous success. The direct probe now returns `eligible` with its own check absent or failed, provided the independent prerequisites are satisfied. Actual approval still requires the resulting successful check.
- Generated conclusion jobs are read-only, diagnostic issue creation is disabled, and reusable caller permission-ceiling tests pass. The intermediate assertion matching explanatory `copilot-requests: write` prose was fixed and is not retained as a finding.
- Ambiguous state writes, including unrelated ref movement after a lost response, are not retried. The relevant tests pass.
- Repeated consumed feedback on a follow-up head takes review rather than automatically consuming another repair attempt. The test passes.
- Mode changes after a claim revoke that claim. Finding 1 concerns the separate interval before claim creation.
- Selected review depth is now included in worker context and referenced by the discovery prompt.

## Verification and coverage

The final frozen source passed all **38** tests in the five explicitly selected suites:

```text
node --test tests/core.test.mjs tests/controller.test.mjs tests/github.test.mjs tests/publication.test.mjs tests/workflows.test.mjs
```

They ran in the review-owned snapshot so fixture writes did not touch the production checkout's tests. The snapshot is now archived, not expanded.

Additional synthetic probes reproduce findings 1-5 against the updated production modules without real network access. The files are deliberately not named as discoverable Node tests:

- `C:\Users\sschofield\repos\ghaw-ship\docs\reviews\2026-12-01-local-readonly\verify-current.mjs`
- `C:\Users\sschofield\repos\ghaw-ship\docs\reviews\2026-12-01-local-readonly\publication-probe.mjs`
- Corresponding result JSON files and `unit-tests-final.txt` are beside this report.

Coverage included every production helper, configuration/policy, authored workflow, test source, README, and both approved design documents. Generated-lock inspection targeted permissions, callers, secrets, checkout refs, artifact flow, detection, custom mutation jobs, and test/publication dependencies. This is not a claim that every generated runtime command or upstream action implementation was exhaustively audited.

The repair and container tests were read but not executed here. Repair fixtures create/stage/commit synthetic Git repositories, which this review conservatively excluded under the explicit no-staging/no-commits restriction. No cached test image was selected. No compile/validate rerun, Docker execution, live GitHub/API mutation, Actions dispatch, credential access, paid inference, global install, external peer CLI, staging, commit, or push was performed.

## Artifact cleanup

The initial and final snapshots are retained only as hash-verified ZIP archives. Their expanded files were removed using exact file paths; only their verified-empty directories were then removed. Recursive shell deletion was rejected by the host, so no recursive deletion is claimed.

After cleanup, a default-discovery run with one selected inert test found only the seven real repository test modules and no review snapshots:

```text
node --test --test-name-pattern "checked-in configuration is inert and valid" --test-reporter=tap
```

This verifies discovery cleanup, not a second unrestricted full-suite run. Production, tests, workflows, configuration, and README were not edited by this review. All review-owned writes remain under `C:\Users\sschofield\repos\ghaw-ship\docs\reviews\2026-12-01-local-readonly`.
