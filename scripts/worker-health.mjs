import os from 'node:os'
import postgres from 'postgres'

function requireDatabaseUrl(value, variable) {
    if (!value || value !== value.trim()) {
        throw new Error(`${variable} must be an explicit PostgreSQL URL.`)
    }
    const parsed = new URL(value)
    if (
        !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
        !parsed.hostname ||
        !parsed.username ||
        !/^\/[^/]+$/.test(parsed.pathname) ||
        parsed.hash
    ) {
        throw new Error(`${variable} must be an explicit PostgreSQL URL.`)
    }
    return value
}

async function main() {
    let sql
    try {
        const url = requireDatabaseUrl(process.env.DATABASE_URL, 'DATABASE_URL')
        sql = postgres(url, {
            max: 1,
            connect_timeout: 5,
            onnotice: () => {},
            connection: {
                application_name: 'may-be-worker-health',
                statement_timeout: 5000,
            },
        })
        const [heartbeat] =
            await sql`select exists(select 1 from worker_heartbeats
      where split_part(id, ':', 1)=${os.hostname()} and updated_at>now()-interval '45 seconds') as ready`
        process.exitCode = heartbeat?.ready ? 0 : 1
    } catch {
        process.exitCode = 1
    } finally {
        if (sql) await sql.end({ timeout: 1 })
    }
}

main().catch(() => {
    process.exitCode = 1
})
