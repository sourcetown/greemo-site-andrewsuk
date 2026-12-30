// Local test for andrewsuk-site. Runs the worker in Node with fetch stubbed:
// siteverify answers like Cloudflare's test secrets, SES is recorded and never called for real.
import worker from './andrewsuk-site.js'

const realFetch = globalThis.fetch
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
let sesCalls = []
let verifyCalls = []

// token -> siteverify answer
const TOKENS = {
  'pass-token': { success: true, action: 'contact', hostname: 'andrewsuk.com' },
  'pass-www': { success: true, action: 'contact', hostname: 'www.andrewsuk.com' },
  'fail-token': { success: false, 'error-codes': ['invalid-input-response'] },
  'wrong-action': { success: true, action: 'login', hostname: 'andrewsuk.com' },
  'wrong-host': { success: true, action: 'contact', hostname: 'evil.example' },
  'no-action': { success: true, hostname: 'andrewsuk.com' },
}

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url
  if (url === SITEVERIFY) {
    const token = init.body.get('response')
    verifyCalls.push({ token, secret: init.body.get('secret') })
    if (token === 'network-down') throw new Error('offline')
    return Response.json(TOKENS[token] || { success: false })
  }
  if (url.startsWith('https://email.')) {
    sesCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    return Response.json({ MessageId: 'test' })
  }
  if (url.startsWith('https://greemo-andrewsuk.s3.')) {
    const path = new URL(url).pathname
    if (path === '/index.html') return new Response('<html>home</html>', { headers: { 'content-type': 'text/html' } })
    if (path === '/about/index.html') return new Response('<html>about</html>', { headers: { 'content-type': 'text/html' } })
    return new Response('missing', { status: 403 })
  }
  return realFetch(input, init)
}

const baseEnv = {
  ORIGIN: 'https://greemo-andrewsuk.s3.eu-west-2.amazonaws.com',
  TURNSTILE_SECRET: 'test-secret',
  TURNSTILE_HOSTNAMES: 'andrewsuk.com,www.andrewsuk.com',
  CONTACT_TO: 'info@andrewsuk.com',
  CONTACT_FROM: 'Andrews UK website <notify@andrewsuk.com>',
  SES_REGION: 'eu-west-2',
  AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
  AWS_SECRET_ACCESS_KEY: 'test-secret-key',
}

let passed = 0, failed = 0
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log('PASS', name) } else { failed++; console.log('FAIL', name, detail) }
}

async function post(body, env = baseEnv) {
  sesCalls = []; verifyCalls = []
  const req = new Request('https://andrewsuk.com/api/contact', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return worker.fetch(req, env)
}
const good = { name: 'Test Person', email: 'visitor@example.com', subject: 'General enquiry', message: 'Hello there' }

let res = await post({ ...good, turnstileToken: 'pass-token' })
check('valid token -> 200', res.status === 200, res.status)
check('valid token -> SES called once', sesCalls.length === 1, sesCalls.length)
check('SES to info@andrewsuk.com', sesCalls[0]?.body?.Destination?.ToAddresses?.[0] === 'info@andrewsuk.com', JSON.stringify(sesCalls[0]?.body?.Destination))
check('SES reply-to visitor', sesCalls[0]?.body?.ReplyToAddresses?.[0] === 'visitor@example.com')
check('SES request signed', /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//.test(sesCalls[0]?.headers?.authorization || ''))

res = await post({ ...good, turnstileToken: 'pass-www' })
check('valid token from www hostname -> 200', res.status === 200 && sesCalls.length === 1, res.status)

res = await post({ ...good, turnstileToken: 'fail-token' })
check('invalid token -> 403', res.status === 403, res.status)
check('invalid token -> nothing sent', sesCalls.length === 0)

res = await post({ ...good })
check('missing token -> 403', res.status === 403 && sesCalls.length === 0, res.status)

res = await post({ ...good, turnstileToken: 'wrong-action' })
check('wrong action -> 403', res.status === 403 && sesCalls.length === 0, res.status)

res = await post({ ...good, turnstileToken: 'no-action' })
check('missing action -> 403', res.status === 403 && sesCalls.length === 0, res.status)

res = await post({ ...good, turnstileToken: 'wrong-host' })
check('wrong hostname -> 403', res.status === 403 && sesCalls.length === 0, res.status)

res = await post({ ...good, turnstileToken: 'network-down' })
check('siteverify unreachable -> 403 (fails closed)', res.status === 403 && sesCalls.length === 0, res.status)

res = await post({ ...good, turnstileToken: 'pass-token' }, { ...baseEnv, TURNSTILE_SECRET: '' })
check('no secret configured -> 403 (fails closed)', res.status === 403 && sesCalls.length === 0, res.status)

res = await post({ ...good, turnstileToken: 'pass-token' }, { ...baseEnv, TURNSTILE_HOSTNAMES: '' })
check('no hostnames configured -> 403 (fails closed)', res.status === 403 && sesCalls.length === 0, res.status)

res = await post({ ...good, email: 'not-an-email', turnstileToken: 'pass-token' })
check('invalid email -> 400', res.status === 400 && sesCalls.length === 0, res.status)

res = await post({ ...good, _hp: 'bot', turnstileToken: 'pass-token' })
check('honeypot filled -> 200, nothing sent', res.status === 200 && sesCalls.length === 0, res.status)

res = await worker.fetch(new Request('https://andrewsuk.com/api/contact'), baseEnv)
check('GET /api/contact -> 405', res.status === 405, res.status)

res = await post({ ...good, turnstileToken: 'pass-token' }, { ...baseEnv, CONTACT_TO: '' })
check('mail not configured -> 502', res.status === 502, res.status)

// redirects and static
async function get(path, host = 'andrewsuk.com') {
  return worker.fetch(new Request('https://' + host + path), baseEnv)
}
for (const [from, to] of [['/about-us/', '/about'], ['/contact-us/', '/contact'], ['/auk-imprints/', '/imprints'], ['/books/', '/services/books'], ['/audio-distribution/music/', '/services/audio'], ['/brands/', '/publishers#partners'], ['/my-account/', 'https://reports.andrewsuk.com/'], ['/magazines/', '/services']]) {
  const r = await get(from)
  check('redirect ' + from + ' -> ' + to, r.status === 301 && r.headers.get('location') === to, r.status + ' ' + r.headers.get('location'))
}
res = await get('/about/')
check('/about/ -> 301 /about', res.status === 301 && res.headers.get('location') === '/about', res.status + ' ' + res.headers.get('location'))
res = await get('/about')
check('/about served', res.status === 200 && (await res.text()).includes('about'), res.status)
res = await get('/about-us/', 'www.andrewsuk.com')
check('www -> apex 301', res.status === 301 && res.headers.get('location') === 'https://andrewsuk.com/about-us/', res.headers.get('location'))
res = await get('/no-such-page')
check('unknown page -> 200 SPA fallback (no 404.html in bucket)', res.status === 200, res.status)

console.log(passed + ' passed, ' + failed + ' failed')
process.exit(failed ? 1 : 0)
