# <img src="public/brand/origin-mark.svg" width="30" height="30" alt=""> Origin

Origin is a coding agent that runs each task in its own Linux workspace. It can reproduce a bug, edit code, run tests and open a pull request without touching your local checkout.

You can open a terminal in the workspace, test the running app in a browser or ask a side question with `/btw` while the agent works. Sessions keep their files and dependencies between runs.

## Architecture

```mermaid
flowchart LR
    UI(Web app) <--> API(Next.js API)
    API <--> Data[(PostgreSQL · Redis · S3)]
    API --> Queue(Vercel Queues) --> Agent(Agent loop)
    API <--> VM(Docker or Daytona)
    API <--> GitHub(GitHub App)
    Agent <--> Model(Muse API)
    Agent <-->|Tools| VM
    classDef core fill:#1739ce,color:#fff,stroke:#1739ce
    classDef service fill:#eff3ff,color:#172650,stroke:#87a3ff
    class API,Agent core
    class UI,Data,GitHub,Model,VM,Queue service
```

The [agent loop](ai/agent.ts) runs in a queue worker on Vercel and directly in Next.js during development. Each [workspace](lib/sessions/workspace/server.ts) owns its shells and browser. PostgreSQL stores session history, Redis holds live streams and short-lived checkpoints, and S3 stores attachments and workspace backups.

When the agent publishes a change, the server checks your access and pushes a separate branch. [GitHub webhooks](app/github/webhook/route.ts) trigger a refresh of the pull request, so reviews, merge status and CI results appear in chat.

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
| `BETTER_AUTH_SECRET` | Generate a secret with `openssl rand -hex 32`.                                                       |
| `MUSE_API_KEY`       | Required for live agent runs. Leave it blank for the demo.                                           |

```sh
pnpm exec prisma migrate dev
pnpm exec prisma generate
pnpm dev
```

Open [localhost:3000](http://localhost:3000) and sign up with email. Docker builds the workspace image on your first task.

Development sessions use privileged Docker containers so the agent can run Docker Compose. Only run trusted code on your development host. Local sessions default to 2 vCPUs and 2 GB of RAM and support up to 4 vCPUs and 4 GB. Choose **Cloud** below the composer to change the size. Origin remembers your choice in this browser.

### Try the demo

Run `pnpm demo` in another terminal and refresh the page. The pinned session shows how a follow-up changes an open pull request. The examples use saved conversations and CI results. Sending a new message starts a live run.

Run `pnpm demo --clear` to remove untouched samples. Once you start a machine, delete that session from the sidebar so Origin can remove its storage too. If you have multiple accounts, add `--email you@example.com` to either command.

### Optional integrations

- **GitHub** — For private repositories and pull requests, configure a GitHub App using the URLs and events in [`.env.example`](.env.example). Restart Origin and connect it under **Settings → GitHub**.
- **File uploads** — Create a `project-assets` bucket in MinIO or another S3-compatible service. Set the `S3_*` variables and allow uploads from `http://localhost:3000`.

## Hosting on Vercel

Use Node.js 24, Fluid compute and `pnpm build`. The [Vercel configuration](vercel.json) fits the 300-second function limit and one daily cron job. [Vercel's terms](https://vercel.com/legal/terms) restrict Hobby to personal or non-commercial use.

- Use a pooled `DATABASE_URL` with verified TLS for the app. Run `pnpm exec prisma migrate deploy` in a release environment with `DIRECT_URL` set explicitly. For Supabase, use the direct connection or the session pooler on port 5432 for migrations. The transaction pooler on port 6543 is for the app.
- For Supabase poolers, paste the [database CA certificate](https://supabase.com/docs/guides/platform/ssl-enforcement) into `DATABASE_CA_CERT` as PEM. Omit SSL parameters from `DATABASE_URL` because they override the driver's CA settings. For migrations, save the certificate locally as `prisma/supabase-ca.crt` (ignored by Git) and use `sslmode=require&sslaccept=strict&sslcert=prisma/supabase-ca.crt` on `DIRECT_URL`.
- Set `BETTER_AUTH_URL` to the public app URL. Set `PREVIEW_ORIGIN` to a separate HTTPS origin such as `https://preview.example.com` and attach `*.preview.example.com` to the same Vercel project. Keep the wildcard out of the variable. Use a separate registrable domain for untrusted previews when available.
- Set `DAYTONA_API_KEY` and generate an independent `CRON_SECRET` with `openssl rand -hex 32`. Use a shared Redis instance with TCP and Pub/Sub support. See [`.env.example`](.env.example) for integration settings.
- `MONTHLY_USAGE_LIMIT_USD` defaults to $50 per user per UTC calendar month. It covers model costs and Daytona sandbox charges. Delayed charges and work in progress can take the total over the limit.
- The main agent checks out the selected repository before reading its instructions. Existing branches and local edits survive subsequent runs. Daytona provides read-only Git access. The worker pushes branches and opens pull requests with credentials held on the server.
- Vercel workers stop starting new steps and tools after 250 seconds. The next worker picks up any remaining calls from the checkpoint. Foreground shell commands get up to two minutes, depending on the remaining invocation time. Use a background process for longer work. If a worker times out during a tool call, retry manually to avoid replaying writes.
- GitHub webhooks trigger PR refreshes. While the session list is active, Origin checks for maintenance work at most once a minute. The daily cron also handles cleanup when nobody is online.

### Hosted workspaces

Production sessions use Daytona’s [prebuilt snapshots](https://www.daytona.io/docs/snapshots/). Choose a size under **Cloud** in the composer.

| Size             | vCPUs |  RAM |  Disk |
| ---------------- | ----: | ---: | ----: |
| Small            |     1 | 1 GB |  3 GB |
| Medium (default) |     2 | 4 GB |  8 GB |
| Large            |     4 | 8 GB | 10 GB |

Origin uses the snapshot’s Chromium and Corepack. On first startup it creates `/workspace` and enables pnpm and Yarn. Playwright Core installs under the sandbox user’s home directory the first time someone opens the browser. Daytona handles file reads and backup uploads during recovery.

In [Daytona Webhooks](https://www.daytona.io/docs/en/webhooks/), register `https://<your-host>/daytona/webhook` for `sandbox.created` and `sandbox.state.updated`. Set `DAYTONA_WEBHOOK_SECRET` to the endpoint’s signing secret. Workers keep active runs awake. By default Daytona stops an idle workspace after 10 minutes and archives it after an hour stopped.

### Workspace recovery

If Daytona loses a sandbox, choose **Restore backup** in the workspace panel. Origin takes a source snapshot after a run, after an editor save and before a manual stop. Terminal changes made after the last snapshot can be lost. A normal wake uses the existing Daytona filesystem.

Snapshots include the checkout, local commits, staged and unstaged changes, and untracked source files. GitHub access is still required for connected repositories, but the original branch can be gone. Origin skips ignored untracked files, common untracked secrets, dependencies and caches. Tracked files and commits can contain secrets.

Keep the S3 bucket private and grant the app list, read, write and delete access under `workspace-backups/`. Origin verifies each snapshot before replacing the previous one. The compressed limit is 64 MiB. If a snapshot fails, the workspace panel shows a warning and the last successful backup remains available. Deleting the session removes its backups.

## Testing

Run `pnpm test`, `pnpm lint` and `pnpm format:check` to check your changes. The workspace tests run local shell commands and need Bash, GNU utilities, ripgrep and Python 3.11 or newer. Use `pnpm format` to apply Prettier. The [agent evals](evals/README.md) run separately in Docker and measure how well the agent completes coding tasks.
