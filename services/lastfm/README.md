# Last.fm listening activity

This dependency-free Node 22 service wraps Last.fm's `user.getRecentTracks`. The local and production Compose stacks run it as `lastfm` on a network shared with the Next app. No service port is published, and the site has no public listening-activity JSON route. The Next server fetches activity only for accounts in the published profile or authenticated saved draft it is rendering.

Put `LASTFM_API_KEY` in a service-only dotenv file, outside the Next.js project. Local Compose defaults to `~/.config/may-be-gay/lastfm.env`; production defaults to the deploy root’s `secrets/lastfm.env`. Set `LASTFM_ENV_FILE` to an absolute path to override either location. If you previously configured the key in the project’s `.env` or `.env.production`, move it to the service file before building Next. `LASTFM_USERNAME` can also go in the service file as a default for internal requests without `user`.

For non-Compose development, run `node --env-file="$HOME/.config/may-be-gay/lastfm.env" services/lastfm/server.mts` and start Next with `LASTFM_SERVICE_URL=http://127.0.0.1:8080`. The Node process binds to loopback by default. For standalone Docker, use this directory as the build context and put the app and service on the same network without publishing the service port. The default service port is `8080` (`PORT` overrides it).

## Internal API

`GET /api/now-playing?user=example&limit=5` returns `{ user, updatedAt, stale, isPlaying, nowPlaying, recentTracks }`. The limit counts completed scrobbles, defaults to 5, and is clamped to 1–10. `nowPlaying` is null when nothing is playing and never appears in `recentTracks`. Track objects include `title`, `artist`, `album`, `url`, and nullable `artworkUrl`. The active track includes `loved`; completed tracks include an ISO `playedAt` timestamp. An invalid username returns `400`; no usable snapshot returns `503`.

The in-memory cache shares results across username case, history limits, and site hosts. It serves fresh results for 20 seconds, refreshes in the background for the next 120 seconds, and can return the last successful snapshot for up to 24 hours during upstream failures. `fresh=1` (used by Next) waits for that account’s bounded refresh before falling back. Stale snapshots are marked `stale: true`; the cache is bounded and resets on restart. The Next app sends only the tracks and artwork enabled for the embed as part of the profile render.
