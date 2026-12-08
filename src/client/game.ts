import {canRunAsUser, navigateTo, showLoginPrompt} from '@devvit/web/client'
import {
  countLabel,
  DAY_MS,
  HINT_LIMIT,
  shareText,
  signed,
  type Today,
} from '../shared/api.ts'
import {
  DIALS,
  digits,
  distanceAt,
  distanceTable,
  turn,
} from '../shared/puzzle.ts'
import {byId, element} from './dom.ts'
import {
  getCommunity,
  getNextPost,
  getToday,
  joinSubreddit,
  leaveHint,
  postResultComment,
  submitTurn,
  voteHint,
} from './fetch.ts'
import {bindSoundToggle, playSound} from './sound.ts'

const screens = ['start', 'play', 'result'] as const
const tabs = ['hints', 'history'] as const
type Screen = (typeof screens)[number]
type Tab = (typeof tabs)[number]

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const longDate = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: '2-digit',
  timeZone: 'UTC',
})
const dialButtons: HTMLButtonElement[] = []
const meterBars: HTMLElement[] = []
const enter = byId<HTMLButtonElement>('enter')
const commit = byId<HTMLButtonElement>('commit')
const hintForm = byId<HTMLFormElement>('hint-form')
const hintInput = byId<HTMLInputElement>('hint')
const saveHint = byId<HTMLButtonElement>('save-hint')
const share = byId<HTMLButtonElement>('share')
const join = byId<HTMLButtonElement>('join')
const nextCircuit = byId<HTMLButtonElement>('next-circuit')
let today: Today
let distances: Int8Array
let screen: Screen = 'start'
let selected: number | null = null
let toastTimer = 0
let writing = false
let refreshing = false
let updates = 0
let lastHintList = ''
let lastHistoryVersion = -1
let lastSecond = -1
let nextUrl: string | null = null

function toast(message: string) {
  const notice = byId('toast')
  notice.textContent = message
  notice.hidden = false
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    notice.hidden = true
  }, 3200)
}

function report(error: unknown) {
  toast(error instanceof Error ? error.message : 'Try again in a moment.')
}

function setScreen(next: Screen, focus = true) {
  screen = next
  for (const name of screens) byId(name).hidden = name !== next
  if (next !== 'start') {
    byId(`${next}-community`).append(byId('community'))
    byId('community').hidden = false
  }
  if (focus) byId(`${next}-title`).focus()
}

function renderClock() {
  const remaining = Math.max(0, today.resetAt - Date.now())
  const seconds = Math.ceil(remaining / 1000)
  if (lastSecond === seconds) return
  lastSecond = seconds
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const clock = byId<HTMLTimeElement>('clock')
  clock.textContent = [hours, minutes, seconds % 60]
    .map(value => String(value).padStart(2, '0'))
    .join(':')
  clock.dateTime = `PT${hours}H${minutes}M${seconds % 60}S`
  byId('fuse-fill').style.width =
    `${Math.min(100, (remaining / DAY_MS) * 100)}%`
  byId('fuse-label').textContent = seconds ? 'UTC RESET' : 'UTC RELAY CLOSED'
  if (!seconds) {
    renderCurrent()
    void refresh()
  }
}

function isCurrent() {
  return Date.now() < today.resetAt
}

function circuitStatus() {
  return !isCurrent() && today.status === 'armed' ? 'expired' : today.status
}

