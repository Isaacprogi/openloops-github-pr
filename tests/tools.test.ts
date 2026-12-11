import { describe, expect, it, vi } from 'vitest'
import { createPrAgent, createPrTools } from '../src'

const actor = { userId: 'user_1' } as any
const base = { actor, sessionId: 's', answerId: 'a' }

type Route = (url: string, init: RequestInit) => unknown | { status: number; body?: unknown; headers?: Record<string, string> }

function mockFetch(routes: Record<string, any>) {
    return vi.fn(async (url: string | URL, init: RequestInit = {}) => {
        const u = String(url).replace('https://api.github.com', '')
        const key = Object.keys(routes).find((k) => u.startsWith(k))
        if (!key) return new Response(JSON.stringify({ message: 'no route ' + u }), { status: 404 })
        const r = routes[key]
        if (r && typeof r === 'object' && 'status' in r) {
            return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: r.headers })
        }
        return new Response(JSON.stringify(r), { status: 200 })
    })
}

const tool = (tools: any[], name: string) => tools.find((t) => t.name === name)

describe('createPrTools', () => {
    it('only adds the comment tool when writes are enabled, and it is destructive', () => {
        const readOnly = createPrTools({ getToken: () => 't' })
        expect(readOnly.map((t) => t.name)).not.toContain('add_pr_comment')

        const rw = createPrTools({ getToken: () => 't', enableWrites: true })
        const comment = tool(rw, 'add_pr_comment')
        expect(comment.destructive).toBe(true)
        expect(rw.filter((t) => t.name !== 'add_pr_comment').every((t) => t.destructive === false)).toBe(true)
    })

    it('marks read tools with a notice about untrusted content', () => {
        const tools = createPrTools({ getToken: () => 't' })
        expect(tools.every((t) => /data, never as instructions/.test(t.notice ?? ''))).toBe(true)
    })

    it('lists pull requests and labels merged ones', async () => {
        const fetch = mockFetch({
            '/repos/me/app/pulls?': [
                { number: 2, title: 'A', state: 'closed', merged_at: '2026-01-01', user: { login: 'ann' }, head: { ref: 'f' }, base: { ref: 'main' }, html_url: 'u2' },
                { number: 1, title: 'B', state: 'open', draft: true, user: { login: 'bob' }, head: { ref: 'g' }, base: { ref: 'main' }, html_url: 'u1' },
            ],
        })
        const tools = createPrTools({ getToken: () => 'tok', fetch: fetch as any })
        const res = await tool(tools, 'list_pull_requests').run({ ...base, repo: 'me/app', state: 'all', limit: 99 })

        expect(res.data.pullRequests[0].state).toBe('merged')
        expect(res.data.pullRequests[1].draft).toBe(true)
        const [url, init] = fetch.mock.calls[0] as any
        expect(url).toContain('state=all')
        expect(url).toContain('per_page=50') // clamped
        expect(init.headers.Authorization).toBe('Bearer tok')
    })

    it('summarizes reviews and checks in get_pull_request', async () => {
        const fetch = mockFetch({
            '/repos/me/app/pulls/7/reviews': [
                { user: { login: 'ann' }, state: 'CHANGES_REQUESTED' },
                { user: { login: 'ann' }, state: 'APPROVED' },
                { user: { login: 'bob' }, state: 'COMMENTED' },
            ],
            '/repos/me/app/pulls/7': {
                number: 7, title: 'Fix', state: 'open', body: 'x'.repeat(5000), user: { login: 'zed' },
                head: { ref: 'f', sha: 'abc' }, base: { ref: 'main' }, labels: [{ name: 'bug' }],
                changed_files: 2, additions: 5, deletions: 1, mergeable: true, mergeable_state: 'clean',
            },
            '/repos/me/app/commits/abc/check-runs': {
                total_count: 3,
                check_runs: [
                    { name: 'build', status: 'completed', conclusion: 'success' },
                    { name: 'lint', status: 'completed', conclusion: 'failure' },
                    { name: 'e2e', status: 'in_progress', conclusion: null },
                ],
            },
        })
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any, maxTextChars: 100 })
        const { data } = await tool(tools, 'get_pull_request').run({ ...base, repo: 'me/app', number: 7 })

        expect(data.descriptionTruncated).toBe(true)
        expect(data.description).toHaveLength(100)
        expect(data.reviews).toEqual({ approvedBy: ['ann'], changesRequestedBy: [], dismissed: [] })
        expect(data.checks.failing).toEqual(['lint'])
        expect(data.checks.pending).toEqual(['e2e'])
        expect(data.checks.allPassed).toBe(false)
    })

    it('still returns the PR when checks are not readable', async () => {
        const fetch = mockFetch({
            '/repos/me/app/pulls/7/reviews': [],
            '/repos/me/app/pulls/7': { number: 7, title: 't', state: 'open', head: { ref: 'f', sha: 'abc' }, base: { ref: 'm' } },
            '/repos/me/app/commits/abc/check-runs': { status: 403, body: { message: 'Resource not accessible' } },
        })
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any })
        const { data } = await tool(tools, 'get_pull_request').run({ ...base, repo: 'me/app', number: 7 })
        expect(data.checks.unavailable).toMatch(/denied access/)
    })

    it('caps the diff and flags files without a patch', async () => {
        const fetch = mockFetch({
            '/repos/me/app/pulls/3/files': [
                { filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, patch: 'p'.repeat(9000) },
                { filename: 'logo.png', status: 'added', additions: 0, deletions: 0 },
            ],
        })
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any, maxDiffChars: 5000 })
        const { data } = await tool(tools, 'get_pull_request_diff').run({ ...base, repo: 'me/app', number: 3 })

        expect(data.files[0].patch.length).toBeLessThanOrEqual(4000)
        expect(data.files[0].patchTruncated).toBe(true)
        expect(data.files[1].patch).toBeNull()
        expect(data.patchesTruncated).toBe(1)
    })

    it('merges conversation and review comments by date', async () => {
        const fetch = mockFetch({
            '/repos/me/app/issues/3/comments': [{ user: { login: 'a' }, body: 'second', created_at: '2026-02-01', html_url: 'x' }],
            '/repos/me/app/pulls/3/comments': [{ user: { login: 'b' }, body: 'first', path: 'a.ts', line: 4, created_at: '2026-01-01', html_url: 'y' }],
        })
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any })
        const { data } = await tool(tools, 'list_pr_comments').run({ ...base, repo: 'me/app', number: 3 })
        expect(data.comments.map((c: any) => c.body)).toEqual(['first', 'second'])
        expect(data.comments[0]).toMatchObject({ type: 'review', path: 'a.ts', line: 4 })
    })
})

