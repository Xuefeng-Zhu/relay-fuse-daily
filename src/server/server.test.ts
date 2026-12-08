import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import type {AddressInfo} from 'node:net'
import {after, afterEach, before, beforeEach, mock, test} from 'node:test'
import {
  type Context,
  context,
  reddit,
  redis,
  runWithContext,
} from '@devvit/web/server'
import type {T2, T3} from '@devvit/web/shared'
import {
  Endpoint,
  type Preview,
  type Receipt,
  shareText,
  type Today,
} from '../shared/api.ts'
import {
  distanceAt,
  distanceTable,
  generatePuzzle,
  turn,
} from '../shared/puzzle.ts'
import {dayKey} from './db.ts'
import {onReq} from './server.ts'

const date = '2026-12-07'
const nextDate = '2026-12-08'
const firstPost = 't3_post1'
const secondPost = 't3_post2'
const circuit = generatePuzzle(date)
const distances = distanceTable(circuit.links)
const values = new Map<string, {value: string; expiration?: number}>()
const revisions = new Map<string, number>()
const sortedSets = new Map<string, Map<string, number>>()

function setValue(key: string, value: string, expiration?: number) {
  values.set(key, {value, expiration})
  revisions.set(key, (revisions.get(key) ?? 0) + 1)
  return 'OK'
}

function getValue(key: string) {
  const entry = values.get(key)
  return entry && (!entry.expiration || entry.expiration > Date.now())
    ? entry.value
    : undefined
}

function setValues(entries: Record<string, string>) {
  for (const [key, value] of Object.entries(entries)) setValue(key, value)
  return 'OK'
}

function addScore(key: string, member: string, score: number) {
  const members = sortedSets.get(key) ?? new Map<string, number>()
  const added = !members.has(member)
  members.set(member, score)
  sortedSets.set(key, members)
  return Number(added)
}

function postFixture(
  options: Parameters<typeof reddit.submitCustomPost>[0],
  number: number,
) {
  const id: T3 = `t3_post${number}`
  return {
    id,
    title: options.title,
    url: `https://www.reddit.com/r/relayfuse/comments/post${number}/`,
    authorName: 'relay-fuse-daily',
    getPostData: async () => options.postData,
  }
}

let posts: ReturnType<typeof postFixture>[]
let comments: Parameters<typeof reddit.submitComment>[0][]
let commentMode: 'user' | 'app' | 'denied'
let deleted: number
let losePublishResponse: boolean
let subscriptions: number
let failSubscription: boolean
let conflicts: number
let overlap: boolean
let release: (() => void) | undefined
let origin: string

const server = createServer((req, rsp) => {
  const user = req.headers['x-test-user']
  const id = req.headers['x-test-post']
  const postDate = req.headers['x-test-post-date']
  const testContext: Context = {
    appName: 'relay-fuse-daily',
    appSlug: 'relay-fuse-daily',
    appVersion: '0.0.0',
    subredditId: 't5_relayfuse',
    subredditName: 'relayfuse',
    postId: typeof id === 'string' ? (id as T3) : undefined,
    userId: typeof user === 'string' ? (`t2_${user}` as T2) : undefined,
    username: typeof user === 'string' ? user : undefined,
    commentId: undefined,
    postData: typeof postDate === 'string' ? {date: postDate} : undefined,
    loid: undefined,
    snoovatar: undefined,
    metadata: {},
  }
  void runWithContext(testContext, () => onReq(req, rsp))
})

