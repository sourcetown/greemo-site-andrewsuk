/**
 * andrewsuk-site: serves andrewsuk.com and www.andrewsuk.com from the greemo-andrewsuk S3 bucket,
 * redirects old WordPress URLs, and handles the contact form at POST /api/contact.
 *
 * Static serving follows the greemo-sites worker: /about/ -> 301 /about, pages read <path>/index.html,
 * unknown pages get 404.html with status 404 when the build ships one, else the SPA index.html.
 *
 * Contact form: the browser sends the Turnstile token; the worker checks it with Cloudflare siteverify
 * (success, action "contact", hostname in TURNSTILE_HOSTNAMES) and fails closed. Delivery uses Amazon SES,
 * the same service the AUK Studios contact Lambda uses, from CONTACT_FROM to CONTACT_TO.
 *
 * Bindings / vars:
 *   ORIGIN               https://greemo-andrewsuk.s3.eu-west-2.amazonaws.com
 *   TURNSTILE_HOSTNAMES  andrewsuk.com,www.andrewsuk.com
 *   CONTACT_TO           info@andrewsuk.com
 *   CONTACT_FROM         verified SES sender, e.g. "Andrews UK website <notify@andrewsuk.com>"
 *   SES_REGION           eu-west-2
 * Secrets:
 *   TURNSTILE_SECRET, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY (SES send-only key)
 */

const REDIRECTS = {
  '/about-us': '/about',
  '/contact-us': '/contact',
  '/auk-imprints': '/imprints',
  '/books': '/services/books',
  '/audio-distribution': '/services/audio',
  '/audio-distribution/audio-books': '/services/audio',
  '/audio-distribution/audio-drama': '/services/audio',
  '/audio-distribution/music': '/services/audio',
  '/video-distribution': '/services/video',
  '/games-distribution': '/services/games',
  '/merchandise': '/services/merchandise',
  '/magazines': '/services',
  '/additional-services-2': '/services',
  '/other': '/services',
  '/brands': '/publishers#partners',
  '/my-account': 'https://reports.andrewsuk.com/',
  // Linked from the old Laravel reports app; already 404 on the old WordPress site.
  '/authors': '/publishers',
  '/our-books': '/services/books',
  '/print-on-demand': '/services/books',
  // WordPress leftovers.
  '/home': '/',
  '/feed': '/',
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/api/contact') return handleContact(request, env)
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
    }

    // www -> apex, keeping path and query.
    if (url.hostname.toLowerCase() === 'www.andrewsuk.com') {
      const target = new URL(url.toString())
      target.hostname = 'andrewsuk.com'
      return Response.redirect(target.toString(), 301)
    }

    let pathname = url.pathname
    const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
    const redirect = REDIRECTS[trimmed.toLowerCase()] || feedRedirect(trimmed)
    if (redirect) {
      const location = redirect.startsWith('http') ? redirect : redirect + url.search
      return new Response(null, { status: 301, headers: { location, 'cache-control': 'public, max-age=3600' } })
    }
    if (trimmed !== pathname) {
      return new Response(null, { status: 301, headers: { location: trimmed + url.search } })
    }
    return serveStatic(request, env, pathname)
  },
}

function feedRedirect(pathname) {
  // /feed/, /comments/feed/, /<page>/feed/ from WordPress.
  return /(^|\/)feed$/.test(pathname) ? '/' : null
}

async function serveStatic(request, env, pathname) {
  const origin = String(env.ORIGIN || 'https://greemo-andrewsuk.s3.eu-west-2.amazonaws.com').replace(/\/+$/, '')
  const leaf = pathname.split('/').pop() || ''
  const isPage = !leaf.includes('.')
  const key = pathname === '/' ? '/index.html' : isPage ? pathname + '/index.html' : pathname
  let response = await fetch(origin + key, { method: request.method })
  const missing = (res) => res.status === 404 || res.status === 403
  if (missing(response) && isPage && pathname !== '/') {
    response = await fetch(origin + pathname, { method: request.method })
  }
  if (missing(response)) {
    if (!isPage) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    const notFound = await fetch(origin + '/404.html', { method: 'GET' })
    if (notFound.ok) {
      return new Response(request.method === 'HEAD' ? null : notFound.body, {
        status: 404,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
      })
    }
    response = await fetch(origin + '/index.html', { method: request.method })
  }
  if (missing(response)) return new Response('Not found', { status: 404 })
  const headers = new Headers(response.headers)
  headers.delete('x-amz-id-2')
  headers.delete('x-amz-request-id')
  return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers })
}

// ---------- contact form ----------

const LIMITS = { name: 200, email: 320, subject: 200, message: 5000 }

async function handleContact(request, env) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const length = Number(request.headers.get('content-length') || 0)
  if (length > 20000) return json({ error: 'Message too large' }, 413)

  let data
  try {
    const type = request.headers.get('content-type') || ''
    if (type.includes('application/json')) data = await request.json()
    else {
      const form = await request.formData()
      data = Object.fromEntries(form.entries())
    }
  } catch {
    return json({ error: 'Invalid request' }, 400)
  }
  if (!data || typeof data !== 'object') return json({ error: 'Invalid request' }, 400)

  // Honeypot: bots fill it, people never see it. Pretend it worked.
  if (clean(data._hp, 200)) return json({ ok: true }, 200)

  const name = clean(data.name, LIMITS.name)
  const email = clean(data.email, LIMITS.email)
  const subject = clean(data.subject, LIMITS.subject)
  const message = cleanText(data.message, LIMITS.message)
  if (!name || !message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: 'Name, a valid email and a message are required.' }, 400)
  }

  const token = clean(data.turnstileToken || data['cf-turnstile-response'], 2048)
  const verified = await verifyTurnstile(token, request, env)
  if (!verified.ok) {
    console.warn('turnstile rejected', verified.reason)
    return json({ error: 'Verification failed. Please try again.' }, 403)
  }

  try {
    await sendContactEmail(env, { name, email, subject, message })
  } catch (err) {
    console.error('contact send failed', err && err.message)
    return json({ error: 'Could not send your message. Please email us directly.' }, 502)
  }
  return json({ ok: true }, 200)
}

