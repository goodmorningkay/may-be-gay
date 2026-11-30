import { z } from './zod'
import { contrastRatio } from './profile-colors'

export const maxProfileEmbeds = 6
export const maxEmbedUrlLength = 2048

const spotifyPlayer = 'https://open.spotify.com/embed/'
const minimumTextContrast = 4.5

export const profileEmbedFrameSources = [spotifyPlayer]

type EmbedColors = { surface: string; ink: string }

export function resolveProfileEmbed(url: string, colors?: EmbedColors) {
    const lastFm =
        /^https:\/\/(?:www\.)?last\.fm\/(?:[a-z]{2}\/)?user\/([a-z][a-z0-9_-]{1,14})\/?$/i.exec(
            url
        )
    if (lastFm) {
        const username = lastFm[1]
        let textColor: string | undefined
        if (colors) {
            const { surface, ink } = colors
            textColor = ink
            if (contrastRatio(ink, surface) < minimumTextContrast) {
                textColor =
                    contrastRatio('#000000', surface) >
                    contrastRatio('#ffffff', surface)
                        ? '#000000'
                        : '#ffffff'
            }
        }
        return {
            provider: 'Last.fm' as const,
            username: username.toLowerCase(),
            href: `https://www.last.fm/user/${username}`,
            textColor,
        }
    }

    const spotify =
        /^https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?(?:embed\/)?(track|album|playlist)\/([a-zA-Z0-9]{22})\/?(?:\?[a-zA-Z0-9_=&%:-]*)?$/.exec(
            url
        )
    if (spotify) {
        const [, kind, id] = spotify
        return {
            provider: 'Spotify' as const,
            src: `${spotifyPlayer}${kind}/${id}`,
            href: `https://open.spotify.com/${kind}/${id}`,
            height: kind === 'track' ? 152 : 352,
        }
    }
}

export const lastFmOptionsSchema = z
    .object({
        artwork: z.boolean().optional(),
        historyCount: z.number().int().min(0).max(5).optional(),
    })
    .strict()

export const profileEmbedSchema = z
    .object({
        id: z.string().uuid(),
        title: z.string().max(100),
        url: z
            .string()
            .max(maxEmbedUrlLength)
            .refine(
                (value) => Boolean(resolveProfileEmbed(value)),
                'Enter a Last.fm profile URL or a Spotify track, album, or playlist URL.'
            ),
        lastFm: lastFmOptionsSchema.optional(),
    })
    .strict()
    .refine(
        ({ url, title }) =>
            resolveProfileEmbed(url)?.provider !== 'Spotify' ||
            title.trim().length > 0,
        { path: ['title'], message: 'Enter an embed title.' }
    )

export type ProfileEmbed = z.infer<typeof profileEmbedSchema>

export type LastFmTrack = {
    title: string
    artist: string
    album: string
    url: string
    artworkUrl: string | null
}

export type LastFmSnapshots = Record<
    string,
    {
        stale: boolean
        nowPlaying: LastFmTrack | null
        recentTracks: LastFmTrack[]
    } | null
>

export function lastFmEmbedKey(id: string, username: string) {
    return `${id}:${username}`
}

export function lastFmEmbeds(embeds: ProfileEmbed[] = []) {
    return embeds.flatMap((embed) => {
        const source = resolveProfileEmbed(embed.url)
        return source?.provider === 'Last.fm'
            ? [
                  {
                      key: lastFmEmbedKey(embed.id, source.username),
                      username: source.username,
                      artwork: embed.lastFm?.artwork ?? true,
                      showRecent: (embed.lastFm?.historyCount ?? 0) > 0,
                  },
              ]
            : []
    })
}
