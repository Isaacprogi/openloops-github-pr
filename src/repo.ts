const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export interface Repo {
    owner: string
    name: string
    full: string
}

/** Parses "owner/name" and rejects anything else, so it is safe to put in a URL path. */
export function parseRepo(input: unknown): Repo {
    if (typeof input !== 'string' || !REPO_PATTERN.test(input.trim())) {
        throw new Error('repo must look like "owner/name"')
    }
    const [owner, name] = input.trim().split('/')
    return { owner, name, full: `${owner}/${name}` }
}

/** allowedRepos entries are "owner/name" or "owner/*". Case-insensitive. */
export function assertRepoAllowed(repo: Repo, allowedRepos?: string[]): void {
    if (!allowedRepos) return
    const full = repo.full.toLowerCase()
    const owner = repo.owner.toLowerCase()
    const allowed = allowedRepos.some((entry) => {
        const e = entry.toLowerCase()
        return e === full || e === `${owner}/*`
    })
    if (!allowed) throw new Error(`Repo ${repo.full} is not in the allowed list`)
}

export function parsePullNumber(input: unknown): number {
    const n = Number(input)
    if (!Number.isInteger(n) || n < 1) throw new Error('number must be a positive integer')
    return n
}

export function clampLimit(input: unknown, fallback: number, max: number): number {
    const n = Number(input)
    if (!Number.isFinite(n) || n < 1) return fallback
    return Math.min(Math.floor(n), max)
}

export function truncate(text: string | null | undefined, max: number): { text: string; truncated: boolean } {
    const value = text ?? ''
    return value.length > max ? { text: value.slice(0, max), truncated: true } : { text: value, truncated: false }
}