before(async () => {
  mock.method(redis, 'get', async (key: string) => getValue(key))
  mock.method(redis, 'mGet', async (keys: string[]) => keys.map(getValue))
  mock.method(redis, 'mSet', async (entries: Record<string, string>) =>
    setValues(entries),
  )
  mock.method(
    redis,
    'set',
    async (
      key: string,
      value: string,
      options?: {nx?: boolean; expiration?: Date},
    ) => {
      if (options?.nx && getValue(key) !== undefined) return undefined
      return setValue(key, value, options?.expiration?.getTime())
    },
  )
  mock.method(redis, 'del', async (key: string) => values.delete(key))
  mock.method(
    redis,
    'zRange',
    async (
      key: string,
      start: number,
      stop: number,
      options?: {reverse?: boolean},
    ) => {
      const entries = [...(sortedSets.get(key) ?? [])].sort(
        ([left, a], [right, b]) => a - b || left.localeCompare(right),
      )
      if (options?.reverse) entries.reverse()
      return entries
        .slice(start, stop + 1)
        .map(([member, score]) => ({member, score}))
    },
  )
  mock.method(redis, 'watch', async (...keys: string[]) => {
    const expected = keys.map(key => revisions.get(key))
    const operations: (() => unknown)[] = []
    return {
      async multi() {},
      async set(key: string, value: string) {
        operations.push(() => setValue(key, value))
      },
      async zAdd(
        key: string,
        {member, score}: {member: string; score: number},
      ) {
        operations.push(() => addScore(key, member, score))
      },
      async zIncrBy(key: string, member: string, amount: number) {
        operations.push(() => {
          const score = (sortedSets.get(key)?.get(member) ?? 0) + amount
          addScore(key, member, score)
          return score
        })
      },
      async mSet(entries: Record<string, string>) {
        operations.push(() => setValues(entries))
      },
      async exec() {
        if (overlap) {
          if (release) {
            overlap = false
            release()
            release = undefined
          } else {
            await new Promise<void>(resolve => {
              release = resolve
            })
          }
        }
        if (
          !keys.every((key, index) => revisions.get(key) === expected[index])
        ) {
          conflicts++
          return [null]
        }
        return operations.map(operation => operation())
      },
      async unwatch() {},
      async discard() {},
    }
  })
  mock.method(
    reddit,
    'submitCustomPost',
    async (options: Parameters<typeof reddit.submitCustomPost>[0]) => {
      assert.equal(options.runAs, 'APP')
      assert.equal(options.entry, 'default')
      const post = postFixture(options, posts.length + 1)
      posts.push(post)
      if (losePublishResponse) throw new Error('Reddit submission timed out')
      return post
    },
  )
  mock.method(reddit, 'getNewPosts', () => ({all: async () => posts}))
  mock.method(reddit, 'subscribeToCurrentSubreddit', async () => {
    assert.ok(context.userId)
    subscriptions++
    if (failSubscription) throw new Error('Subscription unavailable')
  })
  mock.method(
    reddit,
    'submitComment',
    async (options: Parameters<typeof reddit.submitComment>[0]) => {
      if (commentMode === 'denied') throw new Error('Permission denied')
      comments.push(options)
      return {
        authorId: commentMode === 'user' ? context.userId : 't2_app',
        delete: async () => {
          deleted++
        },
      }
    },
  )
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  mock.restoreAll()
  await new Promise<void>((resolve, reject) => {
    server.close(error => (error ? reject(error) : resolve()))
  })
})

beforeEach(() => {
  mock.timers.enable({apis: ['Date'], now: new Date(`${date}T10:00:00Z`)})
  values.clear()
  revisions.clear()
  sortedSets.clear()
  posts = []
  comments = []
  commentMode = 'user'
  deleted = 0
  conflicts = 0
  overlap = false
  release = undefined
  losePublishResponse = false
  subscriptions = 0
  failSubscription = false
})

afterEach(() => mock.timers.reset())

function request(
  path: string,
  options: {
    post?: T3
    date?: string
    user?: string
    method?: string
    body?: unknown
  } = {},
) {
  const headers = new Headers()
  if (options.post) headers.set('x-test-post', options.post)
  if (options.date) headers.set('x-test-post-date', options.date)
  if (options.user) headers.set('x-test-user', options.user)
  if (options.body !== undefined)
    headers.set('Content-Type', 'application/json')
  return fetch(`${origin}${path}`, {
    method: options.method,
    headers,
    body: JSON.stringify(options.body),
  })
}

const install = () => request(Endpoint.Install, {method: 'POST'})
const midnight = () => mock.timers.setTime(Date.parse(nextDate))

function write(
  path: string,
  user?: string,
  body?: unknown,
  post: T3 = firstPost,
) {
  return request(path, {post, user, method: 'POST', body})
}

function commit(user?: string, dial: unknown = 0, post: T3 = firstPost) {
  return write(
    Endpoint.Turn,
    user,
    {dial, date: '2030-01-01', name: 'spoof', state: 0},
    post,
  )
}

async function readCircuit(
  user?: string,
  post: T3 = firstPost,
): Promise<Today> {
  const response = await request(Endpoint.Today, {post, user})
  assert.equal(response.status, 200)
  return response.json()
}

async function readPreview(post: T3 = firstPost): Promise<Preview> {
  const response = await request(Endpoint.Preview, {post})
  assert.equal(response.status, 200)
  return response.json()
}

