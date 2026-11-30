'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

export function LastFmRefresh() {
    const router = useRouter()
    useEffect(() => {
        let interval: ReturnType<typeof setInterval> | undefined
        function start() {
            interval = setInterval(() => router.refresh(), 45_000)
        }
        function stop() {
            clearInterval(interval)
        }
        function onVisibilityChange() {
            stop()
            if (!document.hidden) {
                router.refresh()
                start()
            }
        }
        if (!document.hidden) start()
        document.addEventListener('visibilitychange', onVisibilityChange)
        return () => {
            stop()
            document.removeEventListener('visibilitychange', onVisibilityChange)
        }
    }, [router])
    return null
}
