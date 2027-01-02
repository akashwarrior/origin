# <img src="public/brand/origin-mark.svg" width="30" height="30" alt=""> Origin

Origin is a coding agent that runs each task in its own Linux workspace. It can reproduce a bug, edit code, run tests and open a pull request without touching your local checkout.

You can open a terminal in the workspace, test the running app in a browser or ask a side question with `/btw` while the agent works. Sessions keep their files and dependencies between runs.

[Agent evaluation results](evals/RESULTS.md)

## Architecture

```mermaid
flowchart LR
    UI(Web app) <--> API(Next.js API)
    API <--> Data[(PostgreSQL · Redis · S3)]
    API --> Queue(Vercel Queues) --> Agent(Agent worker)
    API <--> VM(Docker Sandboxes or Daytona)
    API <--> GitHub(GitHub App)
    Agent <--> GitHub
    Agent <--> Data
    Agent <--> Model(Muse API)
    Agent <-->|Tools| VM
    classDef core fill:#1739ce,color:#fff,stroke:#1739ce
    classDef service fill:#eff3ff,color:#172650,stroke:#87a3ff
    class API,Agent core
    class UI,Data,GitHub,Model,VM,Queue service
```

On Vercel, the [queue consumer](app/jobs/agent/route.ts) runs the [agent loop](ai/agent.ts). Development runs it directly in Next.js. The agent runs commands and background servers through the [Daytona Process API](lib/sessions/daytona.ts) in production and the [Docker Sandboxes SDK](lib/sessions/docker-machine.server.ts) locally.

The terminal list contains only shells you open. Closing a tab detaches the shell. The trash button stops it. Next.js checks ownership and signs a short-lived connection to a Daytona PTY. The terminal sends keystrokes directly to Daytona. In development, Next.js connects to Docker’s native PTYs through the Sandboxes SDK. The [workspace server](lib/sessions/workspace/server.ts) handles browser automation and forwards local previews to apps listening on the sandbox’s loopback interface.

PostgreSQL stores visible replies and activity summaries in `ChatMessage`. Expanding a run loads its steps from `ChatRun`. Origin compresses model history and context checkpoints with Brotli. Redis holds live streams and short-lived binary checkpoints for worker handoffs. S3 stores attachments and workspace backups.

Daytona gets read-only access to the selected repository. When you explicitly ask for a pull request, the worker checks your permissions, [pushes the commits](lib/sessions/git.server.ts) to a separate branch and opens or updates the pull request. GitHub write credentials stay on the server. Expanding a PR in chat loads its current status and checks from GitHub. The [GitHub webhook](app/api/webhooks/github/route.ts) marks an open PR as merged in the sidebar only if it matches the latest main run’s published PR. Keep the Origin session link in the PR description so the webhook can find it.

## Local startup measurements

On 2027-01-02, five Docker Sandboxes (sbx v0.57.0, default Linux environment, 2 CPUs, 4 GB each) ran the same prompt in three states. Each cycle created a workspace, put it to sleep, resumed it and then reused it while running. All 15 runs produced complete scorecards.

| Workspace | Samples |      Workspace wait |      Checkout |  First agent output |
| --------- | ------: | ------------------: | ------------: | ------------------: |
| New       |       5 | 5,825 (5,743–7,220) | 172 (132–217) | 7,844 (7,203–9,331) |
| Sleeping  |       5 | 1,533 (1,471–1,709) |    50 (38–59) | 3,374 (3,091–4,054) |
| Running   |       5 |          27 (26–32) |    35 (34–40) |   1,812 (751–2,401) |

Values are medians in milliseconds with the observed range in parentheses. The first output clock starts at run creation and stops at the first reasoning, text or tool-input event. It includes workspace preparation. The columns overlap.

The local runner called `startProjectChat` directly on Origin base `53618c6` with the working-tree changes. It used `muse-ember-1.1` and the prompt “Reply with just READY. Do not run any tools.” Git used a local copy of the pagination fixture at `dc4a243733a6f78d4e6cb68a818c15afc748c175`. Checkout includes the existing-directory check on resume. These figures exclude HTTP, Vercel delivery, live GitHub and Daytona.

