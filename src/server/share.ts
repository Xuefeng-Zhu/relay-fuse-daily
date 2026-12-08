import {context, reddit, redis} from '@devvit/web/server'
import type {T3} from '@devvit/web/shared'
import {type ShareResponse, shareText} from '../shared/api.ts'
import {getReceipt, shareKey} from './db.ts'

export async function postReceipt(
  postId: T3,
  date: string,
  userId: string,
): Promise<ShareResponse> {
  const receipt = await getReceipt(date, userId)
  if (!receipt) return {status: 'copy'}
  const key = shareKey(date, userId)
  const claimed = await redis.set(key, 'posting', {
    nx: true,
    expiration: new Date(Date.now() + 45_000),
  })
  if (!claimed)
    return {status: (await redis.get(key)) === 'posted' ? 'posted' : 'pending'}

  let posted = false
  try {
    const comment = await reddit.submitComment({
      id: postId,
      text: shareText(date, receipt),
      runAs: 'USER',
    })
    const matches = comment.authorId
      ? comment.authorId === userId
      : Boolean(
          context.username &&
            comment.authorName.toLowerCase() === context.username.toLowerCase(),
        )
    if (!matches) {
      // Reddit can fall back to the app account in unapproved builds.
      await comment.delete()
      return {status: 'copy'}
    }
    posted = true
    await redis.set(key, 'posted')
    return {status: 'posted'}
  } catch (error) {
    console.error('Could not post a Relay Fuse result', {postId, error})
    return {status: posted ? 'posted' : 'copy'}
  } finally {
    if (!posted) await redis.del(key).catch(() => {})
  }
}
