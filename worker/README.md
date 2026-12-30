# andrewsuk-site worker (code only, not deployed)

Serves andrewsuk.com / www.andrewsuk.com from s3://greemo-andrewsuk, redirects old WordPress URLs,
and handles POST /api/contact: Turnstile siteverify (success, action "contact", hostname in
TURNSTILE_HOSTNAMES, fails closed), then sends the message to CONTACT_TO through Amazon SES,
the same service the AUK Studios contact Lambda uses.

Not deployed. Going live needs Dev's approval:
- create the worker andrewsuk-site and routes andrewsuk.com/* and www.andrewsuk.com/*
- create a Turnstile widget for andrewsuk.com and put its site key in data/company.json turnstileSiteKey
- secrets: TURNSTILE_SECRET, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY (SES send-only)

Local test: node test.mjs
Local dev: copy .dev.vars with a Turnstile test secret, add MAIL_TRANSPORT = "mock" to [vars], then wrangler dev --local
