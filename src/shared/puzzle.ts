export const DIALS = ['A', 'B', 'C', 'D', 'E', 'F'] as const
const POWERS = DIALS.map((_, index) => 3 ** index)
const STATE_COUNT = 3 ** DIALS.length

export type Wiring = readonly (readonly number[])[]

export type Circuit = {
  version: 1
  links: Wiring
  initialState: number
}

function seededRandom(seed: string) {
  let state = 2166136261
  for (const character of seed)
    state = Math.imul(state ^ character.charCodeAt(0), 16777619)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)]
  if (item === undefined) throw new Error('Cannot pick from an empty list.')
  return item
}

export function isDial(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < DIALS.length
  )
}

export function digits(state: number): number[] {
  return POWERS.map(power => Math.floor(state / power) % 3)
}

export function turn(
  state: number,
  links: readonly number[],
  reverse = false,
): number {
  let next = state
  for (const index of links) {
    const power = POWERS[index]
    if (!power) throw new Error('Invalid circuit link.')
    const value = Math.floor(state / power) % 3
    const rotated = (value + (reverse ? 2 : 1)) % 3
    next += (rotated - value) * power
  }
  return next
}

// Walking the inverse edges from zero gives the exact minimum number of
// forward turns from every reachable state.
export function distanceTable(links: Wiring): Int8Array {
  const distances = new Int8Array(STATE_COUNT).fill(-1)
  const queue = [0]
  distances[0] = 0
  for (const state of queue) {
    const distance = distanceAt(distances, state)
    for (const group of links) {
      const previous = turn(state, group, true)
      if (distances[previous] !== -1) continue
      distances[previous] = distance + 1
      queue.push(previous)
    }
  }
  return distances
}

export function distanceAt(distances: Int8Array, state: number): number {
  const distance = distances[state]
  if (distance === undefined || distance < 0)
    throw new Error('Unreachable circuit state.')
  return distance
}

export function generatePuzzle(date: string): Circuit {
  const random = seededRandom(`${date}/circuit/v1`)
  let links: number[][]
  let distances: Int8Array
  do {
    links = DIALS.map((_, index) => {
      const candidates = DIALS.map((_, position) => position).filter(
        position => position !== index,
      )
      const group = [index]
      const size = pick(random, [2, 3, 3, 4])
      while (group.length < size) {
        const position = Math.floor(random() * candidates.length)
        const [candidate] = candidates.splice(position, 1)
        if (candidate === undefined) throw new Error('Missing circuit link.')
        group.push(candidate)
      }
      return group.sort((a, b) => a - b)
    })
    distances = distanceTable(links)
  } while (distances.includes(-1))

  const startingDistance = pick(random, [1, 2, 2, 3, 3, 4])
  const candidates = Array.from(distances.keys()).filter(
    state => distances[state] === startingDistance,
  )
  let state = pick(random, candidates)
  // Scramble from a near-solved state, favoring more tangled states at each
  // end of the walk. This preserves the original date-to-circuit mapping.
  for (let index = 0; index < 25; index += 1) {
    const options = links
      .map(group => turn(state, group, true))
      .filter(previous => previous !== 0)
    const distance = distanceAt(distances, state)
    const uphill = options.filter(
      previous => distanceAt(distances, previous) > distance,
    )
    const bias = index < 4 || (index >= 19 && distance < 7)
    state = pick(random, bias && uphill.length ? uphill : options)
  }
  return {version: 1, links, initialState: state}
}