function renderStart() {
  byId('start-crew').textContent = String(today.turns)
  byId('start-streak').textContent = String(today.streak)
  byId('schematic-nodes').replaceChildren(
    ...digits(today.state).map((value, index) => {
      const node = element('span', 'schematic-node', DIALS[index])
      node.dataset.phase = String(value)
      return node
    }),
  )
  const status = circuitStatus()
  byId('schematic-status').textContent = {
    armed: 'ARMED',
    defused: 'DEFUSED',
    expired: 'BURNED OUT',
  }[status]
  byId('schematic-status').parentElement?.setAttribute('data-status', status)
  setButtonLabel(
    enter,
    today.signedIn && status === 'armed'
      ? 'Open the panel'
      : 'Watch the circuit',
  )
  const cold = byId('cold-start')
  cold.hidden = today.turns > 2 || status !== 'armed'
  cold.textContent =
    today.turns === 0
      ? 'Be the first to cut in.'
      : 'Be one of the first to cut in.'
}
function drawSubtitle() {
  const canvas = byId<HTMLCanvasElement>('subtitle')
  const scale = devicePixelRatio || 1
  canvas.width = 74 * scale
  canvas.height = 17 * scale
  const pen = canvas.getContext('2d')
  if (!pen) return
  // Draw the title lettering so the wordmark also works without a CJK font.
  const hand = ['M1 5H6', 'M4 1.7V13.3Q4 15 2 14.5', 'M1 10L6 8']
  const glyphs = [
    [
      ...hand,
      'M15.6 2L8.2 4V9.5L6.4 14.5',
      'M8.2 7H16',
      'M12 7V15',
      'M12.8 9.3L16 11.4',
    ],
    [
      'M1 2.5H5.8V6H2L1.5 9H5.8L5.3 13Q5 15 2.5 14.5',
      'M8.4 2L9.4 3.6M14.4 1.8L13.2 3.6',
      'M7.6 4.5H15.4V9H7.6ZM7.6 6.8H15.4',
      'M7 11.7H16M11.5 4.5V15',
    ],
    [
      ...hand,
      'M11 1.5L12 3.3M7.6 4.3H15.5',
      'M9 5.4L10 7M14 5.3L13 7M7 8H16',
      'M11 8L9 11.5L15.4 14.8M7 10.4H16',
      'M13.7 10.5Q13 14 7.6 15',
    ],
    ['M2 5.5H14Q14 12 13 14Q12.5 15 9.5 14.2', 'M8.5 1.8Q8.5 11.7 2 14.8'],
  ]
  pen.scale(scale, scale)
  pen.strokeStyle = getComputedStyle(canvas).color
  pen.lineWidth = 1.14
  pen.lineCap = 'round'
  pen.lineJoin = 'round'
  for (const glyph of glyphs) {
    for (const stroke of glyph) pen.stroke(new Path2D(stroke))
    pen.translate(19, 0)
  }
}

function preparePanel() {
  for (const [index, name] of DIALS.entries()) {
    const button = element('button', 'dial')
    const knob = element('span', 'knob')
    knob.append(element('strong'))
    button.type = 'button'
    button.append(
      element('span', 'dial-label', name),
      element('i', 'dial-lamp'),
      knob,
    )
    button.addEventListener('click', () => {
      if (writing || circuitStatus() !== 'armed') return
      selected = selected === index ? null : index
      playSound('switch')
      renderSelection()
    })
    dialButtons.push(button)
    byId('dials').append(button)
  }
  for (let index = 0; index < 12; index += 1) {
    const bar = element('i')
    meterBars.push(bar)
    byId('meter-bars').append(bar)
  }
}

function renderPanel(state: number, distance: number) {
  for (const [index, value] of digits(state).entries()) {
    const button = dialButtons[index]
    if (!button) continue
    button.dataset.phase = String(value)
    const number = button.querySelector('strong')
    if (number) number.textContent = String(value)
    const links = today.links[index]?.map(dial => DIALS[dial]).join(', ')
    button.setAttribute(
      'aria-label',
      `Dial ${DIALS[index]}, position ${value}. Advances ${links}.`,
    )
  }
  byId('distance').textContent = String(distance)
  for (const [index, bar] of meterBars.entries())
    bar.classList.toggle('lit', index < distance)
}

function renderSelection() {
  const status = circuitStatus()
  const affected =
    selected === null || status !== 'armed' ? undefined : today.links[selected]
  const note = byId('dial-note')
  let state = today.state
  let distance = today.distance
  if (affected) {
    state = turn(state, affected)
    distance = distanceAt(distances, state)
    note.replaceChildren(
      element(
        'b',
        '',
        `Preview ${DIALS[selected ?? 0]} · ${today.distance} → ${distance}`,
      ),
      ` · Advances ${affected.map(index => DIALS[index]).join(' · ')}.`,
    )
  } else {
    note.textContent =
      status === 'defused'
        ? `Key move by u/${today.finisher?.name}.`
        : status === 'expired'
          ? `Closest: ${countLabel(today.closest, 'move')} to defuse.`
          : 'Tap a dial to preview. Linked dials advance 0 → 1 → 2 → 0.'
  }
  byId('play-title').textContent = affected
    ? 'Moves to defuse · preview'
    : 'Moves to defuse'
  byId('board-label').textContent =
    status === 'armed'
      ? 'SELECT A DIAL'
      : status === 'defused'
        ? 'CIRCUIT DEFUSED'
        : 'FUSE BURNED OUT'
  const delta = distance - today.distance
  byId('meter').dataset.effect =
    delta < 0 ? 'closer' : delta > 0 ? 'farther' : ''
  renderPanel(state, distance)
  for (const [index, button] of dialButtons.entries()) {
    button.classList.toggle('linked', Boolean(affected?.includes(index)))
    button.setAttribute(
      'aria-pressed',
      String(Boolean(affected) && index === selected),
    )
    button.disabled = writing || status !== 'armed'
  }
  const label =
    status === 'defused'
      ? 'Circuit defused'
      : status === 'expired'
        ? 'Fuse burned out'
        : !today.signedIn
          ? 'Log in to play'
          : writing
            ? 'Turning…'
            : selected === null
              ? 'Choose a dial'
              : `Use my turn on ${DIALS[selected]}`
  setButtonLabel(commit, label)
  commit.disabled =
    writing || status !== 'armed' || (today.signedIn && selected === null)
}