function shortestDial(state: number): number {
  const dial = circuit.links.findIndex(
    links =>
      distanceAt(distances, turn(state, links)) ===
      distanceAt(distances, state) - 1,
  )
  assert.ok(dial >= 0)
  return dial
}

test('install, moderator action and cron publish one canonical post per UTC day', async () => {
  const [installed, menu, scheduled] = await Promise.all([
    install(),
    request(Endpoint.NewPost, {method: 'POST'}),
    request(Endpoint.Daily, {method: 'POST'}),
  ])
  assert.deepEqual(
    [installed.status, menu.status, scheduled.status],
    [200, 200, 200],
  )
  assert.deepEqual(
    posts.map(post => post.title),
    ['Relay Fuse #1 — Mon Dec 7'],
  )
  assert.deepEqual(await posts[0]?.getPostData(), {date})
  midnight()
  assert.equal((await request(Endpoint.Daily, {method: 'POST'})).status, 200)
  const nextMenu = await request(Endpoint.NewPost, {method: 'POST'})
  assert.equal((await nextMenu.json()).navigateTo, posts[1]?.url)
  assert.deepEqual(
    posts.map(post => post.title),
    ['Relay Fuse #1 — Mon Dec 7', 'Relay Fuse #2 — Tue Dec 8'],
  )
  assert.deepEqual(await posts[1]?.getPostData(), {date: nextDate})
  assert.deepEqual(
    await (await request(Endpoint.Next, {post: firstPost})).json(),
    {url: posts[1]?.url},
  )
})

test('publication recovers the existing Reddit post after losing the response', async () => {
  losePublishResponse = true
  assert.equal((await install()).status, 500)
  assert.equal(posts.length, 1)
  losePublishResponse = false
  mock.timers.setTime(Date.now() + 46_000)
  assert.equal((await install()).status, 200)
  assert.equal(posts.length, 1)
  assert.equal((await readCircuit()).state, circuit.initialState)
})

test('guests see the seeded circuit and empty community without consuming a turn', async () => {
  await install()
  const preview = await readPreview()
  assert.equal(preview.date, date)
  assert.equal(preview.signedIn, false)
  assert.equal(preview.played, false)
  assert.equal(preview.state, circuit.initialState)
  assert.equal(preview.distance, distanceAt(distances, circuit.initialState))
  assert.equal(preview.turns, 0)
  assert.equal(preview.previous, null)
  const today = await readCircuit()
  assert.deepEqual(today.links, circuit.links)
  assert.deepEqual(today.history, [])
  assert.deepEqual(today.hints, [])
  assert.equal(today.receipt, null)
  assert.equal(today.resetAt, Date.parse(nextDate))
  assert.equal((await commit()).status, 401)
  assert.equal(
    (await write(Endpoint.Hint, undefined, {text: 'Try A'})).status,
    401,
  )
  assert.equal(
    (await write(Endpoint.Vote, undefined, {hintId: 't2_alice'})).status,
    401,
  )
  assert.equal(
    (await request(Endpoint.Today, {post: 't3_unknown', date})).status,
    404,
  )
  assert.equal(
    (await request(Endpoint.Today, {post: firstPost, date: nextDate})).status,
    404,
  )
  assert.equal(
    (await request(Endpoint.Today, {post: firstPost, date})).status,
    200,
  )
})

test('the server validates dials, computes the move from Redis and returns the original receipt on retry', async () => {
  await install()
  for (const input of [null, {}, '0', -1, 0.5, 6])
    assert.equal((await commit('alice', input)).status, 400)
  assert.equal((await write(Endpoint.Turn, 'alice', [])).status, 400)
  assert.equal((await readCircuit()).turns, 0)

  const dial = shortestDial(circuit.initialState)
  const response = await commit('alice', dial)
  assert.equal(response.status, 200)
  const receipt: Receipt = await response.json()
  const before = distanceAt(distances, circuit.initialState)
  assert.deepEqual(receipt, {
    state: turn(circuit.initialState, circuit.links[dial] ?? []),
    streak: 1,
    move: {
      id: 1,
      name: 'alice',
      dial,
      before,
      after: before - 1,
      effect: -1,
      bestStep: true,
    },
  })
  assert.deepEqual(
    await (await commit('alice', (dial + 1) % 6)).json(),
    receipt,
  )
  const today = await readCircuit('alice')
  assert.equal(today.version, 1)
  assert.equal(today.turns, 1)
  assert.deepEqual(today.history, [receipt.move])
  assert.deepEqual(today.receipt, receipt)
  assert.equal((await readCircuit('bob')).receipt, null)
})

