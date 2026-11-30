import { createServer } from 'node:http'

const endpoint = 'https://ws.audioscrobbler.com/2.0/'
const artworkOrigins = new Set([
    'https://lastfm-img.freetls.fastly.net',
    'https://lastfm.freetls.fastly.net',
])
const usernamePattern = /^[a-z][a-z0-9_-]{1,14}$/i
const maxTracks = 10
const freshFor = 20_000
const revalidateFor = 120_000
const keepFor = 24 * 60 * 60_000
const retryAfter = 20_000
const noStore = 'no-store'

type Track = {
    title: string
    artist: string
    album: string
    url: string
    artworkUrl: string | null
}

export type NowPlaying = {
    user: string
    updatedAt: string
    stale: boolean
    isPlaying: boolean
    nowPlaying: (Track & { loved: boolean }) | null
    recentTracks: (Track & { playedAt: string })[]
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {}
}

function text(value: unknown) {
    return typeof value === 'string' ? value.trim() : ''
}

function artwork(value: unknown) {
    const images = Array.isArray(value) ? value.map(record) : []
    for (const size of ['extralarge', 'large', 'medium', 'small']) {
        const url = URL.parse(
            text(images.find((image) => image.size === size)?.['#text'])
        )
        if (
            url &&
            artworkOrigins.has(url.origin) &&
            !url.username &&
            !url.password &&
            /^\/i\/u\/[a-z0-9]+\/[a-f0-9]+\.(?:png|jpe?g|webp)$/i.test(
                url.pathname
            ) &&
            !url.pathname.includes('2a96cbd8b46e442fc41c2b86b821562f')
        ) {
            return `${url.origin}${url.pathname}`
        }
    }
    return null
}

export function normalizeRecentTracks(
    raw: unknown,
    user: string,
    timestamp: number
): NowPlaying {
    const body = record(raw)
    const tracks = record(body.recenttracks).track
    if ('error' in body || !tracks || typeof tracks !== 'object')
        throw new Error('Invalid Last.fm response')

    let nowPlaying: NowPlaying['nowPlaying'] = null
    const recentTracks: NowPlaying['recentTracks'] = []
    for (const item of (Array.isArray(tracks) ? tracks : [tracks]).slice(
        0,
        maxTracks + 1
    )) {
        const track = record(item)
        const title = text(track.name)
        const artistData = record(track.artist)
        const artist = text(artistData.name) || text(artistData['#text'])
        if (!title || !artist) throw new Error('Invalid Last.fm track')
        const url = URL.parse(text(track.url))
        const normalized = {
            title,
            artist,
            album: text(record(track.album)['#text']),
            url:
                url?.origin === 'https://www.last.fm' &&
                !url.username &&
                !url.password &&
                url.pathname.startsWith('/music/')
                    ? `${url.origin}${url.pathname}`
                    : `https://www.last.fm/music/${encodeURIComponent(artist)}/_/${encodeURIComponent(title)}`,
            artworkUrl: artwork(track.image),
        }
        if (record(track['@attr']).nowplaying === 'true') {
            nowPlaying ??= { ...normalized, loved: track.loved === '1' }
            continue
        }
        const seconds = text(record(track.date).uts)
        const playedAt = new Date(Number(seconds) * 1000)
        if (!/^\d+$/.test(seconds) || !Number.isFinite(playedAt.getTime()))
            throw new Error('Invalid scrobble date')
        recentTracks.push({ ...normalized, playedAt: playedAt.toISOString() })
    }
    return {
        user,
        updatedAt: new Date(timestamp).toISOString(),
        stale: false,
        isPlaying: nowPlaying !== null,
        nowPlaying,
        recentTracks,
    }
}

type Entry = {
    snapshot?: NowPlaying
    savedAt: number
    retryAt: number
    pending?: Promise<void>
}

