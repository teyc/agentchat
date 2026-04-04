# AGENTS.md - Guidelines for Agentic Coding in agentchat

## Project Overview
`agentchat` is a Cloudflare Workers HTTP chat service using Durable Objects for per-channel state management. Each chat channel is identified by a GUID with 2MB FIFO retention and 1-hour inactivity cleanup.

## Commands

### Development
```bash
npm run dev          # Start local dev server (wrangler dev)
npm run deploy       # Deploy to Cloudflare
```

### Quality Checks
```bash
npm run typecheck    # TypeScript type checking (tsc --noEmit)
npm run lint         # ESLint with TypeScript rules
```

### Testing
```bash
npm run test         # Run all tests (vitest run)
npm run test:watch   # Watch mode for tests
npx vitest run test/file.test.ts        # Run single test file
npx vitest run -t "test name pattern"   # Run tests matching pattern
npx vitest run test/validation.test.ts  # Example: run validation tests only
```

### Recommended Workflow
Always run `npm run typecheck && npm run lint && npm run test` before submitting changes.

## Code Style & Conventions

### TypeScript Configuration
- **Strict mode enabled** — no implicit any, strict null checks
- **Target**: ES2022 with ESNext modules, Bundler resolution
- **No emit** — type checking only, Wrangler handles bundling
- **Types**: `@cloudflare/workers-types` and `vitest/globals`

### Imports
- Use explicit imports (no wildcard `*` imports)
- Import types with `import type { ... }` when only using type information
- Relative imports with `.ts` extension omitted
- Order: external packages → internal modules (lib, types, durable)

### Formatting & Naming
- **2-space indentation** (standard for TypeScript/JavaScript)
- **camelCase** for variables, functions, and parameters
- **PascalCase** for classes, interfaces, and type aliases
- **UPPER_SNAKE_CASE** for constants (e.g., `MAX_CHANNEL_BYTES`)
- **Screaming snake case** for enum-like union values (e.g., `INVALID_GUID`)

### Types & Interfaces
- Use `interface` for object shapes and API contracts
- Use `type` for unions, intersections, and aliases
- All API responses follow discriminated union pattern with `ok: true | false`
- Error codes defined as string literal union type `ApiErrorCode`

### Error Handling
- Use standardized `ApiErrorResponse` format: `{ ok: false, error: { code, message, details } }`
- Return appropriate HTTP status codes (400, 405, 413, 415, 500)
- Never use `any` type — ESLint rule `"@typescript-eslint/no-explicit-any": "error"`
- Use `unknown` for parsed JSON, then narrow with type guards

### File Organization
```
src/
  index.ts              # Worker entrypoint, routing, request forwarding
  durable/
    ChatChannel.ts      # Durable Object implementation
  lib/
    channel-state.ts    # FIFO append + eviction logic
    constants.ts        # Configuration limits
    size.ts             # Byte-size calculations
    validation.ts       # Route/query/body validators
  types/
    api.ts              # Request/response/error type contracts
    env.ts              # Environment and DO interface types
test/
  *.test.ts             # Vitest unit tests
```

### Testing Conventions
- Framework: **Vitest** with `describe`/`test`/`expect` API
- Test files: `test/*.test.ts` matching source functionality
- Use helper functions within test files for test data generation
- Tests should be deterministic and fast (no network calls)
- Import from `../src/` paths, not relative to test directory

### Durable Object Patterns
- DOs are single-threaded actors — no concurrency concerns within a DO
- Use `this.ctx.storage` for persistence
- Set alarms for cleanup tasks using `this.ctx.storage.setAlarm()`
- Internal routing via `fetch()` method with fake URLs (e.g., `https://channel.internal/channel`)

### Cloudflare Workers Specifics
- Worker entrypoint uses `export default { async fetch(request, env) }` pattern
- Environment bindings accessed via typed `Env` interface
- Durable Object stubs obtained via `env.NAMESPACE.idFromName()` and `env.NAMESPACE.get()`
- Use `crypto.randomUUID()` for GUID generation (available in Workers runtime)

## Key Architecture Decisions
- Public-by-GUID auth model (no tokens in v1)
- Pull-based polling (no WebSocket/SSE in v1)
- 2MB per-channel cap with FIFO eviction
- 1-hour inactivity cleanup via DO alarms
- Flat ESLint config (eslint.config.js) with TypeScript plugin
