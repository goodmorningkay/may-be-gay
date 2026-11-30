import { createServer } from 'node:http'

const nowPlaying = {
    title: 'Last.fm fixture',
    artist: 'Example artist',
    album: '',
    url: 'https://www.last.fm/music/Artist/_/Track',
    artworkUrl: 'https://lastfm.freetls.fastly.net/i/u/300x300/abcd.png',
    loved: false,
}
const recentTracks = [1, 2, 3, 4].map((index) => ({
    ...nowPlaying,
    title: `Previous track ${index}`,
    artworkUrl: null,
    playedAt: '2026-11-29T12:00:00.000Z',
}))

createServer((request, response) => {
    const url = new URL(request.url, 'http://lastfm')
    if (
        url.pathname !== '/api/now-playing' ||
        url.searchParams.get('user') !== 'petra1999'
    ) {
        response.writeHead(404).end()
        return
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
            user: 'petra1999',
            updatedAt: new Date().toISOString(),
            stale: false,
            isPlaying: true,
            nowPlaying,
            recentTracks,
        })
    )
}).listen(8080, '0.0.0.0')
