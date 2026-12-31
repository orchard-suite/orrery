import { describe, expect, it } from 'vitest'
import { agentIcon, agentName, askedVia, askerName, askWords } from './asker.ts'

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
    expect(askWords({ by: 'ada@example.org', byHand: null }, named)).toBe('Ada, before Orrery kept how')
    expect(askWords({ by: 'ada@example.org' }, named)).toBe('Ada')
  })

  it('names what asked for a person before the person', () => {
    const ada = { by: 'ada@example.org', byHand: false }
    expect(askWords({ ...ada, schedule: 's1' }, named)).toBe('a schedule, for Ada')
    expect(askWords({ ...ada, event: 'com.example.item.moved', through: 'broker' }, named)).toBe('an event, for Ada')
    expect(askWords({ ...ada, through: 'graft' }, named)).toBe('Graft, for Ada')
    expect(askWords({ ...ada, askedByRun: 'r1' }, named)).toBe('the job of another run, for Ada')
    expect(askWords(ada, named)).toBe('a program that gave no name, for Ada')
  })
})

describe('what really asked', () => {
  const ada = { by: 'ada@example.org', byHand: false }

  it('is the agent, whatever carried its ask', () => {
    expect(askedVia({ ...ada, agent: 'Claude Code', through: 'graft', askedByRun: 'r1' })).toBe('agent')
    expect(askedVia({ by: 'gate', agent: 'Claude Code' })).toBe('agent')
  })

  it('is a person by hand only where the hub kept that they did', () => {
    expect(askedVia({ by: 'ada@example.org', byHand: true })).toBe('hand')
    expect(askedVia(ada)).toBe('unnamed')
    expect(askedVia({ by: 'ada@example.org', byHand: null })).toBe('unknown')
    expect(askedVia({ by: 'ada@example.org' })).toBeNull()
  })

  it('is nothing more to say for a machine that asked as itself', () => {
    expect(askedVia({ by: 'gate', byHand: false, requestedFor: 'ada@example.org' })).toBeNull()
  })

  it('begins a sentence with its one name', () => {
    expect(askerName({ ...ada, agent: 'Claude Code on laptop-1' })).toBe('Claude Code')
    expect(askerName({ ...ada, schedule: 's1' })).toBe('A schedule')
    expect(askerName({ ...ada, event: 'x' })).toBe('An event')
    expect(askerName({ ...ada, through: 'graft' })).toBe('graft')
    expect(askerName(ada)).toBe('ada@example.org')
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
