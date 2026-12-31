<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Checking changes

- Use `pnpm exec next typegen`, `pnpm exec tsc --noEmit` and `pnpm lint` to check route types, TypeScript, and lint.
- Sessions use Docker in development and Daytona in production. See `lib/sessions/machine.server.ts` for the lifecycle. Run `docker ps --filter label=agent.session` to list local machines.

# Conventions

- API routes wrap their handler in `route()` from `lib/http.server.ts`, authenticate with `requireUserId` or `requireProject` (`lib/projects/access.server.ts`), parse input with `parseJson`/`parseSearchParams`, and throw `HttpError` for expected failures. The API-only proxy rejects requests without a session cookie; handlers still validate sessions and resource access.
- Agent code (prompts, tools, context management) lives in `ai/`. Prompt files under `ai/prompts/` are product behaviour: change their wording only on purpose.
- Migrations live in `prisma/migrations/`. Add new ones with `pnpm exec prisma migrate dev --name <change> --create-only`; note that `migrate dev` also applies any pending migrations to the local database.
- Do not add tests for frontend code (`components/`, `hooks/`, client-only UI utilities).
- No backward compatibility, ever: when changing or removing something, delete the old path completely (UI, API fields, types, query params, routes, database columns via a migration). No shims, aliases, redirects, fallbacks or deprecated code.
