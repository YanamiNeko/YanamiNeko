// npm ci --prefix scripts --ignore-scripts && node scripts/update-activity.cjs
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { PNG } = require('pngjs')

const image = name => path.join(__dirname, '../img', name + '.png')
const read = file => PNG.sync.read(fs.readFileSync(file))
const save = (card, name) => fs.writeFileSync(image(name), PNG.sync.write(card))
const labels = read(path.join(__dirname, 'labels.png'))
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const levels = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE']
const sky = 0x1c1c3cff

// Cropped label masks in the four rows of labels.png. All coordinates are at 2x.
function tile(x, y, width, height, baseline) {
  const ink = []
  let left = width, right = 0
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const alpha = labels.data[4 * ((y + j) * labels.width + x + i) + 3]
      if (alpha) {
        ink.push([i, j - baseline, alpha])
        left = Math.min(left, i)
        right = Math.max(right, i + 1)
      }
    }
  }
  return { ink: ink.map(([i, j, alpha]) => [i - left, j, alpha]), width: right - left }
}
function row(keys, y, step, height, baseline) {
  return Object.fromEntries(keys.map((key, i) => [key, tile(i * step, y, step, height, baseline)]))
}
const small = {
  ...row(months, 0, 60, 32, 24),
  ...row([...'0123456789,-'], 32, 20, 32, 24),
  Since: tile(240, 32, 96, 32, 24), 'As of': tile(336, 32, 96, 32, 24),
}
const heading = {
  ...row([...'0123456789,'], 64, 24, 36, 28),
  caption: tile(264, 64, 576, 36, 28),
}
const large = row([...'0123456789,'], 100, 40, 64, 52)

function rect(card, x, y, w, h, rgba = 0) {
  for (let j = y; j < y + h; j++) {
    for (let i = x; i < x + w; i++) card.data.writeUInt32BE(rgba, (j * card.width + i) * 4)
  }
}

function stamp(card, tokens, font, x, y, rgb, centered = false) {
  const gap = font === large ? 4 : 2
  const advance = token => token === ' ' ? 10 : font[token].width + gap
  if (centered) x -= Math.round((tokens.reduce((n, key) => n + advance(key), 0) - gap) / 2)
  for (const token of tokens) {
    if (token !== ' ') {
      for (const [dx, dy, alpha] of font[token].ink) {
        const p = 4 * ((y + dy) * card.width + x + dx)
        const opaque = card.data[p + 3] === 255
        for (let k = 0; k < 3; k++) {
          const value = (rgb >> (16 - k * 8)) & 255
          card.data[p + k] = opaque ? Math.round((value * alpha + card.data[p + k] * (255 - alpha)) / 255) : value
        }
        card.data[p + 3] = opaque ? 255 : alpha
      }
    }
    x += advance(token)
  }
}

function format(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid contribution count')
  return [...n.toLocaleString('en-US')]
}

function calendar({ totalContributions, weeks }) {
  const days = weeks.flatMap(w => w.contributionDays)
  const start = new Date(days[0].date)
  const offset = start.getUTCDay()
  const pitch = Math.min(24, 1272 / Math.ceil((days.length + offset) / 7))
  if (days.length < 365 || days.length > 372) throw Error('Incomplete calendar')
  const card = read(image('activity'))
  // Preserve the border, color key and weekday labels.
  rect(card, 26, 10, 898, 60, sky)
  rect(card, 76, 84, 1290, 210, sky)
  stamp(card, [...format(totalContributions), ' ', 'caption'], heading, 36, 52, 0xeeebff)
  days.forEach(({ date, contributionLevel }, i) => {
    const d = new Date(date)
    const level = levels.indexOf(contributionLevel)
    if (d - start !== i * 86400000 || level < 0) throw Error('Invalid calendar day')
    const x = 76 + Math.round(Math.floor((offset + i) / 7) * pitch)
    const color = card.data.readUInt32BE(4 * (36 * card.width + 1112 + level * 26))
    rect(card, x, 84 + d.getUTCDay() * 24, 20, 20, color)
    if (d.getUTCDate() === 1 && x < 1310) stamp(card, [months[d.getUTCMonth()]], small, x, 288, 0xc3bde1)
  })
  save(card, 'activity')
}

function dates(iso) {
  const d = new Date(iso)
  if (!Number.isFinite(d.valueOf())) throw Error('Invalid streak date')
  const month = months[d.getUTCMonth()]
  const year = String(d.getUTCFullYear())
  return { month, year, day: [month, ' ', ...String(d.getUTCDate())] }
}

function range({ length, start, end }) {
  const a = dates(start), b = dates(end)
  if (a.year !== b.year) return [a.month, ' ', ...a.year, ' ', '-', ' ', b.month, ' ', ...b.year]
  const prefix = !length ? ['As of', ' '] : start === end ? [] : [...a.day, ' ', '-', ' ']
  return [...prefix, ...b.day, ',', ' ', ...b.year]
}

async function streaks() {
  const res = await fetch('https://streak-stats.demolab.com/?user=YanamiNeko&type=json', {
    headers: { Accept: 'application/json', 'User-Agent': 'YanamiNeko-profile/1.0' },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw Error('Streak service returned ' + res.status)
  const { firstContribution, totalContributions, currentStreak, longestStreak } = await res.json()
  const first = dates(firstContribution)
  const columns = [
    [222, totalContributions, ['Since', ' ', first.month, ' ', ...first.year]],
    [636, currentStreak.length, range(currentStreak)],
    [1050, longestStreak.length, range(longestStreak)],
  ]
  for (const dark of [false, true]) {
    const name = dark ? 'streak-dark' : 'streak'
    const card = read(image(name))
    const [normal, hot, muted] = dark ? [0xc1baff, 0xffb193, 0xbcb4dc] : [0x6552a5, 0xad3f5c, 0x625679]
    for (const [x, count, date] of columns) {
      rect(card, x - 196, 72, 392, 64)
      rect(card, x - 200, 210, 400, 44)
      stamp(card, format(count), large, x, 124, x === 636 ? hot : normal, true)
      stamp(card, date, small, x, 240, muted, true)
    }
    save(card, name)
  }
}

const query = `query {
  user(login: "YanamiNeko") {
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionLevel } }
      }
    }
  }
}`
const result = execFileSync('gh', ['api', 'graphql', '-H', 'Time-Zone: UTC', '-f', 'query=' + query])
calendar(JSON.parse(result).data.user.contributionsCollection.contributionCalendar)
streaks().catch(error => console.warn('Keeping previous streaks:', error.message))
