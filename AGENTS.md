# Local development

- Use Node 22.19.0 and npm 10.9.3 (CI versions); install with `npm ci`.
- For database-free renderer work, run `SITE_DOMAIN=may-be.localhost npm run dev` and open `http://may-be.localhost:3000/examples`. Plain `localhost` and `127.0.0.1` are rejected as HTTP hosts.
- `docker compose up --build -d --wait` runs the full local HTTPS stack with a private mail outbox. Use `docker compose -f compose.yaml -f compose.dev.yaml up --build -d --wait` for source-mounted hot reload. Caddy exposes `may-be.localhost`, `app.may-be.localhost`, and `<username>.may-be.localhost`; see `docs/development.md` for local CA trust. Host-side DB tools need `docker compose -f compose.yaml -f compose.tools.yaml up -d db` to expose port 5432 on loopback.

## Checks and migrations

- Focus Vitest with `npm test -- tests/routing/hosts.test.ts -t '<test name>'` (omit `-t` for the whole file). Vitest stubs `server-only`; a passing test does not verify Next's server/client import boundary. Media parser tests need Linux with `ffmpeg`, `flac`, and `prlimit` (`util-linux`). The `native:build` step in older docs is no longer a package script.
- PostgreSQL suites skip without their suite-specific URLs. Use separate disposable `*_test` databases: `tests/db/harness.ts` drops tables and reapplies migrations. `.github/workflows/ci.yml` has the exact bootstrap, role/URL mapping, and separate worker/recovery fixture.
- CI runs `npm run typecheck`, `npm run lint`, `npm test`, then `npm run build` and `npm run test:http`. By default the HTTP smoke starts its own production server. It resets a disposable DB and needs two URLs for that same DB: `TEST_DATABASE_URL` (migrator) and `TEST_APP_DATABASE_URL` (runtime). Run it after building and separately from Vitest.
- Run browser tests with `npm run test:e2e -- --project=lifecycle tests/e2e/profile-embeds.spec.ts` for one spec, or omit the filters for all projects. The wrapper builds Next and provisions isolated Docker HTTPS, DB, and fixtures; `test:e2e:runner` alone does not. Don't build Next concurrently with the wrapper.
- `npm run db:generate` generates SQL and metadata in `drizzle/` offline from the schema files listed in `drizzle.config.ts`. Apply reviewed migrations with `npm run db:migrate` (loads optional `.env`) or `docker compose run --rm migrate`. Use `MIGRATION_DATABASE_URL` for DDL and `DATABASE_URL` for runtime; don't use schema push.
- `npx run prettier . --check` checks for any code written that has not met formatting requirements, if any files report as a warning run `npx run prettier . --write` to resolve before commiting.

## Where changes land

- One Next app serves several hosts. `src/app/page.tsx` handles both the apex and published profiles at `/`; `src/server/site-page.ts` shares the published lookup with layout and metadata. `src/proxy.ts` resolves the actual `Host` using `src/domain/hosts.ts` and checks profile availability before HTML/RSC streaming so missing profiles return a real 404.
- For route or method changes, check `allowedMethods` in `src/domain/hosts.ts` and both Caddyfiles in `infra/caddy/`. Exact `/api/media` intentionally bypasses the Next proxy; `src/server/media/ingress.ts` owns its boundary so uploads are admitted before the raw body is consumed.
- `src/domain/profile.ts` owns document validation and public projection. `src/server/profile-editor.ts` handles private drafts and publishing; public reads use `src/server/profiles.ts`. `src/components/profile-view.tsx` renders published profiles, `/examples`, saved `/preview`, and the editor's live iframe.
- The worker runs separately from Next: `node --conditions=react-server --import tsx scripts/worker.ts`. `src/server/worker/runtime.ts` manages queue execution; `src/server/worker/processor.ts` dispatches persisted jobs to feature services.
