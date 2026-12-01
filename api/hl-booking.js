// Calibre Studio: HighLevel booking -> OpenAI Ads Conversions API bridge.
// Replaces the Calendly bridge (calendars moved to HighLevel on 1 Dec 2026).
//
// HighLevel workflow: trigger "Customer Booked Appointment" (calendar "Call with Calibre Studio")
// -> action "Webhook" POST https://ads.calibrestudio.co/api/hl-booking
//    (append ?key=<HL_BOOKING_KEY> only if that optional env var is set in Vercel)
//
// The www booking page passes utm_term = "eid:<id>|op:<oppref>" into the HighLevel widget,
// so the contact's attribution carries the ChatGPT click id. We read it from the webhook body,
// or fetch the contact from HighLevel when the body doesn't include it.
//
// Env: OAI_PIXEL_ID, OAI_CONVERSION_KEY (or OAI_CAPI_KEY), HL_TOKEN; optional HL_BOOKING_KEY

const crypto = require('crypto');

const ENDPOINT = 'https://bzr.openai.com/v1/events';
const HL_BASE = 'https://services.leadconnectorhq.com';
const CAPI_KEY = () => process.env.OAI_CONVERSION_KEY || process.env.OAI_CAPI_KEY || '';

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const nameNorm = (s) => String(s || '').toLowerCase().replace(/[\s!-\/:-@\[-`{-~]/g, '');

function pick(obj, paths) {
  for (const p of paths) {
    const v = p.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), obj);
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

function parseTerm(term) {
  const out = { eid: null, op: null };
  if (!term) return out;
  const eid = term.match(/eid:([^|]+)/);
  const op = term.match(/op:([^|]+)/);
  if (eid) out.eid = eid[1].trim();
  if (op) out.op = op[1].trim();
  return out;
}

async function fetchContact(id) {
  const token = process.env.HL_TOKEN;
  if (!token || !id) return null;
  try {
    const r = await fetch(`${HL_BASE}/contacts/${encodeURIComponent(id)}`, {
      headers: { Authorization: 'Bearer ' + token, Version: '2021-07-28', Accept: 'application/json' },
    });
    if (!r.ok) return null;
    const j = await r.json();
    return j.contact || j;
  } catch (e) {
    return null;
  }
}

module.exports = async (req, res) => {
  const expected = process.env.HL_BOOKING_KEY || '';
  const given = (req.query && req.query.key) || '';

  if (req.method === 'GET') {
    return res.status(200).json({
      ok: true,
      service: 'calibre-hl-booking',
      env: { pixel: !!process.env.OAI_PIXEL_ID, key: !!CAPI_KEY(), hl: !!process.env.HL_TOKEN, secret: !!expected },
    });
  }
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  // Optional shared secret. When HL_BOOKING_KEY is unset, the request is trusted only if its
  // contact id resolves to a real contact in Calibre's HighLevel sub-account (checked below).
  if (expected && given !== expected) return res.status(401).json({ ok: false, error: 'bad key' });

  try {
    let body = req.body || {};
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const validateOnly = req.query && req.query.validate === '1';

    const contactId = pick(body, ['contact_id', 'contactId', 'contact.id', 'id']);
    let email = pick(body, ['email', 'contact.email']);
    let first = pick(body, ['first_name', 'firstName', 'contact.first_name', 'contact.firstName']);
    let last = pick(body, ['last_name', 'lastName', 'contact.last_name', 'contact.lastName']);
    let term = pick(body, [
      'utm_term', 'utmTerm', 'contact.attributionSource.utmTerm', 'attributionSource.utmTerm',
      'contact.lastAttributionSource.utmTerm', 'lastAttributionSource.utmTerm',
    ]);
    const apptId = pick(body, ['calendar.appointmentId', 'calendar.id', 'appointment.id', 'appointmentId']);
    let ip = '';
    let ua = '';

    const c = contactId ? await fetchContact(contactId) : null;
    if (!expected && !c) return res.status(401).json({ ok: false, error: 'unknown contact' });
    if (c) {
      // Trust HighLevel's own record over the request body.
      email = pick(c, ['email']) || email;
      first = pick(c, ['firstName']) || first;
      last = pick(c, ['lastName']) || last;
      term = term || pick(c, ['lastAttributionSource.utmTerm', 'attributionSource.utmTerm']);
      // Some HighLevel responses carry an `attributions` array instead (newest marked isLast).
      const atts = Array.isArray(c.attributions) ? [...c.attributions].sort((a, b) => (b.isLast ? 1 : 0) - (a.isLast ? 1 : 0)) : [];
      for (const a of atts) {
        term = term || pick(a, ['utmTerm', 'utm_term']);
        ip = ip || pick(a, ['ip']);
        ua = ua || pick(a, ['userAgent']);
      }
      ip = ip || pick(c, ['lastAttributionSource.ip', 'attributionSource.ip']);
      ua = ua || pick(c, ['lastAttributionSource.userAgent', 'attributionSource.userAgent']);
    }

    const { eid, op } = parseTerm(term);
    const baseId = eid || 'hl_' + (contactId || Date.now().toString(36)) + (apptId ? '_' + apptId : '');

    const user = {};
    if (email) user.emails_sha256 = [sha256(email.toLowerCase())];
    if (nameNorm(first)) user.first_names_sha256 = [sha256(nameNorm(first))];
    if (nameNorm(last)) user.last_names_sha256 = [sha256(nameNorm(last))];
    if (contactId) user.external_ids_sha256 = [sha256(contactId)];
    if (ip) user.ip_address = ip;
    if (ua) user.user_agent = ua;

    const ts = Date.now();
    const makeEvent = (type, id) => {
      const ev = {
        id,
        type,
        timestamp_ms: ts,
        source_url: 'https://www.calibrestudio.co/book',
        action_source: 'web',
        data: { type: 'customer_action' },
      };
      if (op) ev.oppref = op;
      if (Object.keys(user).length) ev.user = user;
      return ev;
    };

    const events = [makeEvent('lead_created', baseId), makeEvent('appointment_scheduled', 'appt_' + baseId)];
    const r = await fetch(`${ENDPOINT}?pid=${encodeURIComponent(process.env.OAI_PIXEL_ID || '')}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${CAPI_KEY()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ validate_only: !!validateOnly, events }),
    });
    const text = await r.text();
    return res.status(200).json({
      ok: r.ok, status: r.status, result: text.slice(0, 400), eid: baseId,
      hadOppref: !!op, hadEmail: !!email, validateOnly,
    });
  } catch (e) {
    // 200 so HighLevel doesn't retry-storm; the error is in the body for workflow logs
    return res.status(200).json({ ok: false, error: String(e) });
  }
};
