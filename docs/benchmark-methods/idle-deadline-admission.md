# Idle GPU time can arrive too late for a job

This method note accompanies the [local training guide](../training.md). When planning a job around an availability window, an idle-time total is not a start or finish guarantee. The job's release time, deadline, duration and interruption contract must also be stated.

The complete original Nodus Compute worksheet is reused below. Its availability calendars are synthetic inputs, not forecasts, observed GPU availability or open-vgpu scheduling results. This note does not add deadline admission or automatic preemption to the runtime.

## Six idle ticks can miss the deadline

A job needs four uninterrupted ticks on one GPU. It becomes available at time 2 and must finish by time 8. A GPU that is idle from 2 to 8 can fit it. A GPU that is idle from 6 to 12 cannot: only two of those six idle ticks arrive before the deadline.

Both calendars contain six idle ticks inside the same [0,12) horizon. The job is identical. The difference is when the time is available.

This is a hand-derived scheduling worksheet. Its eight calendars are invented, and its Python illustration has not been executed. No GPU availability or job completion was measured.

## Declare the job and the calendar

Use one full GPU and one job that fits it. The availability calendar and the four-tick job duration are known exactly. The job cannot start before release 2, cannot finish after deadline 8, and cannot pause once it starts. There is no setup, transfer or checkpoint overhead in this model.

Write intervals as [a,b): time a is included and time b is the endpoint. A job occupying [4,8) meets the deadline. An idle interval ending at release 2 contributes no eligible time.

Availability records are sorted and do not overlap. Adjacent records such as [2,4) and [4,8) describe uninterrupted availability. Merge them before checking for a fit. The helper rejects overlapping or unsorted records rather than treating duplicate coverage as more time.

## Keep the interval that can actually hold the job

First merge adjacent records. Then clip every interval to [2,8). For a general release r and deadline d, [a,b) contributes [max(a,r),min(b,d)) when its right endpoint is larger than its left endpoint. Its eligible length is max(0,min(b,d)-max(a,r)).

Keep three quantities separate: total idle time in the horizon, eligible time after release and before deadline, and the longest uninterrupted eligible interval. Total idle time and eligible time can each be large enough while no single interval is long enough.

For this one-job contract, an eligible interval of length at least four is both necessary and sufficient. Necessity follows because an uninterrupted job cannot cross an unavailable gap. For sufficiency, start at that interval's left endpoint and finish four ticks later. The table gives the earliest such start/end witness, or the exact obstruction.

All eight rows use horizon [0,12), release 2, deadline 8 and duration 4. Every number is hand-derived; ticks are invented units.

| Calendar | Idle windows | Idle total | Eligible windows | Eligible total | Longest run | Earliest start/end or obstruction |
| --- | --- | --- | --- | --- | --- | --- |
| early | [2,8) | 6 | [2,8) | 6 | 6 | start 2, end 6 |
| late | [6,12) | 6 | [6,8) | 2 | 2 | only 2 eligible ticks |
| before_release | [0,6) | 6 | [2,6) | 4 | 4 | start 2, end 6 |
| split_after_release | [0,3); [5,8) | 6 | [2,3); [5,8) | 4 | 3 | no 4-tick uninterrupted run |
| two_halves | [0,4); [6,8) | 6 | [2,4); [6,8) | 4 | 2 | no 4-tick uninterrupted run |
| deadline_tie | [0,2); [4,8) | 6 | [4,8) | 4 | 4 | start 4, end 8 |
| adjacent_records | [2,4); [4,8) | 6 | [2,8) | 6 | 6 | start 2, end 6 |
| gap_and_late_tail | [2,5); [6,9) | 6 | [2,5); [6,8) | 5 | 3 | no 4-tick uninterrupted run |

## Read the failed rows as admission failures

In split_after_release, [0,3) contributes one eligible tick and [5,8) contributes three. The eligible total is four, but the longest run is three. In gap_and_late_tail, the eligible total is five and the longest run is still only three. Neither admits the four-tick nonpreemptive job.

The deadline_tie row admits [4,8), so the finish comparison must allow equality. The adjacent_records row admits [2,6); counting its two records as separate slots would miss the earliest valid start even though there is no outage at time 4.

All eight rows retain the same arrival, deadline and duration. They do not compare different workload mixes. Four calendars admit the job under the oracle and four do not. These are mathematical feasibility labels, not eight attempted runs or a measured completion rate.

