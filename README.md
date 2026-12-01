<p align="center">
  <img src="docs/assets/ghaw-ship-hero.png" alt="ghaw-ship product illustration: contextual review, independent validation, bounded repair, and repository-owned policy." width="1280">
</p>

<h1 align="center">ghaw-ship</h1>

<p align="center">
  <strong>Contextual code review. Bounded PR repair. Policy decisions you can inspect.</strong>
</p>

<p align="center">
  <img alt="Status: local preview" src="https://img.shields.io/badge/status-local_preview-F0B45A?style=flat-square">
  <img alt="GitHub Agentic Workflows 1.2.2" src="https://img.shields.io/badge/gh--aw-1.2.2-58A6FF?style=flat-square">
  <img alt="Engine: GitHub Copilot" src="https://img.shields.io/badge/engine-GitHub_Copilot-8B9EFF?style=flat-square">
  <img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-7BD6A2?style=flat-square">
  <img alt="Default: observe only" src="https://img.shields.io/badge/default-observe_only-65D8CC?style=flat-square">
  <img alt="Auto-merge: not implemented" src="https://img.shields.io/badge/auto--merge-none-AAB8CC?style=flat-square">
</p>

<p align="center">
  <a href="#what-it-does">Features</a> ·
  <a href="#try-it-locally">Local setup</a> ·
  <a href="#commands">Commands</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/operations.md">Rollout guide</a>
</p>

