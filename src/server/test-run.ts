// Two checkouts on one machine test against one Postgres, often at the same
// moment. So each run has databases of its own, named for its process, and
// takes them away when it ends. A run that was killed leaves its own behind;
// the next run on the machine takes those away too.
import pg from 'pg'

export const TEST_BASE = process.env.DATABASE_URL ?? 'postgres://orrery:orrery@localhost:5433/orrery'
export const RUN = 'ORRERY_TEST_RUN'

const RUN_NAME = /_run(\d+)_w\d+/

export default async function setup(): Promise<() => Promise<void>> {
  const own = process.pid
  process.env[RUN] = String(own)
  // Whether another run still works is known only for this machine's processes.
  if (['localhost', '127.0.0.1'].includes(new URL(TEST_BASE).hostname)) await drop((pid) => pid !== own && !alive(pid))
  return () => drop((pid) => pid === own)
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Drops the databases of the runs picked. An unreachable server holds none. */
async function drop(picked: (pid: number) => boolean): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_BASE })
  try {
    await client.connect()
  } catch {
    return
  }
  try {
    const { rows } = await client.query<{ datname: string }>('SELECT datname FROM pg_database')
    for (const { datname } of rows) {
      const run = RUN_NAME.exec(datname)
      if (run && picked(Number(run[1]))) await client.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`)
    }
  } finally {
    await client.end()
  }
}
