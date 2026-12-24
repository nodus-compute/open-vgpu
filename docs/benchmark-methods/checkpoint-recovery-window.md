# A checkpoint interval does not bound the work you can lose

This method note accompanies the [local training and checkpoints guide](../training.md). The training program owns checkpoint frequency and resume behavior. Retaining an output directory does not, by itself, establish which captured state is usable for recovery or how much work must be replayed.

The complete original Nodus Compute worksheet is reused below. It is a synthetic arithmetic model, not a measurement of open-vgpu, PyTorch, a storage system or a GPU. It does not add asynchronous checkpointing to the training adapter.

A checkpoint request every two ticks can still leave ten logical units to replay. In this authored example, the workload reaches prefix 12, but the newest qualified checkpoint contains prefix 2. The next capture is still being saved when the failure occurs.

The distinction is between a request interval, the gap between actual captures, and the time until captured state becomes a qualified recovery point. Seven hand-derived cases below use the same twelve-tick horizon, one failure at tick 12 and five request opportunities. These are fictional inputs and arithmetic, not measured checkpoint timing. The supplied standard-library worksheet has been parsed for syntax but has not been imported or executed.

The state contract is deliberately small. Prefix n means all logical units 1 through n are complete. Computation advances exactly one unit per tick, including while saves are in progress. Capture is instantaneous. Every confirmed completed save contains complete, coherent, available state with the inputs and configuration needed to continue. Those are assumptions; this example does not test them.

The request opportunities are ticks 2, 4, 6, 8 and 10. Confirmed completions at a boundary happen before the failure or the next request. No request is issued at tick 12. A qualified prefix-zero checkpoint exists only where the fixture declares it. A planned finish time never counts as confirmation.

With a declared save latency of five ticks and one save allowed in flight, the full request record is:

| Request tick | Decision | Captured prefix | Planned finish | Outcome by failure |
| --- | --- | --- | --- | --- |
| 2 | Start | 2 | 7 | Completed at 7 |
| 4 | Skip: busy | — | — | No save started |
| 6 | Skip: busy | — | — | No save started |
| 8 | Start | 8 | 13 | Interrupted at 12 |
| 10 | Skip: busy | — | — | No save started |

The qualified recovery point is prefix 2, so the replay suffix is units 3 through 12: ten units. The nominal interval is still two ticks. In this model, adding the nominal interval and save latency gives seven, which also fails to cover this ten-unit suffix because it ignores skipped captures.

Allowing every request to start changes the trace. Captures at 2, 4 and 6 finish at 7, 9 and 11. Captures at 8 and 10 remain unfinished at the failure. The newest qualified prefix is 6, leaving six units to replay. This comparison assumes unlimited modeled save slots and no contention. It is not a recommendation to issue overlapping real checkpoints.

| Hand-derived case | Starts / confirmed completed saves | Selected qualified prefix | Replay from that prefix | Conditional latency-based bound |
| --- | --- | --- | --- | --- |
| Fast save, one in flight: L=1 | 5 / 5 | 10 | 2 units | 3 units |
| Slow save, overlap allowed: L=5 | 5 / 3 | 6 | 6 units | 7 units |
| Slow save, one in flight: L=5 | 2 / 1 | 2 | 10 units | 11 units |
| Completion at failure boundary: L=2 | 5 / 5 | 10 | 2 units | 4 units |
| First save fails, one in flight | 2 / 0 | 0 | 12 units | Not justified |
| First save outcome unknown, one in flight | 1 / 0 | 0 | 12 units | Not justified |
| Unknown save, no qualified initial state | 1 / 0 | None | Unknown | Not justified |

Completed-save counts exclude the initial checkpoint. All seven rows retain all five request opportunities, including skips, failed saves, interrupted saves and unknown outcomes. A completion at tick 12 is eligible only because this fixture explicitly orders it before failure. A different boundary convention would require different expectations.

There is a simple conditional bound inside this model. Let G bound the gap between actual captures, and let L bound the time from a capture to confirmed successful completion. With a qualified initial state, complete snapshots, the declared unit-rate progress and no additional delays, replay is at most G+L units. A capture no older than G at time f−L has finished by failure time f; if that time precedes the first capture, the qualified initial state covers the prefix instead.

For requests every I ticks with unrestricted modeled overlap, G=I. With one save in flight and successful saves taking L ticks, the next request that can start is at most I×ceil(L/I) ticks after the previous capture. At I=2 and L=5, G=6 and the conditional bound is 11. The derived suffix in the authored trace is ten. This is a conservative model bound, not a measured recovery objective or an estimate of an optimal checkpoint interval.

