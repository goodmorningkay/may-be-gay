import { describe, expect, it, vi } from 'vitest'
import {
    createNowPlayingHandler,
    normalizeRecentTracks,
} from '../../services/lastfm/server.mjs'

const epoch = Date.parse('2026-11-29T20:58:00.000Z')
const scrobble = {
    name: 'Previous track',
    artist: { '#text': 'Previous artist' },
    album: { '#text': 'Previous album' },
    date: { uts: '1795985652' },
}
const current = {
    name: 'Live track',
    artist: { name: 'Example artist' },
    '@attr': { nowplaying: 'true' },
    loved: '1',
    url: 'https://www.last.fm/music/Example+artist/_/Live+track',
    image: [
        { size: 'extralarge', '#text': '' },
        {
            size: 'large',
            '#text': 'https://lastfm-img.freetls.fastly.net/i/u/174s/abcd.png',
        },
    ],
}

describe('Last.fm service', () => {
    it('splits the active track from history and handles single scrobbles and empty accounts', () => {
        const normalize = (track: unknown) =>
            normalizeRecentTracks(
                { recenttracks: { track } },
                'petra1999',
                epoch
            )
        expect(normalize([current, scrobble])).toEqual({
            user: 'petra1999',
            updatedAt: '2026-11-29T20:58:00.000Z',
            stale: false,
            isPlaying: true,
            nowPlaying: {
                title: 'Live track',
                artist: 'Example artist',
                album: '',
                loved: true,
                url: current.url,
                artworkUrl: current.image[1]['#text'],
            },
            recentTracks: [
                {
                    title: 'Previous track',
                    artist: 'Previous artist',
                    album: 'Previous album',
                    artworkUrl: null,
                    url: 'https://www.last.fm/music/Previous%20artist/_/Previous%20track',
                    playedAt: new Date(
                        Number(scrobble.date.uts) * 1000
                    ).toISOString(),
                },
            ],
        })
        expect(normalize(scrobble)).toMatchObject({
            isPlaying: false,
            nowPlaying: null,
            recentTracks: [{ title: scrobble.name }],
        })
        expect(normalize([])).toMatchObject({
            isPlaying: false,
            nowPlaying: null,
            recentTracks: [],
        })
        expect(() =>
            normalizeRecentTracks({ error: 6 }, 'petra1999', epoch)
        ).toThrow()
    })

    it('coalesces case and limit variants, revalidates stale results, and expires failed snapshots', async () => {
        let now = epoch
        const tracks = {
            recenttracks: {
                track: [current, ...Array.from({ length: 10 }, () => scrobble)],
            },
        }
        const request = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json(tracks))
        const handler = createNowPlayingHandler({
            apiKey: 'fixture',
            defaultUser: 'Petra1999',
            request,
            clock: () => now,
        })
        const get = (query = '') =>
            handler(new URL(`http://service/api/now-playing${query}`))

        const [first, second] = await Promise.all([
            get(),
            get('?user=petra1999&limit=99'),
        ])
        expect(request).toHaveBeenCalledTimes(1)
        expect(
            new URL(String(request.mock.calls[0][0])).searchParams.get('limit')
        ).toBe('10')
        expect(first.headers.get('cache-control')).toBe(
            'public, max-age=0, s-maxage=20, stale-while-revalidate=120'
        )
        expect((await first.json()).recentTracks).toHaveLength(5)
        expect((await second.json()).recentTracks).toHaveLength(10)

        let finishRefresh!: (response: Response) => void
        request.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishRefresh = resolve
                })
        )
        now += 21_000
        const stale = await get('?limit=1.9')
        expect(stale.headers.get('cache-control')).toBe('no-store')
        expect(await stale.json()).toMatchObject({
            stale: true,
            recentTracks: [{ title: scrobble.name }],
        })
        expect(request).toHaveBeenCalledTimes(2)

        now += 120_000
        const waiting = get()
        finishRefresh(new Response(null, { status: 429 }))
        expect(await (await waiting).json()).toMatchObject({
            stale: true,
            updatedAt: new Date(epoch).toISOString(),
        })
        expect((await get()).status).toBe(200)
        expect(request).toHaveBeenCalledTimes(2)

        request.mockRejectedValue(new Error('unavailable'))
        now += 24 * 60 * 60_000
        expect((await get()).status).toBe(503)
        expect((await get('?user=bad%2Fuser')).status).toBe(400)
    })

    it('queues all six cold accounts without starting more than four requests per second', async () => {
        vi.useFakeTimers()
        try {
            vi.setSystemTime(epoch)
            const request = vi.fn<typeof fetch>(async () =>
                Response.json({ recenttracks: { track: [] } })
            )
            const handler = createNowPlayingHandler({
                apiKey: 'fixture',
                request,
            })
            const responses = Promise.all(
                Array.from({ length: 6 }, (_, index) =>
                    handler(
                        new URL(
                            `http://service/api/now-playing?user=listener${index}&fresh=1`
                        )
                    )
                )
            )
            await vi.advanceTimersByTimeAsync(999)
            expect(request).toHaveBeenCalledTimes(4)
            await vi.advanceTimersByTimeAsync(1)
            expect(request).toHaveBeenCalledTimes(6)
            expect(
                (await responses).map((response) => response.status)
            ).toEqual([200, 200, 200, 200, 200, 200])
        } finally {
            vi.useRealTimers()
        }
    })

    it('waits for fresh playback independently of another account serving a stale fallback', async () => {
        let now = epoch
        const request = vi.fn<typeof fetch>(async (input) => {
            const user = new URL(String(input)).searchParams.get('user')
            if (user === 'unavailable' && now > epoch)
                return new Response(null, { status: 500 })
            const track = {
                ...current,
                name: now > epoch ? 'New track' : 'Old track',
            }
            return Response.json({ recenttracks: { track: [track] } })
        })
        const handler = createNowPlayingHandler({
            apiKey: 'fixture',
            request,
            clock: () => now,
        })
        const get = (user: string) =>
            handler(
                new URL(`http://service/api/now-playing?user=${user}&fresh=1`)
            )
        await Promise.all([get('unavailable'), get('healthy')])
        now += 45_000
        const [fallback, healthy] = await Promise.all([
            get('unavailable'),
            get('healthy'),
        ])
        expect(await fallback.json()).toMatchObject({
            stale: true,
            nowPlaying: { title: 'Old track' },
        })
        expect(await healthy.json()).toMatchObject({
            stale: false,
            nowPlaying: { title: 'New track' },
        })
    })
})