New workspace setup dominated startup. The next experiment is to time sandbox creation and shell archive extraction separately, then compare against a sandbox with those tools preinstalled.

## Local development

Install Node.js 24+, pnpm, Git, Docker with Buildx and [Docker Sandboxes](https://docs.docker.com/sandboxes-api/connect/) (`sbx` v0.57.0 tested). Start PostgreSQL and Redis locally.

Enable the local Sandboxes API once. Docker applies this experimental runtime to **all new local sandboxes**. An `sbx` upgrade can affect existing sandboxes.

```sh
sbx login
sbx settings set platform.allowExperimentalFeatures true
sbx settings set feature.runtime-backend true
sbx daemon restart
sbx daemon status
```

```sh
git clone https://github.com/akashwarrior/origin.git
cd origin
pnpm install
cp .env.example .env.local
```

Set the following values in `.env.local`.

| Variable             | Local setup                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`       | Use a development database.                                                                          |
| `DIRECT_URL`         | Use the same local URL for Prisma migrations. The user needs permission to create a shadow database. |
| `REDIS_URL`          | Defaults to `redis://localhost:6379` in the example.                                                 |
| `BETTER_AUTH_SECRET` | Generate once with `openssl rand -hex 32`. This key encrypts OAuth access and refresh tokens.        |
| `MUSE_API_KEY`       | Required for live agent runs.                                                                        |

```sh
pnpm exec prisma migrate dev
pnpm exec prisma generate
pnpm dev
```

`pnpm dev` starts the Docker Sandboxes daemon if needed. If it stops while Next.js is running, use `sbx daemon start --detach` and retry the task.

Open [localhost:3000](http://localhost:3000) and sign up with email. The first local task uses Buildx to cache Node.js and desktop tools in `~/.cache/origin`. This can take a few minutes.

Each new development session runs in a Docker Sandbox with its own filesystem, Docker daemon and Compose. Origin disables automatic credential binding and mounts no host directories. Use `sbx ls` to see local sessions. Choose a [machine size](#workspace-sizes) under **Cloud** in the composer. Origin remembers your choice in this browser.

### Optional integrations

- **GitHub** — For private repositories and pull requests, configure a GitHub App using the URLs and events in [`.env.example`](.env.example). Restart Origin and connect it under **Settings → GitHub**.
- **File uploads** — Create a `project-assets` bucket in MinIO or another S3-compatible service. Set the `S3_*` variables and allow uploads from `http://localhost:3000`.

### Upgrading existing chat history

Skip this step for fresh installs. For an existing database, stop accepting new runs, let queued and active runs finish, then stop the app and back up the database. Export `DIRECT_URL` for the target database. Run each preparation script only if its migration is pending, then apply the migrations before restarting Origin.

```sh
pnpm exec prisma generate
pnpm exec prisma migrate status
node prisma/migrations/20270101161939_compress_model_messages/prepare.ts
node prisma/migrations/20270101175345_store_run_activity/prepare.ts
pnpm exec prisma migrate deploy
```

## Hosting on Vercel

Use Node.js 24, Fluid compute and `pnpm build`. The [Vercel configuration](vercel.json) fits the 300-second function limit and one daily cron job. [Vercel's terms](https://vercel.com/legal/terms) restrict Hobby to personal or non-commercial use.

- Publishing branches requires Git with HTTPS support on the agent worker's runtime `PATH`.
- Use a pooled `DATABASE_URL` with verified TLS for the app. Run `pnpm exec prisma migrate deploy` in a release environment with `DIRECT_URL` set explicitly. For Supabase, use the direct connection or the session pooler on port 5432 for migrations. The transaction pooler on port 6543 is for the app.
- Set `BETTER_AUTH_URL` to the public app URL. Set `PREVIEW_ORIGIN` to a separate HTTPS origin such as `https://preview.example.com` and attach `*.preview.example.com` to the same Vercel project. Keep the wildcard out of the variable. Use a separate registrable domain for untrusted previews when available.
- Set `DAYTONA_API_KEY` and generate an independent `CRON_SECRET` with `openssl rand -hex 32`. Use a shared Redis instance with TCP and Pub/Sub support. See [`.env.example`](.env.example) for integration settings.
- `MONTHLY_USAGE_LIMIT_USD` defaults to $50 per user per UTC calendar month. It covers model costs and Daytona sandbox charges. Delayed charges and work in progress can take the total over the limit.
- Vercel workers stop starting new steps and tools after 250 seconds. The next worker picks up any remaining calls from the checkpoint. Foreground shell commands get up to two minutes, depending on the remaining invocation time. Use a background process for longer work. If a worker times out during a tool call, retry manually to avoid replaying writes.
- The daily cron removes abandoned uploads and retries failed workspace deletions.

### Workspace sizes

Docker Sandboxes and Daytona use Debian 13 and the same CPU and memory presets. Local sessions cap CPU and memory at the host’s capacity. Stopping a sandbox preserves its files. Deleting it removes them.

| Size             | CPU |  RAM |
| ---------------- | --: | ---: |
| Small            |   2 | 2 GB |
| Medium (default) |   2 | 4 GB |
| Large            |   4 | 4 GB |
| XL               |   4 | 8 GB |

Both use `/workspace`. Origin copies Node.js and Playwright Core into new local sandboxes. Chromium and the desktop tools transfer on first use. On Daytona, Origin creates the workspace directories and configures Git. The agent checks which tools are available and installs dependencies as the task requires them. For repositories that use Docker or Compose, it checks whether the daemon is available.

**Browser** embeds the running app from its authenticated preview URL. Origin adds the inspector and console to embedded HTML only. Apps with restrictive framing or script policies may need to be opened in a separate tab.

**Desktop** shows the agent’s screen in a view-only panel. On Daytona, the viewer connects directly using a signed VNC URL. Hosted browser automation requires Node.js 24+, Chromium and Playwright Core under `$HOME/.local/lib/node_modules`.

Locally, opening Desktop or starting Chromium launches TigerVNC and Openbox on demand. The local preview service accepts a single-use ticket valid for 30 seconds. The VNC port stays inside the sandbox.

### Hosted workspaces

Use a [Daytona v2 project API key](https://www.daytona.com/docs/quickstart) with sandbox read, write and delete access, secret management and spending read access. In [Daytona Webhooks](https://www.daytona.com/docs/webhooks), register `https://<your-host>/api/webhooks/daytona` for `v2.sandbox.status_changed`. Set `DAYTONA_WEBHOOK_SECRET` to the endpoint’s signing secret.

New workspaces request the [Europe region](https://www.daytona.com/docs/regions). Daytona selects a city based on capacity.

Workers reset the idle timer during active runs. Daytona stops a workspace after 10 idle minutes by default or after 24 hours of continuous uptime. Both stops preserve files and end running processes.

### Workspace recovery

If Daytona loses a sandbox, choose **Restore backup** in the workspace panel. Origin takes a source snapshot after a run, after an editor save and before a manual stop. Terminal changes made after the last snapshot can be lost. A normal wake uses the existing Daytona filesystem.

Snapshots include the checkout, local commits, staged and unstaged changes, and untracked source files. GitHub access is still required for connected repositories, but the original branch can be gone. Origin skips ignored untracked files, common untracked secrets, dependencies and caches. Tracked files and commits can contain secrets.

Keep the S3 bucket private and grant the app list, read, write and delete access under `workspace-backups/`. Origin verifies each snapshot before replacing the previous one. The compressed limit is 64 MiB. If a snapshot fails, the workspace panel shows a warning and the last successful backup remains available. Deleting the session removes its backups.

## Testing

Run `pnpm test`, `pnpm lint` and `pnpm format:check` to check your changes. The workspace tests run local shell commands and need Bash, util-linux (including `script`), GNU utilities, ripgrep and Python 3.11 or newer. Use `pnpm format` to apply Prettier. The [agent evals](evals/README.md) run separately in Docker and measure how well the agent completes coding tasks.