## Preemption changes the question

If one job could pause and resume anywhere with perfect progress retention and zero overhead, its total eligible time would suffice under that different model. The split_after_release, two_halves and gap_and_late_tail rows would then have enough time. That is a conditional arithmetic statement, not a checkpointing result.

Restarting after every interruption loses progress. Checkpointed work may retain progress, but copying and restoring state consume time and resources and must preserve correctness. Those costs and guarantees cannot be inferred from an idle-time total.

For an idle-capacity benchmark, record the availability windows, job release, deadline, duration assumption and interruption contract. Report actual completed correct work separately, with every attempt and any lost work retained. This worksheet supplies an admission oracle only; it supplies no observed useful-output or economic rate.

## Original material, credit and limits

Google's OR-Tools job-shop formulation requires a started task to run to completion. This worksheet uses that familiar nonpreemptive assumption for one job. Slurm's scheduling guide explains why execution-time estimates matter for backfill admission. The definitions are credited below; this is not a new scheduling method or an implementation of either scheduler.

Nodus Compute authored the eight calendars, literal expected rows and teaching code. Original preparation was December 9, 2026 in America/Los_Angeles (December 10 UTC). That is a preparation date, not an experiment date. The code was syntax-parsed only, without import or execution; the expected rows were derived by hand.

The model assumes one resource that already fits the job, a known calendar and a known duration. It does not cover uncertain forecasts, competing jobs, spatial placement, multi-GPU jobs, queue policy, memory isolation, actual preemption, fixed real-time guarantees or scheduler implementation. No GPU, Slurm or OR-Tools execution, provider comparison, cost, performance, model improvement or training uplift is claimed. Original code and fixture are MIT licensed.

## Primary references

