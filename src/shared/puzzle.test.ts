import assert from 'node:assert/strict'
import {test} from 'node:test'
import {shiftDate} from './api.ts'
import {
  DIALS,
  digits,
  distanceAt,
  distanceTable,
  generatePuzzle,
  isDial,
  turn,
  type Wiring,
} from './puzzle.ts'

function forwardDistance(initial: number, links: Wiring): number {
  const queue = [{state: initial, distance: 0}]
  const visited = new Set([initial])
  for (const {state, distance} of queue) {
    if (state === 0) return distance
    for (const group of links) {
      const next = turn(state, group)
      if (visited.has(next)) continue
      visited.add(next)
      queue.push({state: next, distance: distance + 1})
    }
  }
  return -1
}

test('a turn advances exactly its linked dials through all three positions', () => {
  const state = 0 + 1 * 3 + 2 * 9
  const group = [0, 1, 2]
  const next = turn(state, group)
  assert.deepEqual(digits(next), [1, 2, 0, 0, 0, 0])
  assert.equal(turn(next, group, true), state)
  assert.equal(turn(turn(next, group), group), state)
  assert.ok([...DIALS.keys()].every(isDial))
  assert.ok([undefined, NaN, -1, 6, 1.5, '1'].every(value => !isDial(value)))
})

test('90 consecutive UTC dates produce deterministic circuits with all 729 states solvable', () => {
  const circuits = new Set<string>()
  for (let index = 0; index < 90; index += 1) {
    const date = shiftDate('2026-12-01', index)
    const circuit = generatePuzzle(date)
    const {links, initialState} = circuit
    assert.deepEqual(generatePuzzle(date), circuit, date)
    assert.ok(initialState > 0, date)
    assert.equal(links.length, DIALS.length)
    for (const [dial, group] of links.entries()) {
      assert.ok(group.includes(dial) && group.length >= 2 && group.length <= 4)
      assert.equal(new Set(group).size, group.length)
      assert.ok(group.every(isDial))
    }
    const table = distanceTable(links)
    assert.equal(table.length, 729)
    assert.equal(table[0], 0)
    assert.ok(
      table.every(distance => distance >= 0 && distance <= 12),
      date,
    )
    for (const state of [
      initialState,
      ...links.map(group => turn(initialState, group)),
    ])
      assert.equal(
        distanceAt(table, state),
        forwardDistance(state, links),
        date,
      )
    circuits.add(JSON.stringify(circuit))
  }
  assert.equal(circuits.size, 90)
})
