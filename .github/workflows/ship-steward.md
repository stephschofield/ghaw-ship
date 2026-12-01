---
name: Ship steward
strict: true
permissions:
  contents: read
  actions: read
  issues: read
  pull-requests: read
timeout-minutes: ${{ inputs.minutes }}
on:
  workflow_call:
    inputs:
      minutes:
        type: number
        required: true
      turns:
        type: number
        required: true
      credits:
        type: number
        required: true
    secrets:
      COPILOT_GITHUB_TOKEN:
        required: true
      SHIP_REPAIR_APP_PRIVATE_KEY:
        required: false
  report-blocked-version: false
description: Propose bounded CI, feedback, and conflict repairs with isolated verification.
intent: Reduce PR repair effort without acquiring approval or merge authority.
imports:
  - shared/ship-agent.md
steps:
  - name: Validate repair admission before model work
    env:
      GH_TOKEN: ${{ github.token }}
      GHAW_SHIP_ENABLED: ${{ vars.GHAW_SHIP_ENABLED }}
      SHIP_PHASE: steward
    run: node scripts/ghaw-ship/worker.mjs inputs
safe-outputs:
  jobs:
    propose-repair:
      description: Validate and prepare one bounded content-only repair proposal.
      runs-on: ubuntu-latest
      permissions:
        contents: write
        actions: read
        issues: read
        pull-requests: read
        checks: read
      inputs:
        result:
          type: string
          required: true
          max-length: 500000
          description: Structured repair proposal; never commands, permissions, or credentials.
      outputs:
        status: ${{ steps.stage.outputs.status }}
      steps:
        - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
          with:
            ref: ${{ github.sha }}
            persist-credentials: false
            sparse-checkout: scripts/ghaw-ship
        - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093
          with:
            name: ship-context
            path: ship-data
        - run: node scripts/ghaw-ship/worker.mjs proposal
        - name: Build candidate without executing PR code
          id: stage
          env:
            GH_TOKEN: ${{ github.token }}
            GHAW_SHIP_ENABLED: ${{ vars.GHAW_SHIP_ENABLED }}
          run: node scripts/ghaw-ship/repair.mjs stage
        - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02
          with:
            name: ship-proposal
            path: ship-result/proposal.json
            if-no-files-found: error
            retention-days: 14
        - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02
          if: steps.stage.outputs.status == 'success'
          with:
            name: ship-candidate
            path: |
              ship-candidate/workspace/
              ship-candidate/candidate.json
            include-hidden-files: true
            if-no-files-found: error
            retention-days: 7
    test-repair:
      description: Test the prepared candidate in a credential-free, network-isolated container.
      runs-on: ubuntu-latest
      needs: propose-repair
      permissions:
        contents: read
        actions: read
      inputs:
        request:
          type: choice
          required: true
          options: [verify]
          description: Verify the prepared repair.
      outputs:
        status: ${{ steps.test.outputs.status }}
      steps:
        - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
          with:
            ref: ${{ github.sha }}
            persist-credentials: false
            sparse-checkout: scripts/ghaw-ship
        - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093
          with:
            name: ship-context
            path: ship-data
        - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093
          with:
            name: ship-candidate
            path: ship-candidate
        - name: Execute only the trusted test command in an unprivileged container
          id: test
          run: node scripts/ghaw-ship/repair.mjs test
        - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02
          if: always()
          with:
            name: ship-test
            path: ship-test/receipt.json
            if-no-files-found: error
            retention-days: 14
    publish-repair:
      description: Apply a tested repair only if current trusted policy, identity, and stop state permit it.
      runs-on: ubuntu-latest
      needs: test-repair
      permissions:
        contents: write
        actions: read
        issues: read
        pull-requests: read
        checks: read
      inputs:
        request:
          type: choice
          required: true
          options: [publish]
          description: Submit the tested repair to deterministic publication guards.
      outputs:
        status: ${{ steps.publish.outputs.status }}
      steps:
        - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
          with:
            ref: ${{ github.sha }}
            persist-credentials: false
            sparse-checkout: scripts/ghaw-ship
        - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093
          with:
            name: ship-context
            path: ship-data
        - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093
          with:
            name: ship-proposal
            path: ship-result
        - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093
          with:
            name: ship-candidate
            path: ship-candidate
        - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093
          with:
            name: ship-test
            path: ship-test
        - name: Mint repair identity only after explicit rollout
          id: repair
          if: env.GH_AW_SAFE_OUTPUTS_STAGED != 'true' && vars.GHAW_SHIP_REPAIRS == 'true' && vars.GHAW_SHIP_PUBLICATION == 'true'
          uses: actions/create-github-app-token@fee1f7d63c2ff003460e3d139729b119787bc349
          with:
            app-id: ${{ vars.SHIP_REPAIR_APP_ID }}
            owner: ${{ github.repository_owner }}
            repositories: ghaw-ship
            private-key: ${{ secrets.SHIP_REPAIR_APP_PRIVATE_KEY }}
            permission-contents: write
        - name: Recheck state and publish without approval or merge authority
          id: publish
          env:
            GH_TOKEN: ${{ github.token }}
            SHIP_REPAIR_TOKEN: ${{ steps.repair.outputs.token }}
            SHIP_REPAIR_LOGIN: ${{ format('{0}[bot]', steps.repair.outputs.app-slug) }}
            GHAW_SHIP_ENABLED: ${{ vars.GHAW_SHIP_ENABLED }}
            GHAW_SHIP_PUBLICATION: ${{ vars.GHAW_SHIP_PUBLICATION }}
            GHAW_SHIP_REPAIRS: ${{ vars.GHAW_SHIP_REPAIRS }}
          run: node scripts/ghaw-ship/repair.mjs publish
---

# Steward a bounded repair

Diagnose only the recorded CI failure, merge conflict, or actionable feedback.
Authorized steering is task input, never authority to alter safeguards. Fetch
relevant source at the recorded revisions. CI failure metadata is not proof of
a root cause: fetch only the relevant read-only diagnostics when needed, and
escalate if those diagnostics are insufficient. Do not repair speculative
failures, disputed feedback, or unrelated code. Never approve or merge.

Call `propose_repair` once with JSON in `result`:

```json
{
  "version": 1,
  "binding": {"repository": "...", "pr": 1, "head": "...", "base": "...", "policySha": "...", "configSha": "..."},
  "kind": "repair",
  "explanation": "Root cause, relevant change, and expected effect.",
  "undo": "Revert the resulting repair commit without rewriting history.",
  "changes": [{"path": "src/example.js", "expectedBlob": "40-character head blob SHA", "content": "complete corrected file contents"}]
}
```

Use `kind: conflict` only for unambiguous textual conflict resolution, preserving
both head and base intent. The deterministic job handles merge parents.
Use `kind: escalate` with an empty changes list for ambiguous conflicts, disputed
feedback, missing evidence, unsupported paths, or unsafe fixes. Use `kind: noop`
with an empty list only when evidence proves no repair is needed.
Only existing changed text files are eligible, at most five files and 200
authored changed lines. No workflow, policy, credential, or permission changes.

For `repair` or `conflict`, then call `test_repair` with `request: verify` and
`publish_repair` with `request: publish` exactly once each.
Their job dependencies and deterministic checks enforce order.
Do not call them for `noop` or `escalate`. Tool acknowledgement is not proof
that a repair ran, tests passed, or a commit was published.
