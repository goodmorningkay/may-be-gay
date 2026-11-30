'use client'

import { use } from 'react'
import type { LastFmSnapshots, LastFmTrack } from '@/domain/profile-embeds'
import styles from './profile-view.module.css'

const waveformHeights = [12, 9, 14, 11, 6, 9, 13, 8]

function Track({
    track,
    artwork,
    playback,
}: {
    track: LastFmTrack
    artwork: boolean
    playback?: 'live' | 'stale'
}) {
    return (
        <div className={styles.lastFmTrack}>
            {artwork && track.artworkUrl && (
                // eslint-disable-next-line @next/next/no-img-element -- The service validates artwork URLs; load directly without an image proxy.
                <img
                    src={track.artworkUrl}
                    width={44}
                    height={44}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                />
            )}
            <div>
                <a href={track.url} target="_blank" rel="noopener noreferrer">
                    {track.title}
                </a>
                <div>
                    {playback && (
                        <svg
                            className={styles.lastFmWaveform}
                            data-playing={playback === 'live' || undefined}
                            aria-hidden="true"
                            width="23"
                            height="15"
                            viewBox="0 0 24 16"
                            stroke="currentColor"
                            strokeWidth="1.75"
                            strokeLinecap="round"
                        >
                            {waveformHeights.map((height, index) => {
                                const x = index * 3 + 1.5
                                return (
                                    <line
                                        key={x}
                                        x1={x}
                                        x2={x}
                                        y1={8 - height / 2}
                                        y2={8 + height / 2}
                                    />
                                )
                            })}
                        </svg>
                    )}
                    {track.artist}
                    {track.album && ` · ${track.album}`}
                </div>
            </div>
        </div>
    )
}

export function LastFmActivity({
    embedKey,
    snapshots,
    artwork,
    showRecent,
}: {
    embedKey: string
    snapshots: Promise<LastFmSnapshots> | LastFmSnapshots | undefined
    artwork: boolean
    showRecent: boolean
}) {
    const snapshot = (
        snapshots instanceof Promise || (snapshots && 'then' in snapshots)
            ? use(snapshots as Promise<LastFmSnapshots>)
            : snapshots
    )?.[embedKey]
    const current = snapshot?.nowPlaying
    const recent = showRecent ? (snapshot?.recentTracks ?? []) : []
    const stale = snapshot?.stale
    return (
        <div className={styles.lastFmActivity}>
            {current && (
                <>
                    {!stale && <p>Now playing</p>}
                    <Track
                        track={current}
                        artwork={artwork}
                        playback={stale ? 'stale' : 'live'}
                    />
                </>
            )}
            {recent.length > 0 && (
                <>
                    <p>
                        {stale && !current
                            ? 'Last known scrobbles'
                            : 'Recently played'}
                    </p>
                    <ol>
                        {recent.map((track, index) => (
                            <li key={`${track.url}:${index}`}>
                                <Track track={track} artwork={artwork} />
                            </li>
                        ))}
                    </ol>
                </>
            )}
            {!current &&
                !recent.length &&
                (snapshot === null || stale ? (
                    <p>Listening activity is unavailable.</p>
                ) : (
                    snapshot && <p>Nothing playing right now.</p>
                ))}
        </div>
    )
}