- [Google OR-Tools, The Job Shop Problem](https://developers.google.com/optimization/scheduling/job_shop)
- [SchedMD, Slurm Scheduling Configuration Guide](https://slurm.schedmd.com/sched_config.html)

## Runnable illustration and literal worksheet

Save the following Python block as `illustration.py` and the complete JSON block
as `WORKED-EXAMPLE.json`. The JSON contains all eight inputs, expected rows and
their arithmetic. Both are included here so no future download is required.
This illustration has not been executed. You can choose to run it with:

```sh
python3 illustration.py WORKED-EXAMPLE.json
```

The helper is designed to refuse a mismatched row and print a report only if all
eight rows match. That is intended behavior, not a recorded test result.

```python
"""Original Nodus Compute teaching illustration; MIT licensed.

Prepared without execution. Read WORKED-EXAMPLE.json and compare the eight
literal hand-derived rows if you choose to run this file. No GPU is used.
"""
import json
from pathlib import Path
import sys


def exact_integer(value, label, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(label + " must be an exact integer in bounds")
    return value


def analyze(contract, case):
    origin = exact_integer(contract["origin"], "origin", 0, 0)
    horizon = exact_integer(contract["horizon_end"], "horizon_end", 1, 1000)
    release = exact_integer(contract["release"], "release", origin, horizon - 1)
    deadline = exact_integer(contract["deadline"], "deadline", release + 1, horizon)
    demand = exact_integer(contract["duration"], "duration", 1, horizon)
    windows = case["windows"]
    if type(windows) is not list or len(windows) > 32:
        raise ValueError("windows must be a list of at most 32 intervals")
    merged = []
    total = 0
    for window in windows:
        if type(window) is not list or len(window) != 2:
            raise ValueError("each window must be a two-element list")
        left = exact_integer(window[0], "window start", origin, horizon - 1)
        right = exact_integer(window[1], "window end", left + 1, horizon)
        if merged and left < merged[-1][1]:
            raise ValueError("windows must be sorted and nonoverlapping")
        total += right - left
        if merged and left == merged[-1][1]:
            merged[-1][1] = right
        else:
            merged.append([left, right])
    eligible = []
    for left, right in merged:
        clipped_left = max(left, release)
        clipped_right = min(right, deadline)
        if clipped_left < clipped_right:
            eligible.append([clipped_left, clipped_right])
    eligible_ticks = sum(right - left for left, right in eligible)
    longest = max((right - left for left, right in eligible), default=0)
    start = next((left for left, right in eligible if right - left >= demand), None)
    end = None if start is None else start + demand
    if start is not None:
        reason = "one uninterrupted interval fits"
    elif eligible_ticks < demand:
        reason = "insufficient eligible time"
    else:
        reason = "no sufficiently long uninterrupted interval"
    return {
        "id": case["id"],
        "horizon_idle_ticks": total,
        "eligible_windows": eligible,
        "eligible_ticks": eligible_ticks,
        "longest_run_ticks": longest,
        "start": start,
        "end": end,
        "verdict": "feasible" if start is not None else "infeasible",
        "reason": reason,
    }


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: python3 illustration.py WORKED-EXAMPLE.json")
    fixture = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    if fixture.get("schema") != "nodus.idle-window.worksheet.v1":
        raise ValueError("unexpected worksheet schema")
    cases = fixture["cases"]
    expected = fixture["expected"]
    if len(cases) != 8 or len(expected) != 8:
        raise ValueError("the published worksheet must contain all eight rows")
    case_ids = [case["id"] for case in cases]
    if len(set(case_ids)) != 8 or case_ids != [row["id"] for row in expected]:
        raise ValueError("case IDs must be unique and match expected row order")
    actual = [analyze(fixture["parameters"], case) for case in cases]
    if actual != expected:
        raise AssertionError("calculated rows differ from literal hand-derived rows")
    print(json.dumps({"matched_authored_rows": len(actual), "rows": actual}, indent=2))


if __name__ == "__main__":
    main()
```

```json
{
  "schema": "nodus.idle-window.worksheet.v1",
  "authorship": "Original Nodus Compute calendars, literal expected rows and hand derivations.",
  "evidence_kind": "Hand-derived worked example, not captured execution output.",
  "prepared_at_UTC": "2026-12-10T03:43:31.883301+00:00",
  "parameters": {
    "origin": 0,
    "horizon_end": 12,
    "release": 2,
    "deadline": 8,
    "duration": 4
  },
  "contract": [
    "One hypothetical full GPU, one job that fits it, and a known deterministic availability calendar. Each row is a separate alternative calendar, not simultaneous jobs.",
    "All eight rows share origin 0, horizon [0,12), release 2, deadline 8 and duration 4 integer ticks. Ticks are invented units, not measured GPU time.",
    "Once started, the job must occupy the GPU continuously for four ticks. There is no preemption, setup, transfer, scheduling or checkpoint overhead in this oracle.",
    "Availability intervals are half-open [a,b). Starting at release is allowed and finishing exactly at deadline is allowed. The whole occupied interval must remain available.",
    "Calendar records are sorted and nonoverlapping. Adjacent records describe continuous availability and are merged. Overlapping or unsorted inputs are rejected, not added or interpreted as outages.",
    "After merging adjacency, intersect each window with [release,deadline), discard empty intersections and select the first interval of at least duration ticks. Its left endpoint is an earliest feasible start.",
    "A feasible certificate is a mathematical start/end witness under this contract, not an observed job completion or correctness result.",
    "The illustration accepts horizons up to 1000, at most 32 windows and exact built-in integer endpoints; bools and floats are refused. Invalid-input branches have not been executed."
  ],
  "cases": [
    {
      "id": "early",
      "windows": [
        [
          2,
          8
        ]
      ]
    },
    {
      "id": "late",
      "windows": [
        [
          6,
          12
        ]
      ]
    },
    {
      "id": "before_release",
      "windows": [
        [
          0,
          6
        ]
      ]
    },
    {
      "id": "split_after_release",
      "windows": [
        [
          0,
          3
        ],
        [
          5,
          8
        ]
      ]
    },
    {
      "id": "two_halves",
      "windows": [
        [
          0,
          4
        ],
        [
          6,
          8
        ]
      ]
    },
    {
      "id": "deadline_tie",
      "windows": [
        [
          0,
          2
        ],
        [
          4,
          8
        ]
      ]
    },
    {
      "id": "adjacent_records",
      "windows": [
        [
          2,
          4
        ],
        [
          4,
          8
        ]
      ]
    },
    {
      "id": "gap_and_late_tail",
      "windows": [
        [
          2,
          5
        ],
        [
          6,
          9
        ]
      ]
    }
  ],
  "expected": [
    {
      "id": "early",
      "horizon_idle_ticks": 6,
      "eligible_windows": [
        [
          2,
          8
        ]
      ],
      "eligible_ticks": 6,
      "longest_run_ticks": 6,
      "start": 2,
      "end": 6,
      "verdict": "feasible",
      "reason": "one uninterrupted interval fits"
    },
    {
      "id": "late",
      "horizon_idle_ticks": 6,
      "eligible_windows": [
        [
          6,
          8
        ]
      ],
      "eligible_ticks": 2,
      "longest_run_ticks": 2,
      "start": null,
      "end": null,
      "verdict": "infeasible",
      "reason": "insufficient eligible time"
    },
    {
      "id": "before_release",
      "horizon_idle_ticks": 6,
      "eligible_windows": [
        [
          2,
          6
        ]
      ],
      "eligible_ticks": 4,
      "longest_run_ticks": 4,
      "start": 2,
      "end": 6,
      "verdict": "feasible",
      "reason": "one uninterrupted interval fits"
    },
    {
      "id": "split_after_release",
      "horizon_idle_ticks": 6,
      "eligible_windows": [
        [
          2,
          3
        ],
        [
          5,
          8
        ]
      ],
      "eligible_ticks": 4,
      "longest_run_ticks": 3,
      "start": null,
      "end": null,
      "verdict": "infeasible",
      "reason": "no sufficiently long uninterrupted interval"
    },
    {
      "id": "two_halves",
      "horizon_idle_ticks": 6,
      "eligible_windows": [
        [
          2,
          4
        ],
        [
          6,
          8
        ]
      ],
      "eligible_ticks": 4,
      "longest_run_ticks": 2,
      "start": null,
      "end": null,
      "verdict": "infeasible",
      "reason": "no sufficiently long uninterrupted interval"
    },
    {
      "id": "deadline_tie",
      "horizon_idle_ticks": 6,
      "eligible_windows": [
        [
          4,
          8
        ]
      ],
      "eligible_ticks": 4,
      "longest_run_ticks": 4,
      "start": 4,
      "end": 8,
      "verdict": "feasible",
      "reason": "one uninterrupted interval fits"
    },
    {
      "id": "adjacent_records",
      "horizon_idle_ticks": 6,
      "eligible_windows": [
        [
          2,
          8
        ]
      ],
      "eligible_ticks": 6,
      "longest_run_ticks": 6,
      "start": 2,
      "end": 6,
      "verdict": "feasible",
      "reason": "one uninterrupted interval fits"
    },
    {
      "id": "gap_and_late_tail",
      "horizon_idle_ticks": 6,
      "eligible_windows": [
        [
          2,
          5
        ],
        [
          6,
          8
        ]
      ],
      "eligible_ticks": 5,
      "longest_run_ticks": 3,
      "start": null,
      "end": null,
      "verdict": "infeasible",
      "reason": "no sufficiently long uninterrupted interval"
    }
  ],
  "hand_derivations": [
    {
      "id": "early",
      "arithmetic": "8-2=6 total; eligible [2,8) has length 6; 2+4=6 <= 8."
    },
    {
      "id": "late",
      "arithmetic": "12-6=6 total; clipping at deadline 8 leaves 8-6=2 < 4."
    },
    {
      "id": "before_release",
      "arithmetic": "6-0=6 total; clipping at release 2 leaves 6-2=4; 2+4=6."
    },
    {
      "id": "split_after_release",
      "arithmetic": "(3-0)+(8-5)=6 total; eligible lengths (3-2)+(8-5)=1+3=4; maximum 3 < 4."
    },
    {
      "id": "two_halves",
      "arithmetic": "(4-0)+(8-6)=6 total; eligible lengths (4-2)+(8-6)=2+2=4; maximum 2 < 4."
    },
    {
      "id": "deadline_tie",
      "arithmetic": "(2-0)+(8-4)=6 total; [0,2) contributes zero after release; eligible 8-4=4; 4+4=8."
    },
    {
      "id": "adjacent_records",
      "arithmetic": "(4-2)+(8-4)=2+4=6 total; adjacent records merge to [2,8), length 6; earliest finish 2+4=6."
    },
    {
      "id": "gap_and_late_tail",
      "arithmetic": "(5-2)+(9-6)=3+3=6 total; deadline clipping leaves 3+2=5 eligible; maximum 3 < 4."
    }
  ],
  "illustration_executed": false,
  "target_imports": 0,
  "target_executions": 0
}
```

## License for the original code and worksheet

```text
MIT License

Copyright (c) 2026 Nodus Compute

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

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
