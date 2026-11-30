import type { NextConfig } from 'next'
import { PHASE_PRODUCTION_BUILD } from 'next/constants'

const nextConfig: NextConfig = {
    output: 'standalone',
    poweredByHeader: false,
    allowedDevOrigins: ['may-be.localhost', '*.may-be.localhost'],
}

export default function config(phase: string) {
    if (
        phase === PHASE_PRODUCTION_BUILD &&
        Object.hasOwn(process.env, 'LASTFM_API_KEY')
    ) {
        throw new Error(
            'Keep LASTFM_API_KEY in the Last.fm service credential file, outside the Next.js project and build environment.'
        )
    }
    return nextConfig
}
