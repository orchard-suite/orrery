import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The plugin's header script (ORY-2006): with no key it adds no Authorization, so Claude Code signs the person in
// through the hub; a static Authorization, even an empty one, would turn that sign-in off.

const SCRIPT = resolve(import.meta.dirname, '../../scripts/mcp-headers.sh')
const HUB = 'https://orrery-ingest.example.org'

function headers(lines: string | null): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'orrery-headers-'))
  const file = join(dir, 'tokens')
  if (lines !== null) writeFileSync(file, lines)
  const out = execFileSync('sh', [SCRIPT], { env: { PATH: process.env.PATH, HOME: dir, ORRERY_TOKENS_FILE: file, CLAUDE_CODE_MCP_SERVER_URL: `${HUB}/mcp` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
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
})
