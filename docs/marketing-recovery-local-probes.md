# Corrective local probes — preliminary, not acceptance

Synthetic PGlite, fake providers, no network, no customer data. The runnable
source is in `marketing-corrective-handoff.md`. Probe A's time-advance SQL was
extended to `state in ('retry_wait','slot_wait')`; Probe B advances
`autopilot_plan_retry_after` before run 2, as permitted in the handoff.

## Probe A

```
RECOVERS | 1 json_validate_failed on every try | first=content_generation_failed calls=3 | second created=1 code=- | state=ready
RECOVERS | 2 missing visual brief | first=content_generation_failed calls=1 | second created=1 code=- | state=ready
RECOVERS | 3 caption over 2200 characters | first=content_generation_failed calls=1 | second created=1 code=- | state=ready
RECOVERS | 4 HTTP 401 | first=content_generation_failed calls=1 | second created=1 code=- | state=ready
RECOVERS | 5 channel opted out, no provider call | first=plan_channel_opted_out calls=0 | second created=1 code=- | state=ready
BLOCKED  | 6 transport failure, outcome unknown | first=content_generation_failed calls=1 | second created=0 code=slot_generation_uncertain | state=uncertain
```

## Probe B

```
run 1: failure=media:plan_failed cards=0 planCalls=1 jobs=0 generations=[{"status":"failed","error_code":"preparation_failed"}] credits=[{"status":"granted","credits":15},{"status":"refunded","credits":40}]
run 2: failure= cards=0 planCalls=2 jobs=1 generations=[{"status":"failed","error_code":"preparation_failed"},{"status":"generating","error_code":null}] credits=[{"status":"granted","credits":15},{"status":"refunded","credits":40},{"status":"settled","credits":40}]
```

Probe B makes two plan calls and one video job, and only one new 40-credit
ledger row is live; its status is **settled**, not the requested literal
`reserved` state. The existing video orchestrator settles after accepting a
provider handle. Do not mark this as an exact acceptance pass without resolving
the ledger-state requirement. The simulated `granted` row is starter-credit
fixture data; no actual credit was issued.

The two new migrations have not been tested with native multiple concurrent
PostgreSQL connections. Full-suite baseline comparison and the exact earlier
191-test rerun have not completed. No deployment, shared database migration,
real provider generation, publication, or customer credit adjustment occurred.
