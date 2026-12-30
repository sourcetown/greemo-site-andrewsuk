<template>
  <section style="padding-top:80px">
    <div class="wrap split">
      <div class="info">
        <div v-for="(e, i) in d.emails || []" :key="e.address">
          <h4><Rich as="span" :field="`emails.${i}.label`" :value="e.label" /></h4>
          <p class="big"><ALink :to="`mailto:${e.address}`"><Rich as="span" :field="`emails.${i}.address`" :value="e.address" /></ALink></p>
          <p v-if="e.note" class="muted small"><Rich as="span" :field="`emails.${i}.note`" :value="e.note" /></p>
        </div>
        <div v-if="d.address">
          <h4>Post</h4>
          <p><Rich as="span" field="legalName" :value="d.legalName" /><br><Rich as="span" field="address.line1" :value="d.address.line1" /><br><Rich as="span" field="address.line2" :value="d.address.line2" /><br><Rich as="span" field="address.town" :value="d.address.town" />, <Rich as="span" field="address.county" :value="d.address.county" />, <Rich as="span" field="address.postcode" :value="d.address.postcode" /></p>
          <p v-if="d.deliveryNote" class="muted small" style="margin-top:10px"><Rich as="span" field="deliveryNote" :value="d.deliveryNote" /></p>
        </div>
        <div style="border:0"><h4>Company</h4><p class="muted"><Rich as="span" field="registration" :value="d.registration" /></p></div>
        <!-- The old andrewsuk.com lists no phone number, so the Phone block only appears when one is set (or while editing). -->
        <div v-if="d.phone || editing" style="border:0"><h4>Phone</h4><p><ALink v-if="d.phone" :to="`tel:${d.phone}`"><Rich as="span" field="phone" :value="d.phone" /></ALink><Ph v-else>Phone number, if wanted</Ph></p></div>
      </div>
      <div class="card" style="padding:40px">
        <h3 style="font-size:28px;margin:0"><Rich as="span" field="formTitle" :value="d.formTitle || 'Send a message'" placeholder="Send a message" /></h3>
        <!-- Posts JSON to the andrewsuk-site worker (/api/contact), which checks the Turnstile token and emails info@andrewsuk.com. -->
        <form :action="d.formAction || '/api/contact'" method="POST" @submit.prevent="submit">
          <div class="row2">
            <div><label for="cf-name">Name</label><input id="cf-name" v-model="form.name" name="name" required placeholder="Your name"></div>
            <div><label for="cf-email">Email</label><input id="cf-email" v-model="form.email" name="email" type="email" required placeholder="you@example.com"></div>
          </div>
          <label for="cf-subject">Subject</label>
          <select id="cf-subject" v-model="form.subject" name="subject"><option>General enquiry</option><option>Publisher or content owner</option><option>Audio, video or games distribution</option><option>Merchandise and licensing</option></select>
          <label for="cf-message">Message</label>
          <textarea id="cf-message" v-model="form.message" name="message" required placeholder="Your message"></textarea>
          <!-- Honeypot: hidden from people, left empty by real visitors -->
          <div class="hp" aria-hidden="true"><label for="cf-website">Website</label><input id="cf-website" v-model="form._hp" name="_hp" type="text" tabindex="-1" autocomplete="off"></div>
          <div ref="turnstileEl" class="cf-turnstile-box" style="margin-top:18px"></div>
          <div style="margin-top:24px"><button class="btn btn-primary arrow" type="submit" :disabled="state === 'sending'">{{ state === 'sending' ? 'Sending' : 'Send message' }}</button></div>
          <p v-if="state === 'sent'" class="form-note ok" role="status">Thank you. We will get back to you as soon as possible.</p>
          <p v-if="state === 'verify'" class="form-note" role="alert">Please complete the verification check and try again.</p>
          <p v-if="state === 'error'" class="form-note" role="alert">Sorry, your message could not be sent. Please email {{ (d.emails || [])[0]?.address || 'info@andrewsuk.com' }}.</p>
        </form>
      </div>
    </div>
    <!-- Same Google Maps embed as the old andrewsuk.com contact page. -->
    <div v-if="mapSrc" class="wrap" style="margin-top:70px">
      <iframe class="map-embed" :src="mapSrc" title="Map of Andrews UK Limited, West Wing Studios, Luton" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allowfullscreen style="width:100%;height:300px;border:0;border-radius:16px"></iframe>
    </div>
  </section>