The failed and unknown controls remove an assumption behind that bound. A failed save does not become a recovery point. An unknown outcome is not silently changed to completed, failed or interrupted; in the one-in-flight policy it also does not release the slot. The qualified initial state still permits a twelve-unit replay calculation in those two rows. That is the suffix from the newest qualified state, not proof that an unconfirmed newer state is physically unrecoverable. Without any qualified initial or completed state, the selected prefix and replay stay unknown. No zero-state restart is invented.

PyTorch's asynchronous-checkpoint recipe distinguishes background saving from staging and recommends limiting outstanding requests to manage memory pressure. Its sample waits for a prior future; our authored skip-on-busy policy is different. This worksheet neither executes nor reproduces that recipe. [PyTorch contributors, Asynchronous Saving with DCP](https://docs.pytorch.org/tutorials/recipes/distributed_async_checkpoint_recipe.html).

Mohan, Phanishayee and Chidambaram's CheckFreq studies checkpoint frequency, checkpoint overhead and pipelining together. Their measured system results are separate from these fictional traces; no result from their evaluation is reused as a Nodus measurement. [CheckFreq, FAST 2021](https://www.usenix.org/conference/fast21/presentation/mohan).

Nodus Compute authored the fixture, hand expectations, conditional derivation and worksheet. For a real recovery benchmark, retain request, capture, completion and failure records separately; qualify the state before counting its progress. Establish the actual capture gap and completion guarantee before using either in a bound. This note assumes away state corruption, missing dependencies, storage durability, distributed clock uncertainty, resource contention and restoration. It supplies no failure distribution, optimal policy, hardware performance, economic result, provider ranking or training-uplift claim.

The complete inline files below are sufficient to reproduce the authored arithmetic locally. Their expected answers are hand-derived; no worksheet execution result is being reported. No future download or canonical publication is required.

Save the following four complete files together. Run `python3 -I -B worksheet.py FIXTURE.json EXPECTED.json` only if you want to check the authored arithmetic yourself. This instruction does not report an author execution.

## worksheet.py

```python
"""Unexecuted teaching worksheet; all clock values are authored model inputs.

Run locally with: python3 -I -B worksheet.py FIXTURE.json EXPECTED.json
The author parsed this source but did not import or execute it.
"""
import json
import sys
from pathlib import Path


def require(condition, message):
    if not condition:
        raise ValueError(message)


def analyze(model, case):
    interval = model['request_interval_ticks']
    failure = model['failure_tick']
    latency = case['save_latency_ticks']
    mode = case['mode']
    first = case['first_started_outcome']
    require(all(type(v) is int and v > 0 for v in
                (interval, failure, latency)), 'positive integer clock required')
    require(model['horizon_tick'] == failure == 12,
            'this worksheet has a fixed twelve-tick observation horizon')
    require(model['completed_units_per_tick'] == 1,
            'only the declared unit-rate prefix model is supported')
    require(mode in ('overlap', 'one_in_flight'), 'unknown mode')
    require(first in ('completed', 'failed', 'unknown'), 'unknown outcome')
    require(type(case['initial_checkpoint_qualified']) is bool,
            'initial availability must be explicit')
    # Row fields: request, decision, capture, planned finish, terminal, outcome.
    attempts = []
    started = []
    for tick in range(interval, failure, interval):
        busy = any(row[4] is None or row[4] > tick for row in started)
        if mode == 'one_in_flight' and busy:
            attempts.append([tick, 'skipped_busy', None, None, None,
                             'not_started'])
            continue
        planned = tick + latency
        outcome = first if not started else 'completed'
        if outcome == 'unknown':
            terminal = None  # Planned completion is not an observation.
        elif planned > failure:
            terminal, outcome = failure, 'interrupted'
        else:
            terminal = planned  # Completion at failure is processed first.
        row = [tick, 'started', tick, planned, terminal, outcome]
        attempts.append(row)
        started.append(row)
    completed = [r for r in started if r[5] == 'completed']
    eligible = [r[2] for r in completed]
    if case['initial_checkpoint_qualified']:
        eligible.append(0)
    selected = max(eligible) if eligible else None
    replay = None if selected is None else failure - selected
    # Conditional bounds need every started save to succeed within latency.
    # 'completed' here specifies that counterfactual service guarantee;
    # saves still in progress at failure can be interrupted by that failure.
    guarantee = first == 'completed' and case['initial_checkpoint_qualified']
    gap = None
    bound = None
    if guarantee:
        gap = interval if mode == 'overlap' else (
            (latency + interval - 1) // interval) * interval
        bound = gap + latency
    summary = {
        'request_opportunities': len(attempts),
        'save_starts': len(started),
        'completed_saves': len(completed),
        'failed_saves': sum(r[5] == 'failed' for r in started),
        'interrupted_saves': sum(r[5] == 'interrupted' for r in started),
        'unknown_saves': sum(r[5] == 'unknown' for r in started),
        'skipped_requests': sum(r[1] == 'skipped_busy' for r in attempts),
        'selected_qualified_prefix': selected,
        'qualified_replay_units': replay,
        'conditional_capture_gap_bound_ticks': gap,
        'conditional_replay_bound_units': bound,
    }
    return {'id': case['id'], 'attempts': attempts, 'summary': summary}


def main():
    require(len(sys.argv) == 3, 'pass FIXTURE.json and EXPECTED.json')
    fixture = json.loads(Path(sys.argv[1]).read_text())
    expected = json.loads(Path(sys.argv[2]).read_text())
    cases = fixture['cases']
    require(len({c['id'] for c in cases}) == len(cases), 'duplicate case ID')
    require([c['id'] for c in cases] == [r['id'] for r in expected['cases']],
            'fixture and expected case IDs must match in order')
    rows = [analyze(fixture['model'], case) for case in cases]
    for observed, wanted in zip(rows, expected['cases']):
        require(observed == wanted, 'hand expectation mismatch: ' + wanted['id'])
    print(json.dumps({'scope': 'Authored arithmetic only; no runtime measure',
                      'expected_cases_matched': len(rows), 'cases': rows},
                     indent=2))


if __name__ == '__main__':
    main()
```

