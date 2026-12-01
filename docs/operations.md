# Setup and operations

## Approval boundaries

The user approved local implementation and verification only. The following
remain separate actions requiring explicit approval:

- Publishing commits or PRs, posting reviews/comments, or dispatching a workflow.
- Credentials, App installation, repository variables/settings, and branch rules.
- Paid inference and unattended activation.
- Enforced policy checks, actual approval, or merging.

Compilation is not activation. Do not remove safeguards to make a run succeed.

## Required credentials and permissions

| Name | Purpose | Scope |
|---|---|---|
| `GITHUB_TOKEN` | Platform-provided read access; state and output jobs explicitly request additional permissions | Agent jobs remain read-only. State writers need contents write. Review publisher needs PR/checks write. |
| `COPILOT_GITHUB_TOKEN` | Approved GitHub Copilot inference | Copilot Requests permission and an entitled account. Do not use a broad repo-write PAT merely for inference. |
| `SHIP_REPAIR_APP_PRIVATE_KEY` | Future dedicated repair App | Installed only on this repository; Contents write. The agent never receives it. |
| `SHIP_APPROVER_APP_PRIVATE_KEY` | Future separate approver App | Installed only on this repository; Pull requests write. The agent and steward never receive it. |

App IDs use `SHIP_REPAIR_APP_ID` and `SHIP_APPROVER_APP_ID` repository variables,
not secret values embedded in files. Configure expected bot logins separately
in the trusted configuration. The App identities must be distinct.

This is a personally owned repository. Organization-billed
`copilot-requests: write` is not assumed to be available. Inference entitlement,
model access, and provider data handling must be approved and tested separately.

Repository workflow authors are a separate trust boundary. `permissions: {}`
on the notification bridge limits its declared token, but is not a guarantee
against a same-repository writer deliberately changing the workflow to request
repository secrets. Before adding credentials, verify who can author and invoke
workflows. Do not activate with untrusted same-repository workflow authors.
Default-branch-restricted protected environments or an external secret broker
require separately reviewed credential wiring and repository settings; that
isolation is not provisioned here. Fork restrictions and the credential-free
test container do not replace this control-plane trust requirement.
See GitHub's [secure-use guidance](https://docs.github.com/en/actions/reference/security/secure-use)
and [environment-secret controls](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments).

## Initial rollout, with approval

1. Review and publish the Markdown sources, generated locks, helpers, tests, and
   documentation. Keep `config.enabled: false`, every publication flag false,
   `approvalMode: observe`, and shared `safe-outputs.staged: true`.
2. Review the compiler's action pins and restricted-secret declarations. Configure
   only the inference credential needed for the initial observe-only experiment.
   Do not install repair or approver Apps yet.
3. Create `ghaw-ship-state` from the reviewed default-branch commit. On that
   branch only, add `.github/ghaw-ship/state.json` with the exact contents of
   `.github/ghaw-ship/state-template.json`. Never replace an existing ledger or
   bootstrap from PR-head code. Review and protect this control branch where the
   GitHub plan permits it.
4. Set an appropriate label enrollment policy. Default labels are `ghaw-ship`
   and the additional opt-in `ghaw-ship:repair`.
5. Configure actual required checks as `{name, appId}` entries in trusted policy.
   Leave an empty list only if intentionally accepting incomplete decisions.
   Verify ownership and human/CODEOWNERS requirements. Do not list
   `ghaw-ship/policy` itself in `policy.requiredChecks`; it is configured in
   GitHub branch rules when enforcement is promoted.
6. Enroll CI workflow names in BOTH `config.ciWorkflows` and the controller's
   static `workflow_run.workflows` trigger. Never add an unbounded workflow wildcard.
7. Configure a reviewed digest-pinned container image and a fixed test command
   suitable for the application. The checked-in image is empty intentionally.
   It must include required test tools. Tests needing services, credentials, or
   network access require a separately reviewed isolation design, not looser flags.
8. After paid inference is explicitly approved, set `config.enabled: true` and
   the repository variable `GHAW_SHIP_ENABLED=true`. Keep publication off and
   staged mode on. Request one manual review of an enrolled disposable PR.
