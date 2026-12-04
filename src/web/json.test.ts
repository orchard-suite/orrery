import { describe, expect, it } from 'vitest'
import { jsonOf, sizeOf } from './json.ts'

describe('reading a value that holds JSON', () => {
  it('reads an object, or an array that holds one, as it came or written as text', () => {
    expect(jsonOf({ key: 'a' })).toEqual({ key: 'a' })
    expect(jsonOf(' {"key":"a","unknown":[{"part":"x"}]} ')).toEqual({ key: 'a', unknown: [{ part: 'x' }] })
    expect(jsonOf('[{"a":1}]')).toEqual([{ a: 1 }])
  })
  it('leaves a list of plain values to read as words, as its kind reads it', () => {
    expect(jsonOf(['s', 'm'])).toBeNull()
    expect(jsonOf('[1,2]')).toBeNull()
  })
  it('leaves words, numbers, and text that is not JSON as they are', () => {
    expect(jsonOf('prod')).toBeNull()
    expect(jsonOf('{not json}')).toBeNull()
    expect(jsonOf('"a string"')).toBeNull()
    expect(jsonOf('{ starts like JSON')).toBeNull()
    expect(jsonOf(3)).toBeNull()
    expect(jsonOf(null)).toBeNull()
  })
  it('says how much a tree holds', () => {
    expect(sizeOf({ a: 1, b: 2 })).toBe('2 keys')
    expect(sizeOf([1])).toBe('1 item')
  })
})