test('simultaneous turns serialize against the latest board and retry only once per user', async () => {
  await install()
  overlap = true
  const simultaneous = await Promise.all([commit('alice', 0), commit('bob', 1)])
  assert.deepEqual(
    simultaneous.map(response => response.status),
    [200, 200],
  )
  const receipts: Receipt[] = await Promise.all(
    simultaneous.map(response => response.json()),
  )
  assert.deepEqual(receipts.map(({move}) => move.id).sort(), [1, 2])
  assert.equal(conflicts, 1)

  overlap = true
  const duplicates = await Promise.all([commit('sam', 2), commit('sam', 3)])
  assert.deepEqual(
    duplicates.map(response => response.status),
    [200, 200],
  )
  const [first, second]: Receipt[] = await Promise.all(
    duplicates.map(response => response.json()),
  )
  assert.deepEqual(first, second)
  assert.equal(first?.move.id, 3)
  assert.equal(conflicts, 2)

  const board = await readCircuit()
  assert.deepEqual(
    board.history.map(move => move.id),
    [1, 2, 3],
  )
  let state = circuit.initialState
  for (const move of board.history) {
    assert.equal(move.before, distanceAt(distances, state))
    state = turn(state, circuit.links[move.dial] ?? [])
    assert.equal(move.after, distanceAt(distances, state))
  }
  assert.equal(board.state, state)
  assert.equal(board.version, 3)
})

test('tied best steps and the unique key move survive concurrent finishes and rollover', async () => {
  await install()
  let state = circuit.initialState
  while (distanceAt(distances, state) > 1) {
    const response = await commit(
      `player${distanceAt(distances, state)}`,
      shortestDial(state),
    )
    assert.equal(response.status, 200)
    const receipt: Receipt = await response.json()
    state = receipt.state
  }
  const finalDial = shortestDial(state)
  overlap = true
  const finish = await Promise.all([
    commit('alice', finalDial),
    commit('bob', finalDial),
  ])
  assert.deepEqual(finish.map(response => response.status).sort(), [200, 409])
  assert.equal(conflicts, 1)
  const winner = finish.find(response => response.ok)
  assert.ok(winner)
  const receipt: Receipt = await winner.json()
  assert.equal(receipt.state, 0)
  const solved = await readCircuit()
  assert.equal(solved.status, 'defused')
  assert.equal(solved.closest, 0)
  assert.deepEqual(solved.finisher, receipt.move)
  assert.ok(solved.history.every(move => move.bestStep))
  assert.equal((await commit('late')).status, 409)

  midnight()
  await request(Endpoint.Daily, {method: 'POST'})
  const today = await readPreview(secondPost)
  assert.equal(today.turns, 0)
  assert.equal(today.previous?.status, 'defused')
  assert.deepEqual(today.previous?.finisher, receipt.move)
  assert.deepEqual(
    await (await commit(receipt.move.name, finalDial)).json(),
    receipt,
  )
})

test('a commit from a stale preview is rejected without spending the turn', async () => {
  await install()
  const seen = await readCircuit('carol')
  const dial = shortestDial(seen.state)
  assert.equal((await commit('alice', dial)).status, 200)
  const stale = await write(Endpoint.Turn, 'carol', {
    dial,
    version: seen.version,
  })
  assert.equal(stale.status, 409)
  const fresh = await readCircuit('carol')
  assert.equal(fresh.receipt, null)
  assert.equal(fresh.turns, 1)
  const retried = await write(Endpoint.Turn, 'carol', {
    dial: shortestDial(fresh.state),
    version: fresh.version,
  })
  assert.equal(retried.status, 200)
  assert.equal((await readCircuit()).turns, 2)
})

