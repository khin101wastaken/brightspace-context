# Helium queues

Use this route when you have **2+ independent, well-specified small tasks** (disjoint files) and want hands-off temp-copy isolation with frozen tests during repair. One local Node process enforces scope, test results, review and spending. A fresh Helium High session reviews each candidate — **note that same-family review can still miss bugs**, so verify new regression tests fail against `HEAD` and run **one cold, read-only Codex CLI review on the combined final diff** for the batch before applying. A failed test or a request for revision can trigger a correction without a person relaying messages. A successful run leaves **reviewed patch files** in the cache. It never applies, commits, pushes, deploys or schedules anything.

**Current gate.** Keep unattended queues on hold pending [H01–H05](../docs/HELIUM-AUDIT-PLAN.md). Offline preview and inspection remain available. Use interactive Helium for runner fixes.

After the gate clears, assign one supervisor to track the [shared review budget](../AGENTS.md#mission-scope-and-review-budget). Workers and High reviewers must never call Codex. Keep `reviewBudget: 0` per task. Check the complete combined candidate once, including new tests. A direct CLI launch counts even though the queue ledger only tracks Helium. Carry the record across restarts. On HOLD, classify findings and use any remaining repair allowance only on the affected task. Stop if the allowance is exhausted or material risk remains. Do not restart the queue for another review.

## Start here

Use Node 24 and Git from the checkout root. The example writes two synthetic arithmetic tests in temporary worker directories. This command is offline and makes no reservations.

```powershell
node orchestration/run.mjs autonomous orchestration/autonomous-example.json
```

Inspect the two task IDs, order, manifest hash and limits. For real work copy the [example manifest](autonomous-example.json) to an ignored location such as `.cache/queue.json`, edit it, then preview that file instead. Keep private data, credentials, prompts from outside the project and unreviewed scripts out of the manifest.

Only run the next command after approving that exact local queue and its cost. It uses the signed-in `agy` CLI and Gemini quota. Neither Codex nor a Gemini browser session is required.

```powershell
node orchestration/run.mjs autonomous orchestration/autonomous-example.json --start
```

The example allows **six total Helium invocations**. A clean run takes four, one build and one independent review per task. A repair and another review can use both remaining calls. Each invocation reserves 180 seconds. Time limits count reserved worker time, excluding host work such as verification and quota reads. A reservation persists even if a response is missing. This cap measures worker invocations, not internal provider operations, tokens or monetary cost.

The status report's `measurements` array separates build, repair and review calls. Each entry records elapsed worker time, provider-reported total tokens when available and the observed Gemini five-hour and weekly percentage-point changes. Quota readings can include other activity. A missing reading or a changed window does not mean zero cost. Never add these measurements to an overlapping session total. Runs created before per-call metering have no historical measurements.

## Define the queue

- Use version 1, `maxCalls` (1–100), `maxSeconds` (1–14,400) and one to twenty tasks. Budget at least two calls per task for a clean run. The runner divides total seconds by total calls, with a maximum of 270 seconds per invocation.
- Give each task a unique lowercase ID, optional `dependencies` and a [solo mission](README.md#start-a-verified-mission) with a goal, explicit read and write lists, tests and `reviewBudget: 0`. Use High. The separate High review is mandatory and counts toward the queue limit. No specialist review runs.
- Include all test dependencies. The Node test harness treats JavaScript as ES modules. Use `import` in tests and `testInputs` for local-only test fixtures. Set `repairBudget: 0` for test-only tasks to prevent assertion rewrites. For mixed tasks set `repairBudget: 1` (or `0`) to match the [AGENTS.md policy](../AGENTS.md#development-and-orchestration-workflow); omitting it permits up to two corrections across test and review feedback (`supervisor.mjs` ceiling). During repair, `tests/` entries are automatically moved to read-only whenever `write` includes at least one non-test source file. Optional mission `maxCalls` and `maxSeconds` further bound that task, including its reviews.
- Dependencies order the work. Candidates are isolated. A task cannot write an overlapping file or consume another task's pending output. For changes that build on each other, inspect and integrate the first patch before starting a new queue against the resulting tree.
- The read and write lists define the worker snapshot. The local verifier uses the declared tests in a separate temporary directory. Prefer existing read-only regression tests. An independent High review is a separate invocation of the same model and cannot guarantee correctness.

## Inspect, stop and recover

In another terminal at the same checkout root, use the first command to find the run ID. Replace `RUN_ID` and `TASK_ID` below.

```powershell
node orchestration/run.mjs autonomous-status
node orchestration/run.mjs autonomous-status RUN_ID
Get-Content -LiteralPath .cache/helium/autonomous/RUN_ID/tasks/TASK_ID/candidate.patch
Get-Content -LiteralPath .cache/helium/autonomous/RUN_ID/tasks/TASK_ID/review-verdict.json
```

Only treat a task marked `completed` with passing tests, `approve` and a matching patch digest as ready for human inspection. Review the full patch. Legacy `apply BATCH_ID DIGEST` belongs to the separate batch workflow. Review and integrate autonomous candidates separately, then repeat project checks. Keep the raw state, verdicts, patches and logs local.

To stop this queue before another dispatch, create the run-specific marker. A call already in flight can finish.

```powershell
New-Item -ItemType File -Path .helium/autonomous/RUN_ID/STOP
```

All autonomous runs also honor `.helium/autonomous/STOP` and `.helium/STOP`. Clear only a marker you own when ready. A missing quota read, stale input, failing verification infrastructure, exhausted limit or invalid verdict blocks advancement. If a process crashed, inspect the writer lock and check for orphaned workers before following the [recovery guidance](README.md). Never erase a ledger or start a fresh run to bypass an uncertain dispatch.

Keep the same manifest, source bytes, fixtures, Git revision, Node version and deployment policy. Preview the recovery, then resume the **same ID** only when continuing is safe and authorized.

```powershell
node orchestration/run.mjs autonomous .cache/queue.json --run RUN_ID
node orchestration/run.mjs autonomous .cache/queue.json --run RUN_ID --start
```

The journal under `.helium/autonomous/RUN_ID` records the reservation before launching a worker. The event chain detects damage, assuming a trusted local filesystem. A missing, inconsistent or uncertain outcome requires inspection. Completed tasks are skipped. Run reports live under `.cache/helium/autonomous/RUN_ID/summary.json`. Review identifiers and branch names before sharing even a summary.

## Optional Neon advice (parked)

> **Status: Parked.** Live `neon-relay` supervision is paused due to consumer Gemini manual approval gates and lack of unattended wake-up/API. Keep queues local (omit `requireAdvice`), review diffs with one cold Codex pass when needed, and only use Neon via manual sanitized briefs. The adapter contract below stays intact for reference only.

The local owner chooses the entire task list and budget. No remote message can add tasks, set a command, grant spending authority or apply a patch. The CLI reads a local host's already-authenticated records via `--advice FILE`. The programmatic equivalent is `deps.advisoryAdapter()`. There is no network listener or browser login in the runner.

Set `requireAdvice: true` and define one `advisory.bindings` entry per task. Each entry has a unique `decisionId` UUID, local `taskId`, nonnegative numeric `revision`, matching remote `revisionUuid` and an optional subset `allowedChoices` of `proceed`, `hold` and `skip`. The host supplies one envelope per task, individually or in an array, before work begins.

```json
{
  "authenticated": true,
  "source": "neon-relay",
  "decision": {
    "decisionId": "11111111-1111-4111-8111-111111111111",
    "taskId": "sample-a",
    "revisionUuid": "22222222-2222-4222-8222-222222222222",
    "expiresAt": 0,
    "choice": "hold"
  }
}
```

This illustration is deliberately expired. Use host-verified expiry in Unix milliseconds. The host must authenticate the origin and session, bind fresh IDs to this run and prevent cross-run replays. The boolean alone provides no proof. Never pass model-authored JSON directly to this input. Only `proceed` allows work. A hold or skip stops advancement. Missing required, expired, repeated or mismatched messages fail closed. Do not resubmit already consumed messages on resume.

An optional local `deployment` object or `--deployment FILE` (one source only) checks a pinned HTTPS origin, revocation attestation, expiry and separate human approval using [the readiness validator](bootstrap-6.mjs). This check makes no network request and performs no deployment. The earlier trial relay requires a matching host adapter and approved configuration before it can advise a new queue.

## Offline checks

```powershell
node --test tests/helium-foundations.test.js tests/helium-autonomous.test.js
npm.cmd run check
npm.cmd run quality
npm.cmd test
```

The tests use synthetic tasks, mock quota and workers, including a simulated CLI. They require no paid workers.
