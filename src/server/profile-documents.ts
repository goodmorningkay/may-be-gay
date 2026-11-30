import 'server-only'
import {
    lastFmOptionsSchema,
    resolveProfileEmbed,
    type ProfileEmbed,
} from '@/domain/profile-embeds'
import { profileDocumentSchema, type ProfileDocument } from '@/domain/profile'
import { z } from '@/domain/zod'

const savedOptions = z.object({ url: z.string(), options: lastFmOptionsSchema })

/** Keep version 1 documents readable by releases that predate native Last.fm. */
export function splitProfileDocument(document: ProfileDocument) {
    const lastFmSettings: Record<
        string,
        { url: string; options: NonNullable<ProfileEmbed['lastFm']> }
    > = {}
    if (!document.embeds) return { document, lastFmSettings }
    const embeds = document.embeds.map(({ lastFm, ...embed }) => {
        if (resolveProfileEmbed(embed.url)?.provider !== 'Last.fm') return embed
        if (lastFm)
            lastFmSettings[embed.id.toLowerCase()] = {
                url: embed.url,
                options: lastFm,
            }
        return { ...embed, title: embed.title.trim() ? embed.title : 'last.fm' }
    })
    return { document: { ...document, embeds }, lastFmSettings }
}

export function mergeProfileDocument(
    document: ProfileDocument,
    settings: unknown
): ProfileDocument {
    if (!document.embeds || !settings || typeof settings !== 'object')
        return document
    const entries = settings as Record<string, unknown>
    return {
        ...document,
        embeds: document.embeds.map((embed) => {
            if (resolveProfileEmbed(embed.url)?.provider !== 'Last.fm')
                return embed
            const saved = savedOptions.safeParse(
                entries[embed.id.toLowerCase()]
            )
            // Older releases may edit the embed without knowing about the sidecar.
            return saved.success && saved.data.url === embed.url
                ? { ...embed, lastFm: saved.data.options }
                : embed
        }),
    }
}

export function readStoredProfileDocument(value: unknown, settings: unknown) {
    return mergeProfileDocument(profileDocumentSchema.parse(value), settings)
}