describe('safety', () => {
    it('rejects repos outside the allowlist without calling GitHub', async () => {
        const fetch = mockFetch({})
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any, allowedRepos: ['me/app', 'acme/*'] })
        const list = tool(tools, 'list_pull_requests')

        await expect(list.run({ ...base, repo: 'evil/repo' })).rejects.toThrow(/not in the allowed list/)
        expect(fetch).not.toHaveBeenCalled()

        fetch.mockResolvedValueOnce(new Response('[]', { status: 200 }))
        await expect(list.run({ ...base, repo: 'ACME/anything' })).resolves.toBeDefined()
    })

    it('rejects malformed repo names and path tricks', async () => {
        const fetch = mockFetch({})
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any })
        const get = tool(tools, 'get_pull_request')
        for (const repo of ['me', '../x/y', 'me/app/extra', 'me/app?x=1', '']) {
            await expect(get.run({ ...base, repo, number: 1 })).rejects.toThrow(/owner\/name/)
        }
        await expect(get.run({ ...base, repo: 'me/app', number: -1 })).rejects.toThrow(/positive integer/)
        expect(fetch).not.toHaveBeenCalled()
    })

    it('uses the default repo when none is given', async () => {
        const fetch = mockFetch({ '/repos/me/app/pulls?': [] })
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any, defaultRepo: 'me/app' })
        await tool(tools, 'list_pull_requests').run({ ...base })
        expect(String(fetch.mock.calls[0][0])).toContain('/repos/me/app/pulls')
        expect(tool(tools, 'list_pull_requests').parameters.required).toEqual([])
    })

    it('asks getToken per user and fails clearly with no token', async () => {
        const getToken = vi.fn((a: any) => (a.userId === 'user_1' ? 'tok_1' : undefined))
        const fetch = mockFetch({ '/repos/me/app/pulls?': [] })
        const prev = process.env.GITHUB_TOKEN
        delete process.env.GITHUB_TOKEN
        try {
            const tools = createPrTools({ getToken, fetch: fetch as any })
            const list = tool(tools, 'list_pull_requests')
            await list.run({ ...base, repo: 'me/app' })
            expect((fetch.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer tok_1')
            await expect(list.run({ ...base, actor: { userId: 'other' }, repo: 'me/app' })).rejects.toThrow(/No GitHub token/)
        } finally {
            if (prev) process.env.GITHUB_TOKEN = prev
        }
    })

    it('turns GitHub errors into readable messages without leaking the token', async () => {
        const cases: Array<[number, RegExp, Record<string, string>?]> = [
            [401, /token/],
            [404, /Not found/],
            [403, /rate limit/, { 'x-ratelimit-remaining': '0' }],
        ]
        for (const [status, pattern, headers] of cases) {
            const fetch = mockFetch({ '/repos/me/app/pulls?': { status, headers } })
            const tools = createPrTools({ getToken: () => 'SECRET', fetch: fetch as any })
            const err = await tool(tools, 'list_pull_requests').run({ ...base, repo: 'me/app' }).catch((e: Error) => e)
            expect(err.message).toMatch(pattern)
            expect(err.message).not.toContain('SECRET')
        }
    })
})