test('midnight freezes an unsolved circuit at its closest distance and resets turn eligibility', async () => {
  await install()
  const dial = shortestDial(circuit.initialState)
  const improved: Receipt = await (await commit('alice', dial)).json()
  const farther = circuit.links.findIndex(
    links =>
      distanceAt(distances, turn(improved.state, links)) > improved.move.after,
  )
  assert.ok(farther >= 0)
  const setback: Receipt = await (await commit('bob', farther)).json()
  assert.ok(!setback.move.bestStep)
  midnight()
  assert.equal((await commit('late')).status, 409)
  assert.equal((await request(Endpoint.Daily, {method: 'POST'})).status, 200)
  const closed = await readCircuit()
  assert.equal(closed.status, 'expired')
  assert.equal(closed.distance, setback.move.after)
  assert.equal(closed.closest, improved.move.after)
  assert.equal(closed.version, 3)
  assert.equal(
    JSON.parse(getValue(dayKey(date, 'board')) ?? '{}').status,
    'expired',
  )
  const {previous, turns} = await readPreview(secondPost)
  assert.equal(turns, 0)
  assert.equal(previous?.status, 'expired')
  assert.equal(previous?.closest, improved.move.after)
  assert.equal(previous?.finisher, null)
  const next: Receipt = await (await commit('alice', 0, secondPost)).json()
  assert.equal(next.move.id, 1)
  assert.equal(next.streak, 2)
  mock.timers.setTime(Date.parse('2026-12-10'))
  await install()
  const skipped: Receipt = await (await commit('alice', 0, 't3_post3')).json()
  assert.equal(skipped.streak, 1)
})

test('players may leave one short hint and each viewer can upvote it once', async () => {
  await install()
  const hint = (user: string, text: unknown) =>
    write(Endpoint.Hint, user, {text})
  assert.equal((await hint('alice', 'Try another dial.')).status, 403)
  assert.equal((await commit('alice')).status, 200)
  assert.equal((await commit('bob')).status, 200)
  for (const input of [' ', 'a'.repeat(81), 'a\nb', 42])
    assert.equal((await hint('alice', input)).status, 400)
  const text = '⚡'.repeat(80)
  assert.equal((await hint('alice', ` ${text} `)).status, 200)
  assert.equal((await hint('alice', text)).status, 200)
  assert.equal((await hint('alice', 'Different hint')).status, 409)
  assert.equal((await hint('bob', '<b>Try a new dial</b>')).status, 200)

  const vote = (user: string, hintId: unknown = 't2_alice') =>
    write(Endpoint.Vote, user, {hintId})
  assert.equal((await vote('sam', 'unknown')).status, 400)
  assert.equal((await vote('sam', 't2_unknown')).status, 404)
  overlap = true
  const duplicateVotes = await Promise.all([vote('sam'), vote('sam')])
  assert.deepEqual(
    duplicateVotes.map(response => response.status),
    [200, 200],
  )
  assert.equal(conflicts, 1)
  assert.equal((await vote('bob')).status, 200)
  const community = await readCircuit('sam')
  assert.deepEqual(community.hints, [
    {id: 't2_alice', name: 'alice', text, votes: 2, voted: true},
    {
      id: 't2_bob',
      name: 'bob',
      text: '<b>Try a new dial</b>',
      votes: 0,
      voted: false,
    },
  ])
  assert.equal(community.hasHint, false)
  assert.equal((await readCircuit('alice')).hasHint, true)
  midnight()
  assert.equal((await vote('newuser')).status, 409)
})

test('sharing posts the server receipt as the player and falls back when permission is unavailable', async () => {
  await install()
  const receipt: Receipt = await (await commit('alice')).json()
  await commit('bob')
  const share = (user?: string) => write(Endpoint.Share, user)
  assert.equal((await share()).status, 401)
  assert.deepEqual(await (await share('unplayed')).json(), {status: 'copy'})
  assert.deepEqual(await (await share('alice')).json(), {status: 'posted'})
  assert.deepEqual(comments, [
    {id: firstPost, text: shareText(date, receipt), runAs: 'USER'},
  ])
  assert.doesNotMatch(shareText(date, receipt), /dial|wire|alice/i)
  assert.deepEqual(await (await share('alice')).json(), {status: 'posted'})
  assert.equal(comments.length, 1)
  commentMode = 'app'
  assert.deepEqual(await (await share('bob')).json(), {status: 'copy'})
  assert.equal(deleted, 1)
  commentMode = 'denied'
  assert.deepEqual(await (await share('bob')).json(), {status: 'copy'})
  commentMode = 'user'
  assert.deepEqual(await (await share('bob')).json(), {status: 'posted'})
})

test('the subscribe action uses the current subreddit and can be retried', async () => {
  await install()
  assert.equal((await readCircuit()).subredditName, 'relayfuse')
  assert.equal((await write(Endpoint.Join)).status, 401)
  assert.equal(subscriptions, 0)
  failSubscription = true
  assert.deepEqual(await (await write(Endpoint.Join, 'alice')).json(), {
    joined: false,
  })
  failSubscription = false
  assert.deepEqual(await (await write(Endpoint.Join, 'alice')).json(), {
    joined: true,
  })
  assert.equal(subscriptions, 2)
})
