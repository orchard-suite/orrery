import { describe, expect, it } from 'vitest'
import { EMBED, embedRoute, readToEmbed } from './embed.ts'

describe('the framed pages', () => {
  it('are at addresses of their own, and no other address is one', () => {
    expect(embedRoute('/embed/actions/new_employee')).toEqual({ page: 'form', action: 'new_employee' })
    expect(embedRoute('/embed/runs/r1')).toEqual({ page: 'run', run: 'r1' })
    expect(embedRoute('/embed/signed-in')).toEqual({ page: 'signed-in' })
    for (const other of ['/', '/actions/new_employee', '/embed', '/embed/actions', '/embed/reports/x', '/embed/runs/r1/log']) expect(embedRoute(other), other).toBeNull()
  })
})

describe('what a framed page takes from the page around it', () => {
  it('is values for the form and the look, and never a way to send it', () => {
    expect(readToEmbed({ from: EMBED, type: 'fill', entity: 'person:ada', inputs: { title: 'Designer' } })).toEqual({ type: 'fill', entity: 'person:ada', inputs: { title: 'Designer' } })
    expect(readToEmbed({ from: EMBED, type: 'look', look: 'light' })).toEqual({ type: 'look', look: 'light' })
    for (const type of ['submit', 'approve', 'start']) expect(readToEmbed({ from: EMBED, type, inputs: {} }), type).toBeNull()
  })

  it('is nothing that another script on the page sent, or that is not in its shape', () => {
    for (const data of [null, 'fill', [], { type: 'fill', inputs: {} }, { from: EMBED, type: 'fill' }, { from: EMBED, type: 'fill', inputs: [] }, { from: EMBED, type: 'fill', entity: 7, inputs: {} }, { from: EMBED, type: 'look', look: 'sepia' }]) expect(readToEmbed(data)).toBeNull()
  })
})