function setButtonLabel(button: HTMLButtonElement, text: string) {
  const label = button.firstChild
  if (label) label.nodeValue = `${text} `
}

function restartAnimation(node: HTMLElement, animation: string) {
  node.classList.remove(animation)
  void node.offsetWidth
  node.classList.add(animation)
}

function selectTab(tab: Tab, focus = false) {
  for (const name of tabs) {
    const button = byId(`${name}-tab`)
    const active = tab === name
    button.setAttribute('aria-selected', String(active))
    button.tabIndex = active ? 0 : -1
    byId(`${name}-panel`).hidden = !active
    if (active && focus) button.focus()
  }
}

function renderHints() {
  const hints = today.hints
  const current = isCurrent()
  const signature = JSON.stringify([hints, current, today.signedIn])
  if (lastHintList === signature) return
  lastHintList = signature
  byId('hint-count').textContent = String(hints.length)
  const list = byId('hints')
  if (!hints.length) {
    list.replaceChildren(
      element(
        'li',
        'community-empty',
        'No hints yet. Leave one after your turn.',
      ),
    )
    return
  }
  list.replaceChildren(
    ...hints.map(hint => {
      const item = element('li', 'hint-row')
      const meta = element('div', 'hint-meta')
      const vote = element('button', 'hint-vote', `▲ ${hint.votes}`)
      vote.type = 'button'
      vote.disabled = !current || hint.voted
      vote.setAttribute('aria-pressed', String(hint.voted))
      vote.setAttribute(
        'aria-label',
        `${hint.voted ? 'Upvoted' : 'Upvote'} u/${hint.name}’s hint · ${countLabel(hint.votes, 'vote')}`,
      )
      vote.addEventListener('click', () => {
        if (!today.signedIn) {
          showLoginPrompt()
          return
        }
        void writeCommunity(async () => {
          await voteHint(hint.id)
          const voted = today.hints.find(entry => entry.id === hint.id)
          if (voted && !voted.voted) {
            voted.voted = true
            voted.votes += 1
          }
          renderHints()
        })
      })
      meta.append(element('span', '', `u/${hint.name}`), vote)
      item.append(meta, element('p', '', hint.text))
      return item
    }),
  )
}

function renderHistory() {
  if (lastHistoryVersion === today.version) return
  lastHistoryVersion = today.version
  byId('move-count').textContent = String(today.turns)
  const list = byId('history')
  if (!today.history.length) {
    list.replaceChildren(
      element('li', 'community-empty', 'No turns yet. Be the first to cut in.'),
    )
    return
  }
  list.replaceChildren(
    ...Array.from(today.history)
      .reverse()
      .map(move => {
        const final = today.finisher?.id === move.id
        const item = element('li', 'history-row')
        item.classList.toggle('closer', move.effect < 0)
        item.classList.toggle('finisher', final)
        const tag = final ? 'KEY MOVE' : move.bestStep ? 'BEST STEP' : ''
        const effect = element('span', 'history-effect', signed(move.effect))
        effect.setAttribute(
          'aria-label',
          move.effect === 0
            ? 'Distance held steady'
            : `${countLabel(Math.abs(move.effect), 'move')} ${move.effect < 0 ? 'closer' : 'farther'}`,
        )
        const name = `u/${move.name} · ${DIALS[move.dial]}`
        const nameNode = element('span', 'history-name', name)
        nameNode.title = name
        item.append(
          element('span', 'history-index', `#${move.id}`),
          nameNode,
          element('span', 'history-tag', tag),
          effect,
        )
        return item
      }),
  )
}

