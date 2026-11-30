import { requireUser } from '@/server/auth/session'
import { apiError, apiJson, readJson } from '@/server/http'
import {
    getProfileEditor,
    requireEditorIdentity,
    saveProfile,
    saveProfileSchema,
} from '@/server/profile-editor'
import { readLastFmSnapshots } from '@/server/lastfm'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
    try {
        const principal = await requireUser(request)
        if (new URL(request.url).searchParams.get('view') === 'listening') {
            const state = await getProfileEditor(
                principal,
                requireEditorIdentity(request)
            )
            return apiJson(
                (await readLastFmSnapshots(state.document.embeds)) ?? {}
            )
        }
        if (request.headers.has('x-editor-profile')) {
            return apiJson(
                await getProfileEditor(
                    principal,
                    requireEditorIdentity(request)
                )
            )
        }
        return apiJson(await getProfileEditor(principal))
    } catch (error) {
        return apiError(error)
    }
}

export async function PUT(request: Request) {
    try {
        const principal = await requireUser(request)
        const profileId = requireEditorIdentity(request)
        return apiJson(
            await saveProfile(
                principal,
                await readJson(request, saveProfileSchema, 128 * 1024),
                profileId,
                { validated: true }
            )
        )
    } catch (error) {
        return apiError(error)
    }
}
