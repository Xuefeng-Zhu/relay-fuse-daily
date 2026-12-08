import {context, reddit, redis} from '@devvit/web/server'
import type {T3} from '@devvit/web/shared'
import {DAY_MS, dayStart, shiftDate, utcDate} from '../shared/api.ts'
import {dayKey, freezeCircuit, initialCircuit} from './db.ts'

type DailyPost = {id: T3; url: string}
type Publication = DailyPost | {pending: true}

const firstDateKey = 'rf:first-date'
const publicationKey = (date: string) => dayKey(date, 'post')

const titleFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
})

function readPublication(raw: string | undefined): Publication | null {
  return raw ? JSON.parse(raw) : null
}

export async function getDailyPost(date: string): Promise<DailyPost | null> {
  const publication = readPublication(await redis.get(publicationKey(date)))
  return publication && 'id' in publication ? publication : null
}

export async function createDailyPost(
  date = utcDate(),
): Promise<DailyPost | null> {
  await freezeCircuit(shiftDate(date, -1))
  const existing = await getDailyPost(date)
  if (existing) return existing

  // Keep the lease after a timeout so a retry can reconcile a completed Reddit submission.
  const acquired = await redis.set(dayKey(date, 'publish-lock'), '1', {
    nx: true,
    expiration: new Date(Date.now() + 45_000),
  })
  if (!acquired) return getDailyPost(date)

  const key = publicationKey(date)
  const pending = readPublication(await redis.get(key))
  if (pending && 'id' in pending) return pending
  await redis.set(firstDateKey, date, {nx: true})
  const firstDate = await redis.get(firstDateKey)
  if (!firstDate) throw new Error('Relay Fuse first date is missing.')
  const edition =
    Math.round((dayStart(date) - dayStart(firstDate)) / DAY_MS) + 1
  const title = `Relay Fuse #${edition} — ${titleFormat.format(dayStart(date)).replace(',', '')}`
  const {appSlug, subredditName} = context

  let post: DailyPost | undefined
  if (pending) {
    const recent = await reddit.getNewPosts({subredditName, limit: 100}).all()
    for (const candidate of recent) {
      if (
        candidate.title !== title ||
        candidate.authorName.toLowerCase() !== appSlug.toLowerCase()
      )
        continue
      const data = await candidate.getPostData()
      if (data?.date !== date) continue
      post = {id: candidate.id, url: candidate.url}
      break
    }
  }
  if (!post) {
    await redis.set(key, JSON.stringify({pending: true} satisfies Publication))
    const created = await reddit.submitCustomPost({
      subredditName,
      runAs: 'APP',
      entry: 'default',
      title,
      postData: {date},
      textFallback: {
        text: 'Turn one dial and pass it on. Set all six dials to zero together before midnight UTC.',
      },
    })
    post = {id: created.id, url: created.url}
  }
  await redis.mSet({
    ...initialCircuit(post.id, date),
    [key]: JSON.stringify(post),
  })
  return post
}
