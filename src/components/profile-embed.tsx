'use client'

import { Suspense, useState } from 'react'
import {
    lastFmEmbedKey,
    type LastFmSnapshots,
    type ProfileEmbed as Embed,
    type resolveProfileEmbed,
} from '@/domain/profile-embeds'
import { LastFmActivity } from './lastfm-activity'
import { useHydrated } from './use-hydrated'
import styles from './profile-view.module.css'

export function ProfileEmbed({
    embed,
    source,
    lastFmSnapshots,
}: {
    embed: Embed
    source: NonNullable<ReturnType<typeof resolveProfileEmbed>>
    lastFmSnapshots?: Promise<LastFmSnapshots> | LastFmSnapshots
}) {
    const { id, title, lastFm } = embed
    const [loaded, setLoaded] = useState(false)
    const hydrated = useHydrated()
    const action = loaded ? 'Hide embed' : 'Load Spotify embed'

    if (source.provider === 'Last.fm') {
        return (
            <li className={styles.embed} style={{ color: source.textColor }}>
                <h2 className={styles.lastFmTitle}>
                    <a
                        href={source.href}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        last.fm
                    </a>
                </h2>
                <Suspense fallback={<div className={styles.lastFmActivity} />}>
                    <LastFmActivity
                        embedKey={lastFmEmbedKey(id, source.username)}
                        snapshots={lastFmSnapshots}
                        artwork={lastFm?.artwork ?? true}
                        showRecent={(lastFm?.historyCount ?? 0) > 0}
                    />
                </Suspense>
            </li>
        )
    }

    return (
        <li className={styles.embed}>
            <h2>{title}</h2>
            <div className={styles.embedActions}>
                {hydrated && (
                    <button
                        type="button"
                        aria-expanded={loaded}
                        aria-label={`${action}: ${title}`}
                        onClick={() => setLoaded(!loaded)}
                    >
                        {action}
                    </button>
                )}
                <a href={source.href} target="_blank" rel="noopener noreferrer">
                    Open on {source.provider}
                </a>
            </div>
            {loaded && (
                <iframe
                    className={styles.embedFrame}
                    src={source.src}
                    title={`${title} (${source.provider})`}
                    height={source.height}
                    sandbox="allow-scripts allow-same-origin"
                    referrerPolicy="no-referrer"
                />
            )}
        </li>
    )
}