function setResultDistance() {
  const statusNode = byId('result-status')
  const prior = statusNode.textContent
  const status = circuitStatus()
  statusNode.textContent = {
    armed: `Armed · ${countLabel(today.distance, 'move')} left`,
    defused: 'Defused',
    expired: 'Fuse burned out',
  }[status]
  statusNode.dataset.status = status
  if (prior && prior !== statusNode.textContent)
    restartAnimation(statusNode, 'pulse')
}

function renderResult() {
  const receipt = today.receipt
  if (!receipt) return
  const {move, streak} = receipt
  const winner = move.after === 0
  const closer = move.effect < 0
  const card = byId('result-card')
  card.classList.toggle('winner', winner)
  card.classList.toggle('closer', closer)
  byId('result-kicker').textContent = winner
    ? 'KEY MOVE'
    : `YOUR TURN · #${move.id}`
  byId('result-title').textContent = winner
    ? 'You cut the last wire'
    : closer
      ? 'Closer to zero'
      : move.effect > 0
        ? 'A step back'
        : 'Held steady'
  byId('effect').textContent = signed(move.effect)
  byId('move-detail').textContent =
    `Dial ${DIALS[move.dial]} took us from ${move.before} to ${move.after}.`
  byId('result-streak').textContent = countLabel(streak, 'day')
  byId('result-turns').textContent = String(today.turns)
  setResultDistance()

  const credit = byId('key-credit')
  if (today.finisher) {
    credit.replaceChildren(
      'Key move by ',
      element('b', '', winner ? 'you' : `u/${today.finisher.name}`),
      '.',
    )
  } else {
    const update =
      circuitStatus() === 'expired'
        ? `Closest: ${countLabel(today.closest, 'move')} to defuse.`
        : 'Key move still open.'
    credit.textContent =
      update + (move.bestStep ? ' Your turn tied for best progress.' : '')
  }
  hintForm.hidden = !isCurrent() || today.hasHint
}

function showResult(focus = true) {
  renderResult()
  renderHints()
  renderHistory()
  selectTab('history')
  setScreen('result', focus)
}

function renderCurrent() {
  switch (screen) {
    case 'start':
      renderStart()
      break
    case 'play':
      renderSelection()
      renderHints()
      renderHistory()
      break
    case 'result':
      renderResult()
      renderHints()
      renderHistory()
      break
  }
}

async function refresh() {
  if (
    !today ||
    writing ||
    refreshing ||
    document.hidden ||
    (!isCurrent() && nextUrl)
  )
    return
  const generation = updates
  refreshing = true
  try {
    const next = await getCommunity()
    if (generation !== updates) return
    today = next
    if (today.receipt && screen !== 'result') showResult(false)
    else renderCurrent()
    if (!isCurrent()) {
      const {url} = await getNextPost()
      nextUrl = url
      nextCircuit.hidden = !url
    }
  } catch {
    // Keep the last visible snapshot while the circuit reconnects.
  } finally {
    refreshing = false
  }
}

async function writeCommunity(action: () => Promise<void>) {
  if (writing) return
  writing = true
  updates += 1
  try {
    await action()
  } catch (error) {
    report(error)
  } finally {
    writing = false
    void refresh()
  }
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    toast('Copied. Paste it into the comments.')
  } catch {
    const field = byId<HTMLTextAreaElement>('share-copy')
    field.value = value
    field.hidden = false
    field.focus()
    field.select()
    if (document.execCommand?.('copy')) {
      field.hidden = true
      toast('Copied. Paste it into the comments.')
    } else {
      toast('Select and copy your result.')
    }
  }
}

for (const tab of tabs) {
  const button = byId(`${tab}-tab`)
  button.addEventListener('click', () => selectTab(tab))
  button.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next =
      event.key === 'Home'
        ? 'hints'
        : event.key === 'End'
          ? 'history'
          : tab === 'hints'
            ? 'history'
            : 'hints'
    selectTab(next, true)
  })
}

enter.addEventListener('click', () => {
  playSound('switch')
  if (today.receipt) {
    showResult()
    return
  }
  renderSelection()
  renderHints()
  renderHistory()
  setScreen('play')
  void refresh()
})

