import { afterEach, expect, it, vi } from 'vitest'
import { readLastFmSnapshots } from '@/server/lastfm'

afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
})

it('uses only saved embeds, shares account lookups, and excludes activity settings the profile hides', async () => {
    vi.stubEnv('LASTFM_SERVICE_URL', 'http://lastfm:8080')
    const track = {
        title: 'Current track',
        artist: 'Artist',
        album: 'Album',
        url: 'https://www.last.fm/music/Artist/_/Track',
        artworkUrl:
            'https://lastfm-img.freetls.fastly.net/i/u/300x300/abcd.png',
    }
    const request = vi.fn().mockResolvedValue(
        Response.json({
            user: 'example',
            updatedAt: '2026-11-29T12:00:00Z',
            stale: false,
            isPlaying: true,
            nowPlaying: { ...track, loved: true },
            recentTracks: [1, 2, 3, 4].map((index) => ({
                ...track,
                title: `History ${index}`,
                playedAt: '2026-11-29T12:00:00Z',
            })),
        })
    )
    vi.stubGlobal('fetch', request)
    const first = {
        id: 'first',
        url: 'https://www.last.fm/user/Example',
        title: '',
        lastFm: { artwork: false },
    }
    const second = {
        ...first,
        id: 'second',
        lastFm: { artwork: true, historyCount: 3 },
    }
    expect(readLastFmSnapshots([])).toBeUndefined()
    const result = await readLastFmSnapshots([first, second])

    expect(request).toHaveBeenCalledTimes(1)
    expect(String(request.mock.calls[0][0])).toBe(
        'http://lastfm:8080/api/now-playing?user=example&limit=3&fresh=1'
    )
    expect(result?.['first:example']).toEqual({
        stale: false,
        nowPlaying: { ...track, artworkUrl: null },
        recentTracks: [],
    })
    expect(
        result?.['second:example']?.recentTracks.map(({ title }) => title)
    ).toEqual(['History 1', 'History 2', 'History 3'])
})