## FIXTURE.json

```json
{
  "schema": "nodus.checkpoint-interval-fixture.v1",
  "authorship": "Nodus Compute; fictional inputs, not measured timing",
  "model": {
    "horizon_tick": 12,
    "failure_tick": 12,
    "request_interval_ticks": 2,
    "completed_units_per_tick": 1,
    "event_order": "Complete computation and all confirmed saves due at a boundary, then failure, then a request if no failure. No request is issued at tick12.",
    "request_opportunities": [2, 4, 6, 8, 10],
    "state": "Prefix n is a complete coherent state for logical units1 through n. All required dependencies, inputs and continuation semantics are available by assumption.",
    "initial_state": "A qualified prefix-zero checkpoint is available only when the case explicitly says so.",
    "asynchronous_scope": "Computation advances one complete unit per tick regardless of saves. Capture is instantaneous; saves have authored latency and no CPU, I/O, memory or network contention. Overlap has unlimited modeled save slots. These are assumptions, not implementation properties.",
    "one_in_flight": "A request is skipped while any prior started save lacks an observed terminal outcome. A confirmed terminal event at the request boundary releases the slot before that request.",
    "failure_scope": "One failure at tick12 stops computation and unfinished known saves. No restoration or continuation is run. Unknown outcomes remain unknown, rather than being relabeled interrupted.",
    "conditional_bound": "With a qualified initial state, regular request grid, no extra delays and every started save guaranteed to finish successfully within L ticks absent the stopping failure: actual capture gap G is I for overlap, or I*ceil(L/I) for one_in_flight. Qualified replay is at most G+L under the unit-rate model. Failed or unknown save outcomes invalidate this guarantee."
  },
  "cases": [
    {"id": "fast_one", "mode": "one_in_flight", "save_latency_ticks": 1, "first_started_outcome": "completed", "initial_checkpoint_qualified": true},
    {"id": "slow_overlap", "mode": "overlap", "save_latency_ticks": 5, "first_started_outcome": "completed", "initial_checkpoint_qualified": true},
    {"id": "slow_one", "mode": "one_in_flight", "save_latency_ticks": 5, "first_started_outcome": "completed", "initial_checkpoint_qualified": true},
    {"id": "completion_at_failure", "mode": "overlap", "save_latency_ticks": 2, "first_started_outcome": "completed", "initial_checkpoint_qualified": true},
    {"id": "failed_first", "mode": "one_in_flight", "save_latency_ticks": 5, "first_started_outcome": "failed", "initial_checkpoint_qualified": true},
    {"id": "unknown_first", "mode": "one_in_flight", "save_latency_ticks": 5, "first_started_outcome": "unknown", "initial_checkpoint_qualified": true},
    {"id": "nothing_qualified", "mode": "one_in_flight", "save_latency_ticks": 5, "first_started_outcome": "unknown", "initial_checkpoint_qualified": false}
  ]
}
```

## EXPECTED.json

