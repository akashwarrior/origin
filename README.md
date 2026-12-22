# Origin

An autonomous software engineer. You describe a task; the agent gets a private Ubuntu workspace (Daytona or local Docker), clones the repositories it needs, sets up their environment itself, makes and verifies the change, and opens a GitHub pull request. On the session page, the conversation sits in the middle and a right-hand pane opens tools as tabs: Progress (plan and commands), Files (explorer and editor), Changes (git diff), an interactive Terminal, and read-only side chats (`/btw`).

PostgreSQL stores sessions, chat runs, shell history and pull requests. S3-compatible storage holds attachments. Redis carries resumable chat streams. A database `Project` row is one session (the auth library already uses the name `Session`).

## How a session works

- The home composer creates a session with a machine type (`lib/sessions/machines.ts`) and hands it the first message.
- On each turn the server boots or wakes the machine (`lib/sessions/machine.server.ts`), describes it to the agent (`lib/sessions/session-context.server.ts`) and runs the agent (`ai/agent.ts`) with its tools (`ai/tools/`): `shell`, `readFile`, `editFile`, `writeFile`, `searchCode`, `findFiles`, `fetchUrl`, `updatePlan`, `openPullRequest`, `webSearch`, `remember`, `requestUserInput`, and `subagent` / `stopSubagent` for background subagents.
- `/workspace` on the machine persists on disk, so clones and installed dependencies survive sleep. The machine sleeps after 10 idle minutes (`MACHINE_IDLE_SLEEP_MS`) and wakes on the next message.
- Sign in with email and password, Google or GitHub. GitHub is optional and goes through the Origin GitHub App: connect it (sign in with it, or Connect GitHub in Settings or the composer), then install the app on the accounts and repositories Origin may use. A new session can start from one of those repositories on a chosen branch, cloned onto its machine. Without GitHub, the agent can still clone public repositories. The selected repository is the only publication target. The backend verifies push access and publishes committed changes to a separate `agent/` branch. The GitHub App opens or updates the PR.
- The repositories the app is installed on (most recently pushed first) are listed to the agent in every session; nothing has to be configured per repository.

## Local development

Run PostgreSQL, Redis, and an S3-compatible service such as MinIO. Create the storage bucket before starting the app. Local development defaults to Docker. The server builds the `agent-machine` image on first use. To test hosted sandboxes locally, configure Daytona as described below.

Set these values in `.env.local` or in the server environment.

| Variable                                                  | Purpose                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------ |
| `DATABASE_URL`                                            | PostgreSQL connection string                                 |
| `REDIS_URL`                                               | Redis connection string for chat streams and cleanup retries. Enable persistence and avoid key eviction.                     |
| `DEV_ORIGIN` | Optional extra development origin, including scheme and port, for LAN access. |
| `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`                   | App origin and session secret                                |
| `PREVIEW_ORIGIN` | HTTPS base for wildcard preview hosts, on a dedicated domain separate from Origin. Leave unset for local development. |
| `PREVIEW_PORT` | Optional loopback port for the standalone proxy, default 3101. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Password reset emails via Resend. Use a verified sender such as `Origin <support@example.com>`. |
| `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | S3-compatible object storage                                 |
| `S3_BUCKET`, `S3_REGION`                                  | Defaults to `project-assets` and `us-east-1`                 |
| `MUSE_API_KEY`                                            | Coding agent model access                          |
| `EXA_API_KEY`                                             | Web search                                                   |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`                | The GitHub App's client id and a client secret (GitHub sign-in and connecting GitHub) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                | Optional Google sign-in                                      |
| `GITHUB_APP_PRIVATE_KEY`                                  | The app's private key (PEM, pasted any way: line breaks are restored) |
| `GITHUB_WEBHOOK_SECRET` | A separate random secret matching the GitHub App webhook. |
| `MACHINE_PROVIDER` | `docker` in development, `daytona` in production. Set explicitly and consistently for the app and preview service. |
| `DAYTONA_API_KEY` | Server-only key for the Daytona v0 API with sandbox, SSH access and Secrets permissions. |
| `MACHINE_ENABLE_DOCKER` | Opt in to privileged nested Docker with `1` for trusted local development only. Disabled in production. |
| `MAX_ACTIVE_MACHINES` | Maximum machines starting or running at once per account, default 3. |
| `RUN_USAGE_LIMIT_USD` | Model spending threshold for one run, default 5. |
| `MACHINE_IDLE_SLEEP_MS`                                     | Idle time before a session machine sleeps (default 600000)   |
| `MONTHLY_USAGE_LIMIT_USD` | Model spending threshold per account per UTC month, default 25 USD |