**ghaw-ship** is a repository-owned PR review and repair system built on
[GitHub Agentic Workflows](https://github.github.com/gh-aw/). It separates finding
potential problems, validating the evidence, proposing repairs, and deciding what
repository policy permits. The workflow definitions, policy, limits, and control
code live in the repository.

> [!IMPORTANT]
> **Local preview, not an activated service.** The checked-in configuration is
> disabled, safe outputs are staged, approval decisions are observe-only, and all
> publication gates are off. Live inference, GitHub event behavior, and production
> readiness have not been established. There is no auto-merge implementation.
> Review the [rollout gates](docs/operations.md#promotion-gates) and
> [local review](docs/reviews/2026-12-01-local-readonly/report.md) before activation.

## What it does

| Capability | How it works |
| --- | --- |
| **Contextual review** | Examines the diff and relevant surrounding code, with Quick, Standard, and Deep profiles. |
| **Independent validation** | A fresh agent session challenges candidate findings before they become review conclusions. Deep adds an independent specialist discovery pass. |
| **Bounded PR repair** | Proposes changes for CI failures, actionable feedback, and simple text conflicts. Separate testing and publication jobs keep a proposal distinct from permission to write. |
| **Policy decisions** | Deterministic code evaluates validated findings, current checks, ownership, repository rules, and the exact PR revision. |
| **Repository controls** | Label enrollment, authenticated commands, durable stop/resume state, and run and repair limits govern admission and publication. |

These are local implementation capabilities, not claims about live review
quality or deployment readiness. Complex conflicts and unsupported changes
require human review.

## How it works

Three agent workflows handle analysis. Two ordinary Actions workflows handle
events and orchestration.

| Workflow | Responsibility |
| --- | --- |
| [`ship-events`](.github/workflows/ship-events.yml) | Signals PR and review events without checking out code or receiving secrets. |
| [`ship-control`](.github/workflows/ship-control.yml) | Re-fetches authoritative GitHub data, authorizes requests, reserves budgets, and orchestrates work. |
| [`ship-discover`](.github/workflows/ship-discover.md) | Produces structured candidate findings from the diff and surrounding code. |
| [`ship-validate`](.github/workflows/ship-validate.md) | Independently validates findings; separate guarded jobs evaluate policy and publish authorized results. |
| [`ship-steward`](.github/workflows/ship-steward.md) | Produces bounded repair proposals, with separate isolated verification and guarded publication. Never approves or merges. |

Agent workflows are authored in Markdown and compiled to checked-in `.lock.yml`
files. The configured engine is **GitHub Copilot**, using GitHub Copilot inference
and the `gpt-5.4` model selector. Model access and entitlement require separate
verification.

There is no hosted dashboard or application server to install.

## Review depth

| Profile | Review scope | Discovery passes | Per-agent limits |
| --- | --- | --- | --- |
| **Quick** | Focused review of the change | 1 | 5 minutes, 20 turns, 25 AI Credits |
| **Standard** | Change plus relevant callers and tests | 1 | 10 minutes, 40 turns, 75 AI Credits |
| **Deep** | Adds an independent specialist review | 2 | 20 minutes, 60 turns, 150 AI Credits |

Every profile includes a separate validation session. Limits are configured in
[`config.json`](.github/ghaw-ship/config.json). They are per-agent ceilings, not
total review costs or pricing estimates. The controller also limits primary-agent
invocations to 10 per rolling day across the repository. Threat detection has its
own credit cap. These controls are **not a hard monthly billing cap**.

## Safety and control

- **Read-only agents.** Agent jobs do not receive repair or approver credentials.
  Separate deterministic jobs handle authorized mutations.
- **Trusted policy.** Configuration and policy come from a trusted default-branch
  revision, not the PR being reviewed.
- **Revision-bound evidence.** Decisions bind to the repository, PR, head, base,
  policy, and configuration revisions. Publication paths recheck freshness.
- **Explicit enrollment.** Default review coverage is label-enrolled, non-draft,
  same-repository PRs. Forks are restricted to explicitly requested review.
- **Limited repairs.** Defaults allow up to five files and 200 changed lines per
  attempt, one attempt per head, and two per PR episode. Bot commits do not reset
  the episode. Unsupported files or conflicts escalate.
- **Separate authority.** Observation, review publication, repair publication,
  enforcement, and actual approval are separate gates. Actual approval requires
  a separate approver identity and satisfied repository requirements.
- **Persistent stop state.** Stop and resume use a durable state ledger. A comment
  cannot cancel an API write already submitted; an uncertain write requires
  reconciliation before stop acknowledgement.

These controls require verification before rollout. An `eligible` observation
is **not** a GitHub approval, and a bot approval never grants permission to merge.

## Try it locally

### Prerequisites

- Node.js **24**
- Git and the GitHub CLI (`gh`)
- GitHub Agentic Workflows extension **v1.2.2**
- Docker only for the optional container-isolation probe

The local checks below do not need an inference credential or activate the
workflows. From the repository root, run:

```powershell
# Scope discovery to this project's tests, not local tooling or review snapshots.
$testFiles = Get-ChildItem -LiteralPath tests -Filter '*.test.mjs' -File |
  Select-Object -ExpandProperty FullName
node --test @testFiles

# Compile the Markdown sources and validate the generated workflows.
gh aw compile ship-discover --no-check-update
gh aw compile ship-validate --no-check-update
gh aw compile ship-steward --no-check-update
gh aw validate --no-check-update

# Preview a review handoff without dispatching anything.
node scripts/ghaw-ship/ship.mjs --pr 123 --depth standard
```

Tests use local fixtures, mocked GitHub responses, and temporary Git repositories.
The container-isolation probe is skipped unless `SHIP_TEST_IMAGE` selects a
reviewed, cached, digest-pinned image. Compiler validation also needs the linters
reported by `gh aw validate`. Compilation regenerates lock files, so review
those changes before committing. Local checks do not prove live integration or
model quality.

The handoff command is **preview-only by default**. It does not commit, push,
create a PR, or dispatch a workflow.

### Before a live run

Follow [Setup and operations](docs/operations.md). Deployment requires explicit
approval and repository-specific configuration: inference access, the state
branch, enrollment labels, CI identities, repository rules, and test isolation.
Repair and approval identities are configured only when those capabilities are
separately approved.

After rollout is approved, `--execute` dispatches the controller for an existing
PR. It does not bypass enrollment, authorization, or publication gates.

## Commands

Repository-defined comments are available after rollout:

| Comment | Request |
| --- | --- |
| `/ghaw-ship review quick` | Focused review and validation. |
| `/ghaw-ship review standard` | Contextual review and validation. |
| `/ghaw-ship review deep` | Review with an additional independent discovery pass. |
| `/ghaw-ship repair` | A bounded repair attempt, subject to repair enrollment and gates. |
| `/ghaw-ship steer investigate the failed parser assertion` | Additional diagnostic direction, without changing permissions or policy. |
| `/ghaw-ship stop` | Stop new work and reconcile any active publication. |
| `/ghaw-ship resume N` | Resume the current acknowledged stop generation, replacing `N` with its number. |
| `/ghaw-ship mode observe` | Request observe-only policy decisions. |

Commands are authenticated against current repository permissions. By default,
review requests require write, maintain, or admin access; control commands require
maintain or admin access. A comment is not a permission grant. Old or edited
commands cannot provide new authority.

Use your normal commit, push, and PR workflow to submit changes. ghaw-ship does
not add a native `/ship` integration or silently publish local work.

## Repository guide

| Path | Contents |
| --- | --- |
| [`.github/workflows/`](.github/workflows/) | Agent workflow sources, generated locks, and event/control workflows. |
| [`.github/ghaw-ship/config.json`](.github/ghaw-ship/config.json) | Activation, publication gates, profiles, scopes, identities, and limits. |
| [`.github/ghaw-ship/policy.json`](.github/ghaw-ship/policy.json) | Routine-change criteria, required checks, ownership, and sensitive paths. |
| [`scripts/ghaw-ship/`](scripts/ghaw-ship/) | Controller, policy and state logic, publishers, repair tooling, and CLI handoff. |
| [`tests/`](tests/) | Deterministic tests and optional container probes. |
| [`docs/architecture.md`](docs/architecture.md) | Trust boundaries, state coordination, capability coverage, and limitations. |
| [`docs/operations.md`](docs/operations.md) | Credentials, rollout, promotion, stop, disable, and rollback. |

This is an independent, repository-owned implementation. It does not claim
Claude Ship branding, proprietary behavior, or equivalent review performance.