```json
{
  "schema": "nodus.checkpoint-interval-hand-expectations.v1",
  "provenance": "Seven hand-derived cases. Not generated by running worksheet.py. No execution result is claimed.",
  "attempt_columns": ["request_tick", "decision", "captured_prefix", "planned_finish_tick", "observed_terminal_tick", "outcome"],
  "cases": [
    {"id": "fast_one", "attempts": [[2,"started",2,3,3,"completed"],[4,"started",4,5,5,"completed"],[6,"started",6,7,7,"completed"],[8,"started",8,9,9,"completed"],[10,"started",10,11,11,"completed"]], "summary": {"request_opportunities":5,"save_starts":5,"completed_saves":5,"failed_saves":0,"interrupted_saves":0,"unknown_saves":0,"skipped_requests":0,"selected_qualified_prefix":10,"qualified_replay_units":2,"conditional_capture_gap_bound_ticks":2,"conditional_replay_bound_units":3}},
    {"id": "slow_overlap", "attempts": [[2,"started",2,7,7,"completed"],[4,"started",4,9,9,"completed"],[6,"started",6,11,11,"completed"],[8,"started",8,13,12,"interrupted"],[10,"started",10,15,12,"interrupted"]], "summary": {"request_opportunities":5,"save_starts":5,"completed_saves":3,"failed_saves":0,"interrupted_saves":2,"unknown_saves":0,"skipped_requests":0,"selected_qualified_prefix":6,"qualified_replay_units":6,"conditional_capture_gap_bound_ticks":2,"conditional_replay_bound_units":7}},
    {"id": "slow_one", "attempts": [[2,"started",2,7,7,"completed"],[4,"skipped_busy",null,null,null,"not_started"],[6,"skipped_busy",null,null,null,"not_started"],[8,"started",8,13,12,"interrupted"],[10,"skipped_busy",null,null,null,"not_started"]], "summary": {"request_opportunities":5,"save_starts":2,"completed_saves":1,"failed_saves":0,"interrupted_saves":1,"unknown_saves":0,"skipped_requests":3,"selected_qualified_prefix":2,"qualified_replay_units":10,"conditional_capture_gap_bound_ticks":6,"conditional_replay_bound_units":11}},
    {"id": "completion_at_failure", "attempts": [[2,"started",2,4,4,"completed"],[4,"started",4,6,6,"completed"],[6,"started",6,8,8,"completed"],[8,"started",8,10,10,"completed"],[10,"started",10,12,12,"completed"]], "summary": {"request_opportunities":5,"save_starts":5,"completed_saves":5,"failed_saves":0,"interrupted_saves":0,"unknown_saves":0,"skipped_requests":0,"selected_qualified_prefix":10,"qualified_replay_units":2,"conditional_capture_gap_bound_ticks":2,"conditional_replay_bound_units":4}},
    {"id": "failed_first", "attempts": [[2,"started",2,7,7,"failed"],[4,"skipped_busy",null,null,null,"not_started"],[6,"skipped_busy",null,null,null,"not_started"],[8,"started",8,13,12,"interrupted"],[10,"skipped_busy",null,null,null,"not_started"]], "summary": {"request_opportunities":5,"save_starts":2,"completed_saves":0,"failed_saves":1,"interrupted_saves":1,"unknown_saves":0,"skipped_requests":3,"selected_qualified_prefix":0,"qualified_replay_units":12,"conditional_capture_gap_bound_ticks":null,"conditional_replay_bound_units":null}},
    {"id": "unknown_first", "attempts": [[2,"started",2,7,null,"unknown"],[4,"skipped_busy",null,null,null,"not_started"],[6,"skipped_busy",null,null,null,"not_started"],[8,"skipped_busy",null,null,null,"not_started"],[10,"skipped_busy",null,null,null,"not_started"]], "summary": {"request_opportunities":5,"save_starts":1,"completed_saves":0,"failed_saves":0,"interrupted_saves":0,"unknown_saves":1,"skipped_requests":4,"selected_qualified_prefix":0,"qualified_replay_units":12,"conditional_capture_gap_bound_ticks":null,"conditional_replay_bound_units":null}},
    {"id": "nothing_qualified", "attempts": [[2,"started",2,7,null,"unknown"],[4,"skipped_busy",null,null,null,"not_started"],[6,"skipped_busy",null,null,null,"not_started"],[8,"skipped_busy",null,null,null,"not_started"],[10,"skipped_busy",null,null,null,"not_started"]], "summary": {"request_opportunities":5,"save_starts":1,"completed_saves":0,"failed_saves":0,"interrupted_saves":0,"unknown_saves":1,"skipped_requests":4,"selected_qualified_prefix":null,"qualified_replay_units":null,"conditional_capture_gap_bound_ticks":null,"conditional_replay_bound_units":null}}
  ]
}
```

## LICENSE

```text
MIT License

Copyright (c) 2026 Nodus Compute

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