The storage endpoint must be reachable from browsers for direct uploads and downloads. Configure the bucket to allow uploads from the app origin.
When switching storage backends, copy existing objects with their original keys so saved projects can still load their files and attachments.

```sh
pnpm install --frozen-lockfile
pnpm exec prisma migrate deploy
pnpm exec prisma generate
pnpm dev
```

### Demo sessions

Sign in locally and run `pnpm demo`, then refresh Origin. If several accounts exist, use `pnpm demo --email you@example.com`. Repeating the command adds only missing examples. Start with the pinned webhook session to see an opened PR, a follow-up change and expandable checks.

The examples use saved conversations and fictional GitHub snapshots. Links to those PRs have no live review behind them. The seed starts no machines or agent runs and records no usage. Sending a message or answering the sample question starts a real turn.

Use `pnpm demo --clear` with the same account selection to remove the samples. Sessions with real runs, attachments or extra threads are preserved.

### Machine access and free beta limits

For local Docker, install Git on the app host. Origin checks out the selected branch in a clean backend repository and sends a Git bundle into Docker. Shells have local history and public network access. Private GitHub fetch and CLI access inside the machine use Daytona only. End any terminals and processes started with credentials by an earlier release before using an existing workspace with untrusted code. Old privileged Docker machines cannot resume if nested Docker is disabled.

