# <img src="public/brand/origin-mark.svg" width="30" height="30" alt=""> Origin

Origin is a coding agent that runs each task in its own Linux workspace. It can reproduce a bug, edit code, run tests and open a pull request without touching your local checkout.

You can open a terminal in the workspace, test the running app in a browser or ask a side question with `/btw` while the agent works. Sessions keep their files and dependencies between runs.

## Architecture

```mermaid
flowchart LR
    UI(Web app) <--> API(Next.js API)
    API <--> Data[(PostgreSQL · Redis · S3)]
    API <--> Agent(Agent loop)
    API <--> GitHub(GitHub App)
    Agent <--> Model(Muse API)
    Agent <-->|Tools| VM(Docker or Daytona)
    classDef core fill:#1739ce,color:#fff,stroke:#1739ce
    classDef service fill:#eff3ff,color:#172650,stroke:#87a3ff
    class API,Agent core
    class UI,Data,GitHub,Model,VM service
```

The [agent loop](ai/agent.ts) runs on the Next.js server. It calls the model and delegates file edits, shell commands and browser actions to the [workspace](lib/sessions/agent-environment.server.ts). PostgreSQL stores session history, Redis supports reconnecting to a live run, and S3 stores attachments.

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

| Variable             | Local setup                                                                      |
| -------------------- | -------------------------------------------------------------------------------- |
| `DATABASE_URL`       | Use a development database. Prisma needs permission to create a shadow database. |
| `REDIS_URL`          | Defaults to `redis://localhost:6379` in the example.                             |
| `BETTER_AUTH_SECRET` | Generate a secret with `openssl rand -hex 32`.                                   |
| `MUSE_API_KEY`       | Required for live agent runs. Leave it blank for the demo.                       |

```sh
pnpm exec prisma migrate dev
pnpm exec prisma generate
pnpm dev
```

Open [localhost:3000](http://localhost:3000) and sign up with email. Docker builds the workspace image on your first task.

New sessions default to 2 vCPUs and 2 GB of RAM. Choose **Cloud** below the composer to change the size, up to 4 vCPUs and 4 GB. Origin remembers your choice in this browser.

### Try the demo

Run `pnpm demo` in another terminal and refresh the page. The pinned session shows how a follow-up changes an open pull request. The examples use saved conversations and CI results. Sending a new message starts a live run.

Run `pnpm demo --clear` to remove the samples. If you have multiple accounts, add `--email you@example.com` to either command.

### Optional integrations

- **GitHub** — For private repositories and pull requests, configure a GitHub App using the URLs and events in [`.env.example`](.env.example). Restart Origin and connect it under **Settings → GitHub**.
- **File uploads** — Create a `project-assets` bucket in MinIO or another S3-compatible service. Set the `S3_*` variables and allow uploads from `http://localhost:3000`.

## Testing

Run `pnpm test` and `pnpm lint` to check your changes. The [agent evals](evals/README.md) run separately in Docker and measure how well the agent completes coding tasks.
