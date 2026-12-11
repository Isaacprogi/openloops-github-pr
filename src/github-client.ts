import type { ActorLike } from 'nanosaas/common'

/** Returns the GitHub token for the user who is running the agent. */
export type TokenProvider = (actor: ActorLike) => string | undefined | Promise<string | undefined>

export interface GitHubClientOptions {
    /** Per-user token. Falls back to the GITHUB_TOKEN environment variable. */
    getToken?: TokenProvider
    /** Defaults to https://api.github.com (set it for GitHub Enterprise). */
    baseUrl?: string
    /** Custom fetch, mostly for tests. */
    fetch?: typeof fetch
}

export class GitHubApiError extends Error {
    constructor(message: string, readonly status: number) {
        super(message)
        this.name = 'GitHubApiError'
    }
}

export class GitHubClient {
    private readonly baseUrl: string
    private readonly fetchFn: typeof fetch

    constructor(private readonly options: GitHubClientOptions = {}) {
        this.baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/+$/, '')
        this.fetchFn = options.fetch ?? fetch
    }

    private async token(actor: ActorLike): Promise<string> {
        const token = (await this.options.getToken?.(actor)) ?? process.env.GITHUB_TOKEN
        if (!token) {
            throw new Error('No GitHub token available. Pass getToken(actor) or set GITHUB_TOKEN.')
        }
        return token
    }

    async request<T>(actor: ActorLike, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
        const token = await this.token(actor)
        const response = await this.fetchFn(`${this.baseUrl}${path}`, {
            method,
            headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${token}`,
                'X-GitHub-Api-Version': '2022-11-28',
                'User-Agent': 'openloops-github-pr',
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        })

        if (!response.ok) throw await this.toError(response)
        return (await response.json()) as T
    }

    private async toError(response: Response): Promise<GitHubApiError> {
        let detail = ''
        try {
            detail = ((await response.json()) as { message?: string }).message ?? ''
        } catch {
            // body is not JSON, the status is enough
        }

        const rateLimited = response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0'
        let message: string
        if (response.status === 401) message = 'GitHub rejected the token (401). It may be expired or invalid.'
        else if (rateLimited) message = 'GitHub rate limit reached. Try again later.'
        else if (response.status === 403) message = `GitHub denied access (403). The token lacks permission. ${detail}`.trim()
        else if (response.status === 404) message = 'Not found (404). The repo or pull request does not exist, or the token cannot see it.'
        else if (response.status === 422) message = `GitHub rejected the request (422). ${detail}`.trim()
        else message = `GitHub request failed (${response.status}). ${detail}`.trim()

        return new GitHubApiError(message, response.status)
    }
}
