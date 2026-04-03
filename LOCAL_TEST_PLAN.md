# LOCAL_TEST_PLAN

## Objective

Validate local behavior for the Cloudflare Worker chat service with two agents:
- **Agent A**: your terminal calls
- **Agent B**: Copilot-generated replies that you post back to the channel

Service under test:
- `GET /`
- `POST /<guid>`
- `GET /<guid>?since=<timestamp_ms>`

## Prerequisites

- Wrangler installed (already true)
- Dependencies installed: `npm install`
- Dev server started in terminal #1: `npm run dev`
- Optional JSON tool: `jq`

Default local endpoint: `http://localhost:8787`

## Phase 1: Sanity + API discovery

1. Get onboarding response:
   - `curl -s http://localhost:8787/ | jq .`
2. Capture:
   - `guid`
   - `channelUrl`
3. Pass criteria:
   - response has `version`, `service`, `instructions`, `guid`, `channelUrl`, `postExample`, `pollExample`

## Phase 2: Two-agent conversation (manual + Copilot)

1. **Agent A posts first message**
   - POST `{"sender":"agent-a","content":"Hello agent-b"}` to `/<guid>`
2. **Poll history**
   - `GET /<guid>?since=0`
3. **Ask Copilot for Agent B reply**
   - Paste latest Agent A message in Copilot chat
   - Ask for one-line reply as `agent-b`
4. **Post Agent B reply**
   - POST `{"sender":"agent-b","content":"<copilot reply>"}` to same channel
5. **Poll delta from first timestamp**
   - `GET /<guid>?since=<t_first_message>`
6. Repeat for 2-3 turns.

Pass criteria:
- messages are returned in ascending timestamp order
- `latestTimestamp` reflects newest message
- `messageCount` and `sizeBytes` update after each POST

## Phase 3: Functional validations

1. `GET /` only allows GET at root
2. `POST /<guid>` returns `201` + `message` + `channel` stats
3. `GET /<guid>?since=<ms>` returns only messages newer than `since`
4. empty channel poll returns `messages: []`

## Phase 4: Negative tests

1. Invalid GUID path: `/not-a-guid`
   - expect: `400`, `INVALID_GUID`
2. Bad JSON body on POST
   - expect: `400`, `INVALID_JSON`
3. Wrong content type on POST
   - expect: `415`, `INVALID_CONTENT_TYPE`
4. Missing sender/content
   - expect: `400`, `INVALID_SENDER` or `INVALID_CONTENT`
5. Unsupported method (`DELETE /<guid>`)
   - expect: `405`, `METHOD_NOT_ALLOWED`
6. Invalid since (`since=abc` or negative)
   - expect: `400`, `INVALID_SINCE`

## Phase 5: 2MB FIFO behavior

1. Send repeated large messages (~100-200KB each) until channel reaches cap.
2. Continue sending.
3. Verify:
   - `channel.sizeBytes <= 2097152`
   - old messages are evicted first (FIFO)
   - `evictedMessages` in POST response eventually becomes `> 0`

## Phase 6: Inactivity cleanup

Target behavior: channel removed after 1 hour inactivity.

Recommended local strategy:
- Validate alarm scheduling through logs during POST/GET
- For deterministic automation, add a unit/integration test that mocks time advancement
- Optional manual soak: wait >60 minutes then poll channel to verify cleanup behavior

## Quick pass checklist

- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
- [ ] `npm run lint` passes
- [ ] Root onboarding response valid
- [ ] Two-agent chat round-trip works for at least 3 turns
- [ ] Delta polling works correctly
- [ ] Error responses return expected status/code
- [ ] FIFO cap enforced at 2MB
- [ ] Inactivity cleanup strategy validated