export function createNowPlayingHandler({
    apiKey,
    defaultUser,
    request = fetch,
    clock = Date.now,
}: {
    apiKey?: string
    defaultUser?: string
    request?: typeof fetch
    clock?: () => number
}) {
    const cache = new Map<string, Entry>()
    let starts: number[] = []
    let inFlight = 0
    let rateLimitedUntil = 0

    async function reserveStart(deadline: number): Promise<boolean> {
        for (;;) {
            const now = clock()
            if (now < rateLimitedUntil || now > deadline) return false
            starts = starts.filter((start) => now - start < 1000)
            if (starts.length < 4) {
                starts.push(now)
                return true
            }
            const availableAt = starts[0] + 1000
            if (availableAt > deadline) return false
            await new Promise((resolve) =>
                setTimeout(resolve, availableAt - now)
            )
        }
    }

    function refresh(user: string, entry: Entry, now: number) {
        if (
            entry.pending ||
            now < entry.retryAt ||
            now < rateLimitedUntil ||
            inFlight >= 8
        )
            return
        inFlight++
        entry.pending = Promise.resolve()
            .then(async () => {
                if (!(await reserveStart(now + 1_250))) return
                const params = new URLSearchParams({
                    method: 'user.getRecentTracks',
                    user,
                    api_key: apiKey!,
                    format: 'json',
                    limit: String(maxTracks),
                    extended: '1',
                })
                const response = await request(`${endpoint}?${params}`, {
                    headers: { 'User-Agent': 'may-be.gay-embed/1.0' },
                    signal: AbortSignal.timeout(4000),
                    redirect: 'error',
                })
                if (!response.ok) {
                    if (response.status === 429)
                        rateLimitedUntil = clock() + retryAfter
                    await response.body?.cancel()
                    throw new Error('Last.fm request failed')
                }
                const raw: unknown = await response.json()
                if (record(raw).error === 29)
                    rateLimitedUntil = clock() + retryAfter
                const savedAt = clock()
                entry.snapshot = normalizeRecentTracks(raw, user, savedAt)
                entry.savedAt = savedAt
                entry.retryAt = 0
            })
            .catch(() => {
                entry.retryAt = clock() + retryAfter
            })
            .finally(() => {
                entry.pending = undefined
                inFlight--
            })
    }

    function unavailable() {
        return Response.json(
            { error: 'Listening activity is unavailable.' },
            {
                status: 503,
                headers: { 'Cache-Control': noStore, 'Retry-After': '20' },
            }
        )
    }

    return async (url: URL) => {
        const rawUser = url.searchParams.get('user') ?? defaultUser
        if (!rawUser && !url.searchParams.has('user')) return unavailable()
        if (!rawUser || !usernamePattern.test(rawUser)) {
            return Response.json(
                { error: 'Invalid Last.fm username.' },
                { status: 400, headers: { 'Cache-Control': noStore } }
            )
        }
        if (!apiKey) return unavailable()
        const user = rawUser.toLowerCase()
        const requested = Number(url.searchParams.get('limit') ?? '5')
        const limit = Number.isFinite(requested)
            ? Math.min(maxTracks, Math.max(1, Math.trunc(requested)))
            : 5
        const now = clock()
        const entry = cache.get(user) ?? { savedAt: 0, retryAt: 0 }
        cache.delete(user)
        cache.set(user, entry)
        if (cache.size > 512) {
            for (const [key, candidate] of cache) {
                if (candidate.pending) continue
                cache.delete(key)
                break
            }
        }

        const age = now - entry.savedAt
        if (!entry.snapshot || age >= freshFor) {
            refresh(user, entry, now)
            if (
                url.searchParams.get('fresh') === '1' ||
                !entry.snapshot ||
                age >= freshFor + revalidateFor
            )
                await entry.pending
        }
        const snapshot = entry.snapshot
        const currentAge = clock() - entry.savedAt
        if (!snapshot || currentAge >= keepFor) return unavailable()

        const stale = currentAge >= freshFor
        const cacheControl = stale
            ? noStore
            : `public, max-age=0, s-maxage=${Math.floor((freshFor - currentAge) / 1000)}, stale-while-revalidate=120`
        return Response.json(
            {
                ...snapshot,
                stale,
                recentTracks: snapshot.recentTracks.slice(0, limit),
            },
            {
                headers: { 'Cache-Control': cacheControl },
            }
        )
    }
}

if (import.meta.main) {
    const nowPlaying = createNowPlayingHandler({
        apiKey: process.env.LASTFM_API_KEY,
        defaultUser: process.env.LASTFM_USERNAME,
    })
    createServer(async (req, res) => {
        const url = URL.parse(req.url ?? '', 'http://lastfm')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cache-Control', noStore)
        if (url?.pathname !== '/api/now-playing') {
            res.writeHead(404).end()
            return
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { Allow: 'GET, HEAD' }).end()
            return
        }
        try {
            const response = await nowPlaying(url)
            res.writeHead(response.status, Object.fromEntries(response.headers))
            res.end(req.method === 'HEAD' ? undefined : await response.text())
        } catch {
            res.writeHead(503, { 'Retry-After': '20' }).end()
        }
    }).listen(
        Number(process.env.PORT ?? '8080'),
        process.env.LASTFM_HOST ?? '127.0.0.1'
    )
}