9. Inspect artifacts, findings, policy reasons, usage, and actual job permissions.
   Then separately approve a small automatic event rollout.

No schedule or background polling service is created.

## Promotion gates

Before any visible publication:

- Observe clean, actionable, incomplete, duplicate, stale, and stopped cases.
- Demonstrate that unsupported/unauthorized commands start no model or mutation.
- Verify same-run artifact provenance and exact SHA binding on GitHub.
- Exercise stop while a publisher is pending and while a write is in flight.
- Confirm token usage and an affordable run ceiling from actual evidence.
- Confirm private-repository rule availability. The discovery API returned a
  GitHub Pro/public-visibility requirement; this is unresolved, not waived.

Review publication requires `config.publication.reviews`, the repository variable
`GHAW_SHIP_PUBLICATION=true`, and an explicitly reviewed change turning off
shared staged outputs, followed by recompilation.

Repair publication additionally requires `config.publication.repairs`,
`GHAW_SHIP_REPAIRS=true`, a configured repair App/login, a repair enrollment label,
known repository rules, configured follow-up CI, and a matching isolated test
receipt. Verify that an App-authored commit actually triggers every intended
check. Do not substitute `GITHUB_TOKEN` or empty commits without a reviewed plan.

Enforcement additionally requires `approvalMode: enforce`,
`config.publication.checks`, and `GHAW_SHIP_ENFORCEMENT=true`. Configure the
`ghaw-ship/policy` check as required only after proving failure and stale-result
behavior. Observe uses `ghaw-ship/observe`, never an approving status.

Actual approval additionally requires `config.publication.approvals`,
`GHAW_SHIP_APPROVAL=true`, and the separately configured approver App/login.
Require stale-review dismissal and bind the required `ghaw-ship/policy` check
to the GitHub Actions App (ID 15368), not any arbitrary provider.
Validate GitHub identity, self-approval restrictions, stale-review dismissal,
CODEOWNERS, required human approvals, and required checks on disposable PRs.
An automated approval does not grant permission to merge.

## Stop, resume, and disable

`/ghaw-ship stop` requires current maintain/admin permission by default. The
controller records a sticky generation in durable state. The workflow summary
distinguishes a requested stop from an acknowledged stop. An in-flight API
operation can finish before acknowledgement; acknowledgement is never claimed
while its outcome is uncertain.

Resume with `/ghaw-ship resume N`, where N is the current acknowledged generation.
Resume cannot reset attempt limits, grant publication permissions, or strengthen
the trusted operating mode. Old or edited commands are not new authority.

For emergency disable:

1. Turn off `GHAW_SHIP_ENABLED`, `GHAW_SHIP_PUBLICATION`, `GHAW_SHIP_REPAIRS`,
   `GHAW_SHIP_APPROVAL`, and `GHAW_SHIP_ENFORCEMENT`.
2. Set trusted configuration back to disabled/observe/no publication.
3. Stop new runs. Reconcile any active publisher before cancelling it or treating
   it as finished. Cancellation alone is not proof that no write occurred.
4. Preserve the state branch and artifacts. Do not delete the ledger to restart.

An uncertain publication keeps `activeWrite` locked. An authorized operator must
inspect the referenced run, exact commit/review/check identity, and current PR
head, then record a verified receipt through a separately approved state repair.
Do not clear it merely because a timeout elapsed. Automatic reconciliation of
ambiguous external writes is deliberately not claimed.

## Rollback

Disable first. Revert an unwanted ordinary repair commit with a normal revert
commit. Revert a two-parent conflict repair using parent 1, after reviewing the
effect. Do not force-push, rewrite history, or revert unrelated human work.

Revert workflow/configuration changes through a reviewed change and regenerate
locks from the reverted Markdown. Preserve audit evidence and existing stops.
If an actual approval must be withdrawn, an authorized human must use GitHub's
review controls; deleting a local artifact does not revoke a GitHub review.

## Windows behavior

All local subprocesses use captured execution with `windowsHide: true`, no shell
interpolation, and explicit timeouts. No scheduled task, visible terminal,
background browser, account change, or system setting change is required.
