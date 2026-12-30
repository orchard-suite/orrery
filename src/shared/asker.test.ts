import { describe, expect, it } from 'vitest'
import { agentIcon, agentName, askWords } from './asker.ts'

const named = (by: string) => ({ 'ada@example.org': 'Ada', gate: 'Gate', graft: 'Graft' })[by] ?? by

describe('who asked, in words', () => {
  it('names an agent before the person it asks for', () => {
    expect(askWords({ by: 'ada@example.org', agent: 'Claude Code on laptop-1', byHand: false }, named)).toBe('Claude Code, for Ada')
  })

  it('names a machine, whom it asks for, and the agent whose work it carries', () => {
    expect(askWords({ by: 'graft', requestedFor: 'ada@example.org' }, named)).toBe('Graft, for Ada')
    expect(askWords({ by: 'gate', requestedFor: 'ada@example.org', agent: 'Claude Code on laptop-1' }, named)).toBe('Gate, for Ada. Claude Code wrote the change')
    expect(askWords({ by: 'gate' }, named)).toBe('Gate')
  })

  it('says a person asked by hand only where the hub kept that they did', () => {
    expect(askWords({ by: 'ada@example.org', byHand: true }, named)).toBe('Ada, by hand in Orrery')
    expect(askWords({ by: 'ada@example.org', byHand: null }, named)).toBe('Ada')
    expect(askWords({ by: 'ada@example.org', byHand: false })).toBe('ada@example.org')
  })
})

describe('the agent a label names', () => {
  it('goes by its own name, without the machine it runs on', () => {
    expect(agentName('Claude Code on laptop-1')).toBe('Claude Code')
    expect(agentName('codex')).toBe('codex')
  })

  it('has its maker\'s logo, and none where the set holds none', () => {
    expect(agentIcon('Claude Code on laptop-1')).toBe('claude')
    expect(agentIcon('codex on laptop-1')).toBe('openai')
    expect(agentIcon('scratch on claude-host')).toBeNull()
  })
})
