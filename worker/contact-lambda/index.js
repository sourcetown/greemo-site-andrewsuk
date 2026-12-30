const { SESClient, SendEmailCommand } = require('@aws-sdk/client-ses')
const { Client } = require('pg')

const ses = new SESClient({})

exports.handler = async (event) => {
  const method = (event.requestContext && event.requestContext.http && event.requestContext.http.method) || ''
  if (method === 'OPTIONS') return resp(204, null)
  if (method !== 'POST') return resp(405, { error: 'Method not allowed' })

  let raw = event.body || ''
  if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8')
  let data
  try { data = JSON.parse(raw) } catch { return resp(400, { error: 'Invalid JSON' }) }

  const payload = data.payload && typeof data.payload === 'object' ? data.payload : data
  const siteSlug = single(data.siteSlug || data.site_slug, 80) || 'andrewsuk'
  const formKey = single(data.formKey || data.form_key, 80) || 'contact'

  if (single(payload._hp, 200) || single(payload.website, 200)) return resp(200, { ok: true })

  const first = single(payload.first, 200)
  const last = single(payload.last, 200)
  const name = single(payload.name, 200) || [first, last].filter(Boolean).join(' ')
  const email = single(payload.email, 320)
  const subjectIn = single(payload.subject, 200)
  const message = text(payload.message, 5000)
  if (!name || !message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return resp(400, { error: 'Name, a valid email, and a message are required.' })
  }

  const subject = 'Andrews UK website message: ' + (subjectIn || 'Contact form') + ' from ' + name
  const body = [
    'This message was sent from the andrewsuk.com contact form.',
    '',
    'Name: ' + name,
    'Email: ' + email,
    'Subject: ' + (subjectIn || ''),
    '',
    message
  ].join('\n')

  let messageId = ''
  try {
    const out = await ses.send(new SendEmailCommand({
      Source: process.env.CONTACT_FROM,
      Destination: { ToAddresses: [process.env.CONTACT_TO] },
      ReplyToAddresses: [email],
      Message: {
        Subject: { Data: subject, Charset: 'UTF-8' },
        Body: { Text: { Data: body, Charset: 'UTF-8' } }
      }
    }))
    messageId = out.MessageId || ''
  } catch (err) {
    console.error('ses send failed', err && err.name)
    await store(siteSlug, formKey, payload, 'failed', 'Delivery failed')
    return resp(502, { error: 'Could not send your message. Please try again later.' })
  }

  await store(siteSlug, formKey, payload, 'sent', '')
  console.log('SES MessageId:', messageId)
  return resp(200, { ok: true, result: { status: 'sent' } })
}

async function store(siteSlug, formKey, payload, status, error) {
  const fields = { ...payload }
  delete fields._hp
  delete fields.website
  const db = process.env.GREEMO_DB_URL
  if (!db) {
    console.error('store skipped: no database url')
    return
  }
  const client = new Client({ connectionString: db, ssl: { rejectUnauthorized: false } })
  try {
    await client.connect()
    await client.query(
      'insert into public.form_submissions (site_slug, form_key, payload, route, status, error) values ($1, $2, $3::jsonb, $4, $5, $6)',
      [siteSlug, formKey, JSON.stringify(fields), 'service', status, error]
    )
  } catch (err) {
    console.error('store failed', err && err.message)
  } finally {
    try { await client.end() } catch {}
  }
}

function single(value, max) {
  return text(value, max).replace(/\n/g, ' ')
}
function text(value, max) {
  return typeof value === 'string' ? value.replace(/\r/g, '').trim().slice(0, max) : ''
}
function resp(statusCode, body) {
  const headers = { 'content-type': 'application/json' }
  if (statusCode === 204) return { statusCode, headers }
  return { statusCode, headers, body: JSON.stringify(body) }
}
