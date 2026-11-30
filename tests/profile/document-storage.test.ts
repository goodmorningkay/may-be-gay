import { expect, it } from 'vitest'
import { defaultProfileDocument } from '@/domain/profile'
import { z } from '@/domain/zod'
import {
    readStoredProfileDocument,
    splitProfileDocument,
} from '@/server/profile-documents'

it('keeps the stored document readable on rollback and restores options only for the original embed', () => {
    const id = '9bcefb7c-f0df-4ed5-a8f6-d93f77cb6d61'
    const url = 'https://www.last.fm/user/example'
    const lastFm = { artwork: false, historyCount: 3 }
    const { document, lastFmSettings } = splitProfileDocument({
        ...defaultProfileDocument,
        embeds: [{ id, title: '', url, lastFm }],
    })

    const legacyEmbed = z
        .object({
            id: z.string().uuid(),
            title: z.string().refine((title) => !!title.trim()),
            url: z.string(),
        })
        .strict()
    expect(legacyEmbed.array().parse(document.embeds)).toEqual([
        { id, title: 'last.fm', url },
    ])
    expect(
        readStoredProfileDocument(document, lastFmSettings).embeds?.[0].lastFm
    ).toEqual(lastFm)
    const editedByOldRelease = {
        ...document,
        embeds: [
            { id, title: 'last.fm', url: 'https://www.last.fm/user/different' },
        ],
    }
    expect(
        readStoredProfileDocument(editedByOldRelease, lastFmSettings)
            .embeds?.[0].lastFm
    ).toBeUndefined()
})
