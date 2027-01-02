import { describe, expect, it } from 'vitest'
import { startFrom, startFromSearch } from './router.ts'

describe('a prefilled action link', () => {
  const inputs = { reason: { type: 'string' }, days: { type: 'number' }, urgent: { type: 'boolean' }, people: { type: 'entity', many: true } }

  it('starts the form on the entity and inputs it names, typed by each input', () => {
    expect(startFromSearch('?entity=entra_app:t%2Fapp-1&input.reason=new%20starter&input.days=30&input.urgent=true&input.people=entra_user:a&input.people=entra_user:b', inputs)).toEqual({
      entity: 'entra_app:t/app-1',
      inputs: { reason: 'new starter', days: 30, urgent: true, people: ['entra_user:a', 'entra_user:b'] },
    })
  })

  it('takes an entity by its bare key, the action\'s and an input\'s', () => {
    const typed = { app: { type: 'entity', blueprint: 'entra_app' }, user: { type: 'entity', blueprint: 'entra_user' } }
    expect(startFromSearch('?entity=t%2Freq-1&input.app=t%2Fvisio&input.user=entra_user:t%2Fu1', typed, 'it_approval')).toEqual({
      entity: 'it_approval:t/req-1',
      inputs: { app: 'entra_app:t/visio', user: 'entra_user:t/u1' },
    })
  })

  it('takes a person by a bare key once the estate says who a person is, and the new kinds as typed', () => {
    const typed = { lead: { type: 'person' }, due: { type: 'date' }, crew: { type: 'person', many: true } }
    expect(startFromSearch('?input.lead=u1&input.due=2026-03-10&input.crew=u2&input.crew=human:u3', typed, undefined, 'human')).toEqual({ inputs: { lead: 'human:u1', due: '2026-03-10', crew: ['human:u2', 'human:u3'] } })
    expect(startFromSearch('?input.lead=u1', typed)).toEqual({ inputs: { lead: 'u1' } })
  })

  it('leaves out what the action has no input for, and a number that is not one', () => {
    expect(startFromSearch('?input.role=Admin&input.days=lots&input.reason=', inputs)).toEqual({ inputs: {} })
  })
})

describe('what a form starts from when another page hands it values', () => {
  const inputs = { count: { type: 'number' }, notify: { type: 'boolean' }, hosts: { type: 'string', many: true }, lead: { type: 'person' }, app: { type: 'entity', blueprint: 'app' } }

  it('takes each value as it is or typed out, and an entity by its bare key', () => {
    expect(startFrom({ entity: 'web', inputs: { count: '3', notify: 'true', hosts: 'a.example.org', lead: 'ada', app: 'app:till' } }, inputs, 'app', 'human')).toEqual({ entity: 'app:web', inputs: { count: 3, notify: true, hosts: ['a.example.org'], lead: 'human:ada', app: 'app:till' } })
    expect(startFrom({ inputs: { count: 3, notify: false } }, inputs)).toEqual({ inputs: { count: 3, notify: false } })
  })

  it('leaves out what the action does not ask and what it cannot read', () => {
    expect(startFrom({ inputs: { other: 'x', count: 'many', hosts: [] } }, inputs)).toEqual({ inputs: {} })
  })
})