async function verifyTurnstile(token, request, env) {
  const secret = String(env.TURNSTILE_SECRET || '').trim()
  const allowed = String(env.TURNSTILE_HOSTNAMES || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
  if (!secret || !allowed.length) return { ok: false, reason: 'not configured' }
  if (!token) return { ok: false, reason: 'missing token' }

  let result
  try {
    const body = new FormData()
    body.append('secret', secret)
    body.append('response', token)
    const ip = request.headers.get('CF-Connecting-IP')
    if (ip) body.append('remoteip', ip)
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body })
    if (!res.ok) return { ok: false, reason: 'siteverify http ' + res.status }
    result = await res.json()
  } catch {
    return { ok: false, reason: 'siteverify unreachable' }
  }
  if (!result || result.success !== true) return { ok: false, reason: 'unsuccessful' }
  if (result.action !== 'contact') return { ok: false, reason: 'wrong action' }
  if (!allowed.includes(String(result.hostname || '').toLowerCase())) return { ok: false, reason: 'wrong hostname' }
  return { ok: true }
}

async function sendContactEmail(env, { name, email, subject, message }) {
  if (env.MAIL_TRANSPORT === 'mock') {
    // Local testing only: record the message instead of sending it.
    const record = { to: env.CONTACT_TO, from: env.CONTACT_FROM, replyTo: email, subject, message }
    if (env.MOCK_MAILBOX && typeof env.MOCK_MAILBOX.push === 'function') env.MOCK_MAILBOX.push(record)
    console.log('mock mail', JSON.stringify(record))
    return
  }
  if (env.CONTACT_LAMBDA_URL) {
    const res = await fetch(String(env.CONTACT_LAMBDA_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ siteSlug: 'andrewsuk', formKey: 'contact', payload: { name, email, subject, message } }),
    })
    if (!res.ok) throw new Error('contact lambda returned ' + res.status)
    return
  }
  const region = String(env.SES_REGION || 'eu-west-2')
  const to = String(env.CONTACT_TO || '').trim()
  const from = String(env.CONTACT_FROM || '').trim()
  if (!to || !from || !env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new Error('mail not configured')

  const payload = JSON.stringify({
    FromEmailAddress: from,
    Destination: { ToAddresses: [to] },
    ReplyToAddresses: [email],
    Content: {
      Simple: {
        Subject: { Data: 'Andrews UK website message: ' + (subject || 'Contact form') + ' from ' + name, Charset: 'UTF-8' },
        Body: {
          Text: {
            Data: [
              'This message was sent from the andrewsuk.com contact form.',
              '',
              'Name: ' + name,
              'Email: ' + email,
              'Subject: ' + (subject || ''),
              '',
              message,
            ].join('\n'),
            Charset: 'UTF-8',
          },
        },
      },
    },
  })
  const host = 'email.' + region + '.amazonaws.com'
  const path = '/v2/email/outbound-emails'
  const headers = await signAwsV4({
    method: 'POST',
    host,
    path,
    region,
    service: 'ses',
    body: payload,
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    sessionToken: env.AWS_SESSION_TOKEN,
  })
  const res = await fetch('https://' + host + path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: payload })
  if (!res.ok) throw new Error('SES returned ' + res.status)
}

// ---------- AWS SigV4 ----------

async function signAwsV4({ method, host, path, region, service, body, accessKeyId, secretAccessKey, sessionToken }) {
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = await sha256Hex(body)
  const headers = { host, 'x-amz-date': amzDate }
  if (sessionToken) headers['x-amz-security-token'] = sessionToken
  const signedHeaders = Object.keys(headers).sort()
  const canonicalHeaders = signedHeaders.map((h) => h + ':' + headers[h] + '\n').join('')
  const canonicalRequest = [method, path, '', canonicalHeaders, signedHeaders.join(';'), payloadHash].join('\n')
  const scope = [dateStamp, region, service, 'aws4_request'].join('/')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n')
  let key = await hmac('AWS4' + secretAccessKey, dateStamp)
  key = await hmac(key, region)
  key = await hmac(key, service)
  key = await hmac(key, 'aws4_request')
  const signature = hex(await hmac(key, stringToSign))
  const out = {
    'x-amz-date': amzDate,
    authorization: 'AWS4-HMAC-SHA256 Credential=' + accessKeyId + '/' + scope + ', SignedHeaders=' + signedHeaders.join(';') + ', Signature=' + signature,
  }
  if (sessionToken) out['x-amz-security-token'] = sessionToken
  return out
}

const enc = new TextEncoder()
async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)))
}
async function hmac(key, text) {
  const rawKey = typeof key === 'string' ? enc.encode(key) : key
  const cryptoKey = await crypto.subtle.importKey('raw', rawKey, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(text)))
}
function hex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ---------- helpers ----------

function clean(value, max) {
  return typeof value === 'string' ? value.replace(/[\r\n]/g, ' ').trim().slice(0, max) : ''
}
function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/\r/g, '').trim().slice(0, max) : ''
}
function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
}