For Daytona, set `MACHINE_PROVIDER=daytona` and `DAYTONA_API_KEY` on both services. This integration targets [Daytona v0](https://www.daytona.io/docs/en/ssh-access/) at `https://app.daytona.io/api`. The app uses the workspace Dockerfile, including Playwright, to build a private sandbox. The app and preview proxy need OpenSSH, outbound access to the Daytona SSH gateway and a verified entry for `ssh.app.daytona.io` in the service account's known_hosts. The app host also needs Git. Provider selection is global. Switching providers does not transfer existing disks or delete old machines. Finish or archive existing work before switching.

Origin checks the owner's repository access and provisions a [Daytona Secret](https://www.daytona.io/docs/secrets/) restricted to `github.com` and `api.github.com`. Git and gh receive a placeholder for a read-only installation token scoped to the selected repository. Any code in that session can use those read permissions. Active machine requests refresh the token after 45 minutes. The backend publishes through `openPullRequest` using a temporary bare repo, a bundle of committed changes (up to 256 MiB), and the owner's authorization. No write token goes to the workspace.

Spending is estimated from model usage. Origin checks completed work before starting another model step. Overlapping calls and the last step can exceed a threshold. Sandbox time and third-party services are separate costs. Each account has independent one-minute limits for new sessions (10), agent runs including background runs (30), and review chats (20).

### Private previews

With `BETTER_AUTH_URL=http://localhost:3000`, `pnpm dev` starts the preview proxy on `127.0.0.1:3101`. The browser opens `http://<project>-<port>.localhost:3101`. Use a browser that resolves subdomains of localhost. Preview authorization uses Redis 6.2 or newer and the same PostgreSQL instance as Origin. Opening a preview requires a running session and an active HTTP server in the container.

For a hosted deployment, configure the app and preview host.

1. Set `BETTER_AUTH_URL` to the app's HTTPS URL and `PREVIEW_ORIGIN` to a separate domain such as `https://originpreview.example`. Use a different registrable domain from the app. Leave the wildcard out of the variable.
2. Run `pnpm preview:proxy` alongside `pnpm start` using Node 24 or newer, with the same database, Redis and origin settings. The proxy binds only to loopback. If the hosted app has no preview origin configured, the embedded browser remains available.
3. Point wildcard DNS and TLS for `*.originpreview.example` to a reverse proxy. Forward requests to `127.0.0.1:3101` over HTTP/1.1 with the original Host, Origin and WebSocket upgrade headers. Disable caching and response buffering, omit cookies and query strings from logs and rate-limit unauthenticated traffic. Keep the app and preview virtual hosts separate.

Opening a private link redirects through Origin for sign-in and project ownership checks. A browser-bound code expires in 60 seconds and can only be used once. The proxy keeps a host-only preview cookie for one hour. Every request checks the original login, project ownership and running machine. Open streams and WebSockets recheck every 15 seconds. Keep `/.origin/authorize` reserved on preview hosts. Previews support HTTP and WebSockets inside the container, with TLS terminated at the public edge. They block iframe embedding and service worker registration.

To verify a deployment, open a nested page in the session browser, open it in a new tab, and refresh it. Paste the address into another browser profile and confirm a different account is denied. Sign out of Origin in the owner profile and verify the next refresh requires sign-in and any live reload connection closes.

### Password recovery

Set `BETTER_AUTH_URL` to the public HTTPS origin of the app, configure `RESEND_API_KEY` and `EMAIL_FROM` on the server, and restart Origin. Keep click tracking off for reset emails. If any of these settings are missing, password recovery is disabled. Sign-in and sign-up still work.

Use **Forgot password?** on the sign-in page to request a single-use link. The link expires in 30 minutes. Changing the password signs out existing sessions.

### Registering the GitHub App

Create it once at GitHub → Settings → Developer settings → GitHub Apps → New GitHub App (or under an organization):

- **Homepage URL:** `<BETTER_AUTH_URL>`
- **Callback URL:** `<BETTER_AUTH_URL>/api/auth/callback/github`, with **Expire user authorization tokens** on. Leave **Request user authorization (OAuth) during installation** off.
- **Setup URL:** `<BETTER_AUTH_URL>/api/github/installed`, with **Redirect on update** on.
- Enable the webhook at `<BETTER_AUTH_URL>/github/webhook` with content type `application/json`, SSL verification enabled and the same secret as `GITHUB_WEBHOOK_SECRET`. Subscribe to Pull request, Pull request review, Check run, Check suite, Status and Push events.
- Origin [validates GitHub deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) before scheduling a read of the affected PRs. A background task uses the owner's GitHub permissions to fetch the latest commit, checks, review decision and conflicts. The sidebar and chat read cached results. Check details show up to 100 entries with a link to the full list.
- Check for a successful ping in GitHub's recent deliveries. Use a test PR to verify an external push, review, check failure, merge and close. Open a different session during the test to verify unread titles. Sleeping sessions retain their outcomes.
- **Repository permissions:** Contents, Pull requests, Issues and Workflows read & write; Checks, Commit statuses and Metadata read.
- **Account permissions:** Email addresses read.
- **Where can it be installed:** any account.

Then copy the client id, generate a client secret and a private key, and set the variables above.

## Code layout

| Path                                      | Contents                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/(workspace)/` | Home composer, session page and settings. API routes wrap their handler in `route()` from `lib/http.server.ts` and authenticate with `requireUserId` or `requireProject`. |
| `lib/preview/` | Private HTTP and WebSocket proxy, one-time authorization and Daytona or Docker transport |
| `lib/sessions/` | Session machines (Daytona and Docker), GitHub, machine catalog, session context and shared types |
| `lib/project-chat/` | Threads (session chat, subagents, side chats), chat runs, leases, streams, the subagent host |
| `ai/` | The agent: system prompt (`ai/prompts/agent.ts`), tools (`ai/tools/`), context (`ai/context/`) and subagents |
| `components/` | One folder per area: `shell`, `chat`, `session` (right-hand pane: tabs, files/editor, terminal), `home`, `settings`, `auth`, `common`, `prompt-input` (the composer), `landing`; `ui` holds the HextaUI/shadcn primitives. |
| `components/landing/` | The public landing page |

## Deployment

Use long-running Node processes for the app and preview proxy. Run `pnpm check:launch` as the service user with the intended production environment. It checks required settings, URLs, limits, local binaries and the presence of an SSH host entry. Verify the host fingerprint independently. The check makes no network calls and cannot validate credentials, DNS, TLS or provider permissions. Apply the Prisma migrations before starting a release.

On startup the Node server checks for interrupted runs, queued work, expired uploads and pending session cleanup. It polls for pending GitHub PR updates every five seconds. A delete reserves a retry in Redis before removing the project. If Redis is unavailable the project stays intact. A 202 response means the session is gone and cleanup will retry. When using local Docker, keep sessions on the same Docker host across restarts. The browser, terminal and immediate steering connections still belong to the serving process.

### Live acceptance checks

Use a disposable private repository and two test accounts. Confirm a fresh Daytona session can clone, fetch and read an issue with gh. Confirm GitHub writes go through the PR tool. Make two commits in separate turns and verify one PR updates, the default branch stays unchanged and drafts stay local. Check that another repository is inaccessible. Retest a fetch after token refresh. Test interactive terminal resize, file conflicts, a browser screenshot, hot reload and a sleep/resume cycle. Delete the test session and check that the sandbox and its named Secret are removed. Request a password reset for the test inbox and verify delivery, link expiry, single use and logout on the other browser.

## Release checks

Run these checks locally before release. The [agent evals](evals/README.md) run separately. Use `pnpm eval:check` to validate the tasks in Docker without calling the model.

```sh
pnpm exec next typegen
pnpm exec tsc --noEmit
pnpm lint
pnpm test
pnpm build
```
