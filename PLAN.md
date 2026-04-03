# PLAN — Implementation Runbook

## Phase 1: Project scaffold

- Set up TypeScript Cloudflare Worker config.
- Configure Durable Object binding and migration.
- Add scripts for dev, test, typecheck, deploy.

## Phase 2: Typed API contracts

- Create shared API interfaces in `src/types/api.ts`.
- Create environment/DO interfaces in `src/types/env.ts`.

## Phase 3: Routing + onboarding endpoint

- Implement `GET /` with instructions and generated channel URL.
- Route `POST /<guid>` and `GET /<guid>?since=` to Durable Object.

## Phase 4: Channel storage logic

- Implement Durable Object message persistence.
- Add validation and error envelopes.
- Keep message ordering stable.

## Phase 5: Limits and cleanup

- Enforce 2MB retained channel cap.
- FIFO-evict oldest messages when cap exceeded.
- Schedule and execute 1-hour inactivity cleanup alarms.

## Phase 6: Test and validate

- Add unit tests for:
  - GUID/body/query validation
  - size helpers
  - FIFO eviction logic
- Run typecheck and tests.

## Phase 7: Docs and handoff

- Finalize `README.md`, `PRD.md`, `PLAN.md`.
- Ensure docs align with current API schema and behavior.

## Verification checklist

1. `GET /` returns instructions + generated URL.
2. `POST /<guid>` stores message and returns expected schema.
3. `GET /<guid>?since=` returns deltas in ascending order.
4. Over-cap writes trigger FIFO eviction and remain <= 2MB.
5. Inactive channels clean up after ~1 hour.
6. All tests and typecheck pass.
