'use client'

import { useEffect, useState } from 'react'
import type { ProfileDocument } from '@/domain/profile'
import type { PublicMediaMap } from '@/domain/media'
import type { LastFmSnapshots } from '@/domain/profile-embeds'
import { ProfileView } from '@/components/profile-view'
import { requestJson } from '@/components/editor/api'

export function SavedPreview({
    accountId,
    profileId,
    document: profile,
    username,
    siteDomain,
    media,
    initialSnapshots,
}: {
    accountId: string
    profileId: string
    document: ProfileDocument
    username: string
    siteDomain: string
    media: PublicMediaMap
    initialSnapshots?: Promise<LastFmSnapshots>
}) {
    const [snapshots, setSnapshots] = useState<LastFmSnapshots>()
    const hasLastFm = Boolean(initialSnapshots)

    useEffect(() => {
        if (!hasLastFm) return
        let pending: AbortController | undefined
        let timer: ReturnType<typeof setInterval> | undefined
        let stopped = false

        function stop() {
            clearInterval(timer)
            timer = undefined
        }

        function refresh() {
            if (stopped || document.hidden || pending) return
            const controller = new AbortController()
            pending = controller
            void requestJson('/api/profile?view=listening', {
                headers: {
                    'x-account-id': accountId,
                    'x-editor-profile': profileId,
                },
                signal: controller.signal,
            })
                .then(
                    (value) => {
                        if (!controller.signal.aborted)
                            setSnapshots(value as LastFmSnapshots)
                    },
                    (error) => {
                        if (controller.signal.aborted) return
                        const status =
                            typeof error === 'object' &&
                            error &&
                            'status' in error
                                ? error.status
                                : undefined
                        if (
                            status === 401 ||
                            status === 403 ||
                            status === 404 ||
                            status === 409
                        ) {
                            stopped = true
                            stop()
                        }
                    }
                )
                .finally(() => {
                    pending = undefined
                })
        }

        function start() {
            stop()
            if (!stopped && !document.hidden)
                timer = setInterval(refresh, 45_000)
        }

        function onVisibilityChange() {
            stop()
            if (!stopped && !document.hidden) {
                refresh()
                start()
            }
        }

        start()
        document.addEventListener('visibilitychange', onVisibilityChange)
        return () => {
            pending?.abort()
            stop()
            document.removeEventListener('visibilitychange', onVisibilityChange)
        }
    }, [accountId, hasLastFm, profileId])

    return (
        <ProfileView
            document={profile}
            username={username}
            siteDomain={siteDomain}
            media={media}
            lastFmSnapshots={snapshots ?? initialSnapshots}
        />
    )
}
