import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The plugin's header script (ORY-2006): with no key it adds no Authorization, so Claude Code signs the person in
// through the hub; a static Authorization, even an empty one, would turn that sign-in off.

const SCRIPT = resolve(import.meta.dirname, '../../scripts/mcp-headers.sh')
const HUB = 'https://orrery-ingest.example.org'

function headers(lines: string | null, tender?: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'orrery-headers-'))
  let PATH = process.env.PATH
  if (tender !== undefined) {
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'bin', 'tender'), tender, { mode: 0o755 })
    PATH = `${join(dir, 'bin')}:${PATH}`
  }
  const file = join(dir, 'tokens')
  if (lines !== null) writeFileSync(file, lines)
  const out = execFileSync('sh', [SCRIPT], { env: { PATH, HOME: dir, ORRERY_TOKENS_FILE: file, CLAUDE_CODE_MCP_SERVER_URL: `${HUB}/mcp` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  return JSON.parse(out) as Record<string, string>
}

describe('the plugin header script', () => {
  it('adds nothing with no key, so the client signs the person in', () => {
    expect(headers(null)).toEqual({})
    expect(headers('https://other.example.org echo orr_usr_x\n')).toEqual({})
  })

  it('never sends an empty bearer when the key command prints nothing', () => {
    expect(headers(`${HUB} printf ''\n`)).toEqual({})
  })

  it("sends the command line's key for this hub", () => {
    expect(headers(`# keys\n${HUB}/ echo orr_usr_abc\n`)).toEqual({ Authorization: 'Bearer orr_usr_abc' })
  })

  it("sends Tender's broker token for the hub the estate named, after the tokens file", () => {
    const tender = `#!/bin/sh\n[ "$1 $2" = "token ${HUB}" ] || exit 1\necho eyJ.broker.sig\n`
    expect(headers(null, tender)).toEqual({ Authorization: 'Bearer eyJ.broker.sig' })
    expect(headers(`${HUB} echo orr_usr_abc\n`, tender)).toEqual({ Authorization: 'Bearer orr_usr_abc' })
    expect(headers(null, '#!/bin/sh\nexit 1\n')).toEqual({})
  })
})
