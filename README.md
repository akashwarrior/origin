# <img src="public/brand/origin-mark.svg" width="30" height="30" alt=""> Origin

Origin is a coding agent that runs each task in its own Linux workspace. It can reproduce a bug, edit code, run tests and open a pull request without touching your local checkout.

You can open a terminal in the workspace, test the running app in a browser or ask a side question with `/btw` while the agent works. Sessions keep their files and dependencies between runs.

## Architecture

```mermaid
flowchart LR
    UI(Web app) <--> API(Next.js API)
    API <--> Data[(PostgreSQL · Redis · S3)]
    API --> Queue(Vercel Queues) --> Agent(Agent worker)
    API <--> VM(Docker or Daytona)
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

On Vercel, the [queue consumer](app/jobs/agent/route.ts) runs the [agent loop](ai/agent.ts). Development runs it directly in Next.js. The agent runs commands and background servers through the [Daytona Process API](lib/sessions/daytona.ts) in production and `docker exec` locally.

The terminal list contains only shells you open. Closing a tab detaches the shell. The trash button stops it. Next.js checks ownership and signs a short-lived connection to a Daytona PTY. The terminal sends keystrokes directly to Daytona. Docker terminals and browser automation use the [workspace server](lib/sessions/workspace/server.ts).

PostgreSQL stores session history, Redis holds live streams and short-lived checkpoints, and S3 stores attachments and workspace backups.

Daytona gets read-only access to the selected repository. When you explicitly ask for a pull request, the worker checks your permissions, [pushes the commits](lib/sessions/git.server.ts) to a separate branch and opens or updates the pull request. GitHub write credentials stay on the server. Expanding a PR in chat loads its current status and checks from GitHub. The [GitHub webhook](app/api/webhooks/github/route.ts) marks an open PR as merged in the sidebar only if it matches the latest main run’s published PR. Keep the Origin session link in the PR description so the webhook can find it.

## Local development

Install Node.js 24+, pnpm, Git and Docker. Start PostgreSQL and Redis locally.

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

Open [localhost:3000](http://localhost:3000) and sign up with email. Docker builds the workspace image on your first task.

Development sessions use privileged Docker containers so the agent can run Docker Compose. Only run trusted code on your development host. Choose a [machine size](#workspace-sizes) under **Cloud** in the composer. Origin remembers your choice in this browser.

### Optional integrations

- **GitHub** — For private repositories and pull requests, configure a GitHub App using the URLs and events in [`.env.example`](.env.example). Restart Origin and connect it under **Settings → GitHub**.
- **File uploads** — Create a `project-assets` bucket in MinIO or another S3-compatible service. Set the `S3_*` variables and allow uploads from `http://localhost:3000`.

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

Docker and Daytona use Debian 13 and the same CPU and memory presets. Docker caps resources at the host’s capacity and uses local volumes. Daytona manages the disk size.

| Size             | CPU |  RAM |
| ---------------- | --: | ---: |
| Small            |   2 | 2 GB |
| Medium (default) |   2 | 4 GB |
| Large            |   4 | 4 GB |
| XL               |   4 | 8 GB |

Both use `/workspace`. Docker includes Node.js, Chromium and Playwright Core. On Daytona's default image, Origin installs Node.js on first boot and Chromium and Playwright Core on first browser use.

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
