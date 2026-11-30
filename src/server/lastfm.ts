import 'server-only'
import type { NowPlaying } from '../../services/lastfm/server.mts'
import {
    lastFmEmbeds,
    type LastFmSnapshots,
    type LastFmTrack,
    type ProfileEmbed,
} from '@/domain/profile-embeds'

async function readListeningActivity(
    username: string
): Promise<NowPlaying | null> {
    const origin = process.env.LASTFM_SERVICE_URL
    if (!origin) return null
    try {
        const url = new URL('/api/now-playing', origin)
        url.search = new URLSearchParams({
            user: username,
            limit: '3',
            fresh: '1',
        }).toString()
        const response = await fetch(url, {
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(6_000),
        })
        if (!response.ok) return null
        const snapshot: NowPlaying = await response.json()
        return Array.isArray(snapshot?.recentTracks) &&
            typeof snapshot.stale === 'boolean'
            ? snapshot
            : null
    } catch {
        return null
    }
}

export function readLastFmSnapshots(
    embeds: ProfileEmbed[] | undefined
): Promise<LastFmSnapshots> | undefined {
    const sources = lastFmEmbeds(embeds)
    if (!sources.length) return undefined
    const requests = new Map<string, Promise<NowPlaying | null>>()
    return Promise.all(
        sources.map(async ({ key, username, artwork, showRecent }) => {
            const request =
                requests.get(username) ?? readListeningActivity(username)
            requests.set(username, request)
            const snapshot = await request
            if (!snapshot) return [key, null] as const
            const project = ({
                title,
                artist,
                album,
                url,
                artworkUrl,
            }: LastFmTrack): LastFmTrack => ({
                title,
                artist,
                album,
                url,
                artworkUrl: artwork ? artworkUrl : null,
            })
            return [
                key,
                {
                    stale: snapshot.stale,
                    nowPlaying:
                        snapshot.nowPlaying && project(snapshot.nowPlaying),
                    recentTracks: showRecent
                        ? snapshot.recentTracks.slice(0, 3).map(project)
                        : [],
                },
            ] as const
        })
    ).then(Object.fromEntries)
}
