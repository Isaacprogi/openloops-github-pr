# openloops-github-pr

[![npm](https://img.shields.io/npm/v/openloops-github-pr)](https://www.npmjs.com/package/openloops-github-pr)
[![CI](https://github.com/YOUR_GITHUB_USER/openloops-github-pr/actions/workflows/ci.yml/badge.svg)](https://github.com/YOUR_GITHUB_USER/openloops-github-pr/actions/workflows/ci.yml)

A ready-made [openloops](https://github.com/jbarcosdev/openloops) agent, plus the tools behind it, for working with GitHub pull requests from a chat.

> "Summarize PR 42 and tell me if anything looks risky."
> "Are the checks passing on my open PRs?"
> "Comment on PR 17 asking for a rebase."

The package gives you two layers. Use `createPrAgent()` for a configured agent, or `createPrTools()` to add the tools to an agent you already have.

**Want to see it working first?** The [pr-agent-playground](https://github.com/YOUR_GITHUB_USER/pr-agent-playground) repo has a chat UI, a sandbox repo and a script that creates test pull requests, so you can try every tool on a real project in about ten minutes.

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [Create a GitHub token](#create-a-github-token)
- [Try it with a real agent](#try-it-with-a-real-agent)
- [Tools](#tools)
- [Options](#options)
- [Safety](#safety)
- [Troubleshooting](#troubleshooting)
- [Limits](#limits)
- [Develop](#develop)

## Install

```bash
npm i openloops-github-pr openloops nanosaas
```

`openloops` and `nanosaas` are peer dependencies, so you keep one copy of each. As with any openloops agent, your app provides MongoDB, the model and its API key.

## Quick start

```ts
import { Actor, configure } from 'nanosaas/common'
import { createPrAgent } from 'openloops-github-pr'

configure({ appName: 'openloops' }) // once, when your process starts

const agent = createPrAgent({
    allowedRepos: ['my-org/*'],
    getToken: (actor) => lookUpGithubToken(actor), // or set GITHUB_TOKEN
    enableWrites: true,
})

const actor = Actor.fromClaims({ userId: 'user_123' })

const result = await agent.run({
    input: { message: 'Summarize PR 42 in my-org/api' },
    options: { modelProvider: 'openai', modelName: 'gpt-6-luna' }, // omit to use the openloops default (Anthropic)
    actor,
})
console.log(result.data?.lastAnswer)
```

Two things that catch people out:

- **The default model is Anthropic** (`claude-haiku-5-5`, needs `ANTHROPIC_API_KEY`). If you only have another provider's key, pass `options.modelProvider` and `options.modelName` as above.
- **openloops reads the user's profile from MongoDB** on every run. In a real app the user already exists there. For a quick test with an invented id, attach a profile so nothing is looked up: `Actor.fromClaims({ userId }).withProfile({ _id: userId, preferences: {} })`. Without it the run fails with `{{resource_not_found}}`.

## Environment variables

Put these in a `.env` file at the root of your project and never commit it.

```dotenv
# Verbose logs while developing. Set IS_LOCAL=false and NODE_ENV=production for quieter logs.
IS_LOCAL=true
NODE_ENV=development

# MongoDB where openloops stores chats (local: mongodb://localhost:27017/)
OPENLOOPS_DB_URI="mongodb+srv://<user>:<password>@<cluster>.mongodb.net/"
OPENLOOPS_DB_NAME="openloops"

# Key of the model provider you chose
OPENAI_API_KEY=your_openai_key
# ANTHROPIC_API_KEY=your_anthropic_key   (needed for the default model)

# GitHub token, see the next section
GITHUB_TOKEN=your_github_token

# Optional, read by examples/try.ts: which model to use
MODEL_PROVIDER=openai
MODEL_NAME=gpt-6-luna
```

| Variable | Required | What it does |
| --- | --- | --- |
| `OPENLOOPS_DB_URI` | yes | MongoDB connection string. No spaces in it: put the password right after the colon. URL-encode special characters in the password. |
| `OPENLOOPS_DB_NAME` | yes | Database name openloops uses. |
| `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` | one of them | Key for the model provider you use. `ANTHROPIC_API_KEY` is needed for the default model. |
| `GITHUB_TOKEN` | unless you pass `getToken` | Used when `getToken(actor)` is not given or returns nothing. |
| `IS_LOCAL`, `NODE_ENV` | no | `IS_LOCAL=true` or `NODE_ENV=development` turns on debug logs, including full model prompts. |
| `MODEL_PROVIDER`, `MODEL_NAME` | no | Only used by `examples/try.ts`. In your own code pass `options.modelProvider` and `options.modelName` to `agent.run`. |
| `LLM_FALLBACK_PROVIDER`, `LLM_FALLBACK_MODEL` | no | openloops setting: the model used when nothing else chooses one. Set both or neither. |

## Create a GitHub token

The agent calls the GitHub API as the user, so it needs a token. Use the smallest permissions that work.

### Fine-grained token (recommended)

1. On GitHub, open **Settings**, then **Developer settings**, then **Personal access tokens**, then **Fine-grained tokens**, then **Generate new token**.
2. Give it a name and a short expiry (30 to 90 days).
3. Under **Repository access**, choose **Only select repositories** and pick the repos the agent may read. A repo you do not select returns 404 even when it is public.
4. Under **Repository permissions**, set:

   | Permission | Level | Why |
   | --- | --- | --- |
   | Pull requests | Read (use **Read and write** if you enable `add_pr_comment`) | List and read pull requests, files and comments, and post comments |
   | Checks | Read | The CI check summary in `get_pull_request` |
   | Metadata | Read | Added automatically |

5. Click **Generate token**, copy it once, and put it in `GITHUB_TOKEN`.

### Classic token

Tick **repo** for private repos, or **public_repo** for public ones only. Classic tokens reach every repo the account can see, so prefer a fine-grained one.

### In production

A personal token is fine for testing. In a real product, each user should connect their own GitHub account (an OAuth app or a GitHub App) and your `getToken(actor)` should return that user's token. The agent then only ever sees what that person can see.

## Try it with a real agent

The fastest way is the [pr-agent-playground](https://github.com/YOUR_GITHUB_USER/pr-agent-playground) repo. It has its own README with a full walkthrough.

To run the script in this repo instead:

1. Start MongoDB, for example `docker run -d -p 27017:27017 mongo:7`.
2. Clone this repo and run `npm ci`.
3. Create the `.env` file described above, with MongoDB, a model key and `GITHUB_TOKEN`.
4. Run it against a repo you can read, and a real pull request number:

   ```bash
   npx tsx --env-file=.env examples/try.ts owner/repo 42
   ```

A good run looks like this:

- The first answer is a real summary of that pull request, with its files and check status.
- The second step asks to post a comment, then **stops and waits for confirmation**. Nothing is posted.
- The status line prints `awaiting_user_confirmation`.

The script never posts anything on its own. To post, continue the same chat with "yes, go ahead".

## Tools

| Tool | What it does | Asks to confirm |
| --- | --- | --- |
| `list_pull_requests` | Open, closed or all PRs, newest activity first | no |
| `get_pull_request` | Description, branches, size, mergeability, review state, CI check summary | no |
| `get_pull_request_diff` | Changed files with capped patches | no |
| `list_pr_comments` | Conversation and inline review comments | no |
| `add_pr_comment` | Posts a comment (only with `enableWrites: true`) | **yes** |

## Options

| Option | What it does |
| --- | --- |
| `getToken(actor)` | Returns the GitHub token of the user running the agent. Falls back to `GITHUB_TOKEN`. |
| `allowedRepos` | `["owner/name", "owner/*"]`. Any other repo is refused before GitHub is called. Set it. |
| `defaultRepo` | Used when the model does not name a repo. |
| `enableWrites` | Adds `add_pr_comment`. Off by default, so the agent is read-only. |
| `maxDiffChars`, `maxTextChars` | Caps that keep large PRs out of the prompt. Defaults 30000 and 3000. |
| `baseUrl` | GitHub Enterprise API URL. |
| `fetch` | Custom `fetch`, for logging or tests. |
| `loop`, `guards`, `identity`, `productInfo`, `maxIterations`, `extraTools` | `createPrAgent` only. Passed to the openloops `Agent`. |

## Safety

- **Read-only by default.** Writing needs `enableWrites`, and every write is `destructive: true`, so openloops asks the user first.
- **Per-user tokens.** `getToken(actor)` keeps one person's GitHub access from reaching another's.
- **Repo allowlist** and strict `owner/name` validation, so the model cannot reach other repos or build odd URLs.
- **Untrusted content.** PR text, comments and diffs are written by other people, so every read tool carries an openloops `notice` telling the model to treat them as data.
- **Size caps** on diffs, descriptions and comment lists.
- Error messages never include the token.

The default agent's working rules (read the diff before judging, never claim checks pass without evidence, show the comment text before posting) are exported as `PR_AGENT_ABOUT`. openloops has no system prompt option, so they are set through `productInfo.about`. You can pass your own `productInfo` to replace them.

## Troubleshooting

| What you see | Cause and fix |
| --- | --- |
| `{{resource_not_found}}` and the run fails before any tool runs | The user id has no profile in MongoDB. Use `Actor.fromClaims({ userId }).withProfile({ _id: userId, preferences: {} })`, or create the user. |
| The run fails or returns nothing and you only have an OpenAI key | The default model is Anthropic. Pass `options: { modelProvider: 'openai', modelName: 'gpt-6-luna' }`. |
| `Not found (404)` from a tool | The repo or PR does not exist, or the token cannot see it. Check the repo name and the token's **Repository access**. |
| `GitHub denied access (403)` | The token lacks a permission. See [Create a GitHub token](#create-a-github-token). |
| `GitHub rejected the token (401)` | The token is wrong or expired. |
| `Repo ... is not in the allowed list` | Working as intended. Add the repo to `allowedRepos`. |
| Checks show as `unavailable` | The token lacks **Checks: Read**. The rest of the PR still works. |
| Very long logs with full prompts | `IS_LOCAL=true` turns on debug logging. Set `IS_LOCAL=false` and `NODE_ENV=production`. |
| `ECONNREFUSED` or a Mongo timeout | MongoDB is not running, or `OPENLOOPS_DB_URI` is wrong. |

## Limits

- Only the first page of files (up to 100) and comments (up to 50 per kind) is read.
- GitHub computes mergeability lazily, so `mergeable` can be `null` right after a PR is created.
- Review state stays empty unless someone other than the author has reviewed.
- No merge, close or create-PR tools in this version.
- The package is built as CommonJS, like openloops. It works from ESM code too.

## Develop

```bash
npm ci
npm run typecheck
npm test       # mocked fetch, no network, model or database
npm run build
```

## License

Apache-2.0