commit.addEventListener('click', () => {
  if (writing || circuitStatus() !== 'armed') return
  if (!today.signedIn) {
    showLoginPrompt()
    return
  }
  const dial = selected
  if (dial === null) return
  void writeCommunity(async () => {
    renderSelection()
    playSound('commit')
    try {
      let receipt: Awaited<ReturnType<typeof submitTurn>>
      try {
        receipt = await submitTurn(dial, today.version)
      } catch (error) {
        // A stale preview keeps the turn; drop the old preview so the next
        // refresh shows the new board before the player chooses again.
        selected = null
        throw error
      }
      const {move} = receipt
      today.receipt = receipt
      if (move.id > today.turns) {
        today.state = receipt.state
        today.turns = move.id
        today.distance = move.after
        today.closest = Math.min(today.closest, move.after)
        today.history.push(move)
        lastHistoryVersion = -1
        if (move.after === 0) {
          today.status = 'defused'
          today.finisher = move
        }
      }
      renderPanel(receipt.state, move.after)
      byId('meter').dataset.effect =
        move.effect < 0 ? 'closer' : move.effect > 0 ? 'farther' : ''
      byId('play-title').textContent = 'Moves to defuse'
      for (const index of today.links[move.dial] ?? []) {
        const button = dialButtons[index]
        if (button) restartAnimation(button, 'firing')
      }
      restartAnimation(byId('distance'), 'pulse')
      playSound(
        move.after === 0 ? 'defused' : move.effect < 0 ? 'closer' : 'farther',
      )
      if (!reducedMotion.matches)
        await new Promise(resolve => setTimeout(resolve, 400))
      showResult()
    } finally {
      // Restore controls immediately when a request fails.
      if (screen === 'play') {
        writing = false
        renderSelection()
      }
    }
  })
})

hintForm.addEventListener('submit', event => {
  event.preventDefault()
  if (writing || !hintInput.value.trim()) return
  if (Array.from(hintInput.value.trim()).length > HINT_LIMIT) {
    toast(`Keep your hint to ${HINT_LIMIT} characters.`)
    return
  }
  saveHint.disabled = true
  void writeCommunity(async () => {
    try {
      await leaveHint(hintInput.value)
      today.hasHint = true
      hintInput.value = ''
      renderResult()
      selectTab('hints', true)
      byId('hints-panel').scrollTop = 0
      toast('Hint posted.')
    } finally {
      saveHint.disabled = false
    }
  })
})

share.addEventListener('click', event => {
  const receipt = today.receipt
  if (!receipt || share.disabled) return
  share.disabled = true
  void (async () => {
    try {
      const allowed = await canRunAsUser(event).catch(() => false)
      const result = allowed
        ? await postResultComment().catch(() => ({status: 'copy'}))
        : {status: 'copy'}
      if (result.status === 'posted') {
        setButtonLabel(share, 'Posted to comments')
        toast('Posted to comments.')
      } else if (result.status === 'pending') {
        toast('Your comment is being posted. Check again in a moment.')
      } else {
        await copyText(shareText(today.date, receipt))
      }
    } catch (error) {
      report(error)
    } finally {
      share.disabled = false
    }
  })()
})

join.addEventListener('click', event => {
  if (join.disabled) return
  join.disabled = true
  void (async () => {
    try {
      if (!(await canRunAsUser(event))) return
      const {joined} = await joinSubreddit()
      if (!joined) throw new Error('Couldn’t join. Try again in a moment.')
      join.hidden = true
      toast(`Joined r/${today.subredditName}.`)
    } catch (error) {
      report(error)
    } finally {
      join.disabled = false
    }
  })()
})

nextCircuit.addEventListener('click', () => {
  if (nextUrl) navigateTo(nextUrl)
})

async function start() {
  try {
    today = await getToday()
    distances = distanceTable(today.links)
    const date = byId<HTMLTimeElement>('date')
    date.dateTime = today.date
    date.textContent = `${longDate.format(new Date(today.date))} · UTC`
    byId('join-label').textContent = `Join r/${today.subredditName}`
    join.hidden = !today.signedIn || !today.subredditName
    preparePanel()
    drawSubtitle()
    bindSoundToggle(byId<HTMLButtonElement>('sound'))
    byId('loading').hidden = true
    if (today.receipt) showResult(false)
    else {
      renderStart()
      setScreen('start', false)
    }
    renderClock()
    window.setInterval(renderClock, 1000)
    window.setInterval(() => void refresh(), 8000)
    window.addEventListener('focus', () => void refresh())
    document.addEventListener('visibilitychange', () => void refresh())
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Try again in a moment.'
    byId('loading').textContent = `Could not read the circuit. ${message}`
  }
}

void start()