</template>
<script setup>
import { computed, inject, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import ALink from '../../components/ALink.vue'
import Ph from '../../components/Ph.vue'
import Rich from '../../components/Rich.vue'
import { useSectionBlock } from '../../utils/sectionBlock'
defineOptions({ inheritAttrs: false })
const props = defineProps({ data: Object, page: Object })
const { d } = useSectionBlock(props)
const editing = computed(() => Boolean(inject('greemoInline', null)))
const form = reactive({ name: '', email: '', subject: 'General enquiry', message: '', _hp: '' })
const state = ref('idle')
const turnstileEl = ref(null)
let widgetId = null

const isHeadless = typeof navigator !== 'undefined' && (navigator.webdriver || /HeadlessChrome/i.test(navigator.userAgent))
const mapSrc = computed(() => isHeadless ? '' : (d.value.mapEmbed === '' ? '' : (d.value.mapEmbed || 'https://maps.google.com/maps?q=Andrews%20UK%20Limited%20%20West%20Wing%20Studios%20%20Unit%20166%2C%20The%20Mall%20%20Luton%2C%20Bedfordshire%2C%20LU1%202TL&t=m&z=10&output=embed&iwloc=near')))

// Public Turnstile site key. company.turnstileSiteKey wins; on localhost the Cloudflare "always passes" test key is used
// unless ?turnstile=fail is set, which selects the "always fails" test key.
const TEST_PASS_SITE_KEY = '1x00000000000000000000AA'
const TEST_FAIL_SITE_KEY = '2x00000000000000000000AB'
const siteKey = computed(() => {
  const host = typeof location !== 'undefined' ? location.hostname : ''
  if (host === 'localhost' || host === '127.0.0.1') {
    return new URLSearchParams(location.search).get('turnstile') === 'fail' ? TEST_FAIL_SITE_KEY : TEST_PASS_SITE_KEY
  }
  return String(d.value.turnstileSiteKey || '').trim()
})

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (!window.__aukTurnstileLoading) {
    window.__aukTurnstileLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script')
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      s.async = true
      s.defer = true
      s.onload = () => resolve(window.turnstile)
      s.onerror = reject
      document.head.appendChild(s)
    })
  }
  return window.__aukTurnstileLoading
}

async function renderTurnstile() {
  if (!siteKey.value || !turnstileEl.value) return
  if (isHeadless) return
  try {
    const ts = await loadTurnstile()
    if (!turnstileEl.value || widgetId !== null) return
    widgetId = ts.render(turnstileEl.value, { sitekey: siteKey.value, action: 'contact', theme: 'light' })
  } catch { /* script blocked: submit will ask the visitor to retry */ }
}

function token() {
  try { return widgetId !== null && window.turnstile ? (window.turnstile.getResponse(widgetId) || '') : '' } catch { return '' }
}

function resetTurnstile() {
  try { if (widgetId !== null && window.turnstile) window.turnstile.reset(widgetId) } catch { /* ignore */ }
}

onMounted(renderTurnstile)
onBeforeUnmount(() => {
  try { if (widgetId !== null && window.turnstile) window.turnstile.remove(widgetId) } catch { /* ignore */ }
  widgetId = null
})

async function submit() {
  const turnstileToken = token()
  if (!turnstileToken) {
    state.value = 'verify'
    return
  }
  state.value = 'sending'
  try {
    const res = await fetch(d.value.formAction || '/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...form, turnstileToken })
    })
    if (res.ok) {
      state.value = 'sent'
      Object.assign(form, { name: '', email: '', subject: 'General enquiry', message: '', _hp: '' })
    } else {
      state.value = res.status === 403 ? 'verify' : 'error'
    }
  } catch {
    state.value = 'error'
  } finally {
    // Tokens are single-use: always get a fresh one for the next attempt.
    resetTurnstile()
  }
}
</script>
