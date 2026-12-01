---
name: Ship discover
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
      pass:
        type: string
        default: primary
    secrets:
      COPILOT_GITHUB_TOKEN:
        required: true
  report-blocked-version: false
description: Discover actionable PR findings without publishing conclusions.
intent: Identify evidence-backed defects in an enrolled change while preserving human authority.
imports:
  - shared/ship-agent.md
steps:
  - name: Validate admission before model work
    env:
      GH_TOKEN: ${{ github.token }}
      GHAW_SHIP_ENABLED: ${{ vars.GHAW_SHIP_ENABLED }}
      SHIP_PHASE: discover
    run: node scripts/ghaw-ship/worker.mjs inputs
safe-outputs:
  jobs:
    record-discovery:
      description: Record exactly one structured candidate discovery report as an artifact.
      runs-on: ubuntu-latest
      permissions:
        contents: read
        actions: read
      inputs:
        result:
          type: string
          required: true
          max-length: 100000
          description: JSON discovery report matching the documented schema.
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
        - name: Validate and record discovery
          env:
            SHIP_PASS: ${{ inputs.pass }}
          run: node scripts/ghaw-ship/worker.mjs discovery
        - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02
          with:
            name: ship-discovery-${{ inputs.pass }}
            path: ship-result/discovery-*.json
            if-no-files-found: error
            retention-days: 14
---

# Discover candidates

Use `reviewDepth` in the trusted context to select the profile.
This is the `${{ inputs.pass }}` discovery pass. The primary pass reviews
correctness, regressions, and affected callers/tests. The independent specialist
pass reviews security boundaries, failure handling, and concurrency without
reading the primary pass's conclusions. Quick review focuses on the changed
behavior; Standard follows relevant callers and tests; Deep includes the
separately invoked specialist.

Review the diff in surrounding codebase context, not isolated added lines.
Do not report style preferences, hypothetical issues without an affected path,
or already-correct behavior. A finding needs concrete evidence and impact.

Call `record_discovery` exactly once with `result` containing JSON:

```json
{
  "version": 1,
  "binding": {"repository": "...", "pr": 1, "head": "...", "base": "...", "policySha": "...", "configSha": "..."},
  "complete": true,
  "summary": "What was inspected and any coverage limitation.",
  "findings": [
    {"id": "F1", "severity": "high", "path": "src/example.js", "line": 12,
     "title": "Short actionable title", "evidence": "Exact source or test evidence, without secrets",
     "explanation": "The condition, consequence, and why this change causes it."}
  ]
}
```

Copy the binding verbatim from the trusted input. Use severity `critical`,
`high`, `medium`, or `low`; a positive line number; and a changed file path.
Return `findings: []` for a completed clean investigation. If any required
context was unavailable, do not claim `complete: true`.