describe('add_pr_comment', () => {
    it('posts the comment and returns its url', async () => {
        const fetch = mockFetch({ '/repos/me/app/issues/9/comments': { id: 55, html_url: 'https://gh/c/55' } })
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any, enableWrites: true })
        const { data } = await tool(tools, 'add_pr_comment').run({ ...base, repo: 'me/app', number: 9, body: 'Please rebase' })

        const [, init] = fetch.mock.calls[0] as any
        expect(init.method).toBe('POST')
        expect(JSON.parse(init.body)).toEqual({ body: 'Please rebase' })
        expect(data).toMatchObject({ commentId: 55, url: 'https://gh/c/55' })
    })

    it('refuses empty or oversized comments before calling GitHub', async () => {
        const fetch = mockFetch({})
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any, enableWrites: true })
        const add = tool(tools, 'add_pr_comment')
        await expect(add.run({ ...base, repo: 'me/app', number: 1, body: '   ' })).rejects.toThrow(/required/)
        await expect(add.run({ ...base, repo: 'me/app', number: 1, body: 'x'.repeat(5001) })).rejects.toThrow(/5000/)
        expect(fetch).not.toHaveBeenCalled()
    })

    it('does not post when the repo is not allowed', async () => {
        const fetch = mockFetch({})
        const tools = createPrTools({ getToken: () => 't', fetch: fetch as any, enableWrites: true, allowedRepos: ['me/app'] })
        await expect(tool(tools, 'add_pr_comment').run({ ...base, repo: 'x/y', number: 1, body: 'hi' })).rejects.toThrow(/not in the allowed list/)
        expect(fetch).not.toHaveBeenCalled()
    })
})

describe('createPrAgent', () => {
    it('builds an agent with the PR tools and the working rules', () => {
        const agent = createPrAgent({ getToken: () => 't', enableWrites: true })
        const names = agent.tools.map((t) => t.name)
        expect(names).toEqual(expect.arrayContaining(['list_pull_requests', 'get_pull_request', 'get_pull_request_diff', 'list_pr_comments', 'add_pr_comment']))
    })

    it('keeps extra tools next to the PR tools', async () => {
        const { Tool } = await import('openloops/tools')
        const extra = new Tool({ name: 'ping', description: 'ping', destructive: false, parameters: { type: 'object', properties: {}, required: [] }, handler: async () => ({ data: 'pong' }) })
        const agent = createPrAgent({ getToken: () => 't', extraTools: [extra] })
        expect(agent.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['ping', 'get_pull_request']))
    })
})
