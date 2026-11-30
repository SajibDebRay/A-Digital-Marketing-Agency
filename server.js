// server.js — production-ready for Railway
// ============================================================
// FIXES APPLIED:
// FIX 1 → app.set('trust proxy', 1)  ← ROOT CAUSE of verify-code 400 bug
// FIX 2 → Removed bodyParser (deprecated), using express built-ins
// FIX 3 → Removed dangerous localhost MongoDB fallback
// FIX 4 → Server no longer starts if MongoDB fails (sessions would be broken)
// FIX 5 → Added session debug middleware to diagnose future issues
// FIX 6 → '/' now serves the real homepage instead of a JSON health-check
// FIX 7 → /home.html now 301-redirects to '/' (one canonical homepage URL for SEO)
// FIX 8 → Session debug log is development-only (session IDs must not be in production logs)
// FIX 9 → POST /orders/place is handled ONLY HERE with server-side pricing.
//         routes/orders.js contains customer history only; admin actions require
//         a database-backed admin role and the protected /admin/api routes.
// ============================================================

try {
  require('dotenv').config();
} catch (e) {
  console.error('⚠️ dotenv load error:', e);
}

const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');
const express   = require('express');
const mongoose  = require('mongoose');
const session   = require('express-session');
const MongoStore = require('connect-mongo');


// ─── ENV ──────────────────────────────────────────────────────────────────────
const MONGO_URI = process.env.MONGO_URI || '';
const IS_PROD = process.env.NODE_ENV === 'production';
const SESSION_SECRET = process.env.SESSION_SECRET || (IS_PROD ? '' : 'local-development-only-secret-change-me');
const BASE_URL = process.env.BASE_URL || (IS_PROD ? '' : 'http://localhost:5500');
const PORT = process.env.PORT || 5500;
// Only add origins that genuinely host the payment page. Same-origin is allowed.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',').map(s => s.trim()).filter(Boolean).map(value => {
    try { return new URL(value).origin; } catch (e) { return ''; }
  }).filter(Boolean);

if (IS_PROD && (!SESSION_SECRET || SESSION_SECRET.length < 32 || SESSION_SECRET === 'dev-secret')) {
  console.error('❌ SESSION_SECRET must be set in production and contain at least 32 characters. Exiting.');
  process.exit(1);
}
if (IS_PROD) {
  try {
    const parsedBase = new URL(BASE_URL);
    if (parsedBase.protocol !== 'https:' || parsedBase.origin !== BASE_URL.replace(/\/+$/, '')) throw new Error('BASE_URL must be an HTTPS origin without a path.');
  } catch (error) {
    console.error('❌ Set BASE_URL in Railway to your public HTTPS origin, e.g. https://crackflow.up.railway.app. Exiting.');
    process.exit(1);
  }
}

console.log('🔍 server.js loaded');
console.log('  NODE_ENV       :', process.env.NODE_ENV || '(not set)');
console.log('  IS_PROD        :', IS_PROD);
console.log('  MONGO_URI set? :', MONGO_URI.length > 0);
console.log('  SESSION_SECRET :', IS_PROD ? '✅ production secret configured' : 'development secret in use unless overridden');
console.log('  BASE_URL       :', BASE_URL || '(missing)');

// FIX 3 — Hard-stop if MONGO_URI is missing. A missing URI on Railway means
// sessions silently use localhost (which doesn't exist), breaking everything.
if (!MONGO_URI) {
  console.error('❌ MONGO_URI is not set. Add it in Railway → Variables. Exiting.');
  process.exit(1);
}

// ═════════════════════════════════════════════════════════════════════════════
// ORDER-CORE — authoritative pricing, validation and the /orders/place handler.
// Everything between the BEGIN/END markers depends only on `crypto` and on the
// dependencies passed into createPlaceOrderHandler(), so it can be unit-tested
// without Express or MongoDB (see order-core.test.js).
// ═════════════════════════════════════════════════════════════════════════════
// <ORDER-CORE-BEGIN>

const ORDER_PRICING_VERSION = '2026-11-28';

// ── Canonical service identifiers (must match pricing.js / service-options.js) ──
const SERVICE_IDS = Object.freeze({
  SEO      : 'SEO Services',
  SMM      : 'SMM Services',
  EMAIL    : 'Email Marketing',
  LEADS    : 'Data Scraping',
  DATABASE : 'Database',
  VA       : 'Administrative Support',
});

// The browser may submit only the fields consumed by each calculator.
// This keeps obsolete/forged client fields from silently entering the contract.
const DETAIL_FIELDS = Object.freeze({
  [SERVICE_IDS.SEO]      : ['websites'],
  [SERVICE_IDS.SMM]      : ['accounts'],
  [SERVICE_IDS.EMAIL]    : ['packages', 'subjectLine', 'designBrief'],
  [SERVICE_IDS.LEADS]    : ['leads', 'niche'],
  [SERVICE_IDS.DATABASE] : ['contacts', 'niche', 'country'],
  [SERVICE_IDS.VA]       : ['days', 'taskType', 'taskDesc', 'preferredHours'],
});
const BODY_FIELDS = Object.freeze(['firstName', 'lastName', 'email', 'phone', 'service', 'details', 'skrillReference', 'meetingAcknowledged']);

// OWNER / FRONTEND DECISION REQUIRED — Meta & Google Ads.
// No canonical Ads identifier exists in the current system (pricing.js keeps
// Ads ordering disabled). It is deliberately NOT guessed here. Ads orders are
// rejected until this is set to the exact string the frontend will send
// (for example 'Meta & Google Ads'), in BOTH places. The Ads pricing and
// budget logic below is implemented and tested, but unreachable while null.
const ADS_SERVICE_ID = null;

// ── Server-side price source of truth, in integer cents ──
const PRICE_CENTS = Object.freeze({
  [SERVICE_IDS.SEO]      : 24999,  // per website, 30 days
  [SERVICE_IDS.SMM]      : 4999,   // per account (one platform), per month
  [SERVICE_IDS.EMAIL]    : 599,    // per PACKAGE of 500 sends, one-time
  [SERVICE_IDS.LEADS]    : 14999,  // per 1,000 leads
  [SERVICE_IDS.DATABASE] : 4999,   // per 1,000 ready-to-use contacts
  [SERVICE_IDS.VA]       : 4999,   // per day (5 work hours)
});
const ADS_FEE_PER_PLATFORM_CENTS = 2000; // $20 per campaign, one campaign per platform
const EMAIL_SENDS_PER_PACKAGE    = 500;
const LEADS_PER_UNIT             = 1000;
const CONTACTS_PER_UNIT          = 1000;
const VA_HOURS_PER_DAY           = 5;

// Reasonable maximums per single order (owner may adjust).
const ORDER_LIMITS = Object.freeze({
  seoWebsites   : 10,
  smmAccounts   : 20,
  emailPackages : 200,        // 100,000 sends
  leadUnits     : 50,         // 50,000 leads
  databaseUnits : 50,         // 50,000 contacts
  vaDays        : 30,
  adsBudgetCents: 100000000,  // $1,000,000 proposed budget
});

const SMM_PLATFORMS = Object.freeze({
  facebook  : { label: 'Facebook',  hosts: ['facebook.com', 'fb.com', 'fb.me'] },
  instagram : { label: 'Instagram', hosts: ['instagram.com', 'instagr.am'] },
  linkedin  : { label: 'LinkedIn',  hosts: ['linkedin.com', 'lnkd.in'] },
});
const VA_TASK_TYPES = Object.freeze(['data-entry', 'wordpress', 'real-estate', 'research', 'scheduling', 'other']);
const ADS_PLATFORMS = Object.freeze(['meta', 'google']);

const TWO_HOURS_MS          = 2 * 60 * 60 * 1000;  // existing payment window
const DUPLICATE_WINDOW_MS   = 10 * 60 * 1000;      // accidental double-submit window

// Fields a customer must never send. Presence = rejected request.
const FORBIDDEN_CLIENT_FIELDS = Object.freeze([
  'price', 'total', 'subtotal', 'amount', 'priceCents', 'pricing', 'currency',
  'approvedBudget', 'approvedBudgetCents', 'budgetApprovalStatus',
  'finalAmountDue', 'finalAmountDueCents', 'ads',
  'paymentStatus', 'paymentVerified', 'paymentActionTaken', 'deliveryActionTaken',
  'paymentDeadline', 'paymentMethod',
  'status', 'orderStage', 'projectStarted', 'workStarted',
  'userId', 'owner', 'actionToken', 'fingerprint', 'dedupeKey', '_id', 'id',
]);

// ── small helpers ──
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOnlyKeys = (obj, allowed) => Object.keys(obj).every(key => allowed.includes(key));

function formatCents(c) {
  return `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;
}

function makeErrors() {
  const list = [];
  return { list, add(field, message) { list.push({ field, message }); } };
}

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

// Free text: string only, no control chars, no angle brackets (stored text is
// later placed in emails/admin pages), length-limited.
function readText(errs, field, raw, { label, min = 0, max, required = true, singleLine = false }) {
  if (raw === undefined || raw === null) {
    if (required) errs.add(field, `${label} is required.`);
    return '';
  }
  if (typeof raw !== 'string') { errs.add(field, `${label} must be text.`); return ''; }
  const v = raw.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (!v) {
    if (required) errs.add(field, `${label} is required.`);
    return '';
  }
  if (CONTROL_CHARS.test(v))        { errs.add(field, `${label} contains invalid characters.`); return ''; }
  if (/[<>]/.test(v))               { errs.add(field, `${label} cannot contain < or > characters.`); return ''; }
  if (singleLine && v.includes('\n')) { errs.add(field, `${label} must be a single line.`); return ''; }
  if (v.length < min)               { errs.add(field, `${label} must be at least ${min} characters.`); return ''; }
  if (v.length > max)               { errs.add(field, `${label} must be at most ${max} characters.`); return ''; }
  return v;
}

// Quantities: JSON numbers only, whole, 1..max. Strings like "2" are rejected.
function readPositiveInt(errs, field, raw, label, max) {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
    errs.add(field, `${label} must be a whole number.`);
    return null;
  }
  if (raw < 1)   { errs.add(field, `${label} must be at least 1.`); return null; }
  if (raw > max) { errs.add(field, `${label} cannot exceed ${max.toLocaleString('en-US')} per order.`); return null; }
  return raw;
}

// ── URL validation ──
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const BLOCKED_TLD_RE = /\.(local|localhost|internal|lan|home|corp|invalid|test|example)$/;

function parseHttpUrl(raw) {
  if (typeof raw !== 'string') return { error: 'Enter a web address.' };
  const s = raw.trim();
  if (!s) return { error: 'A URL is required.' };
  if (s.length > 2048) return { error: 'This URL is too long.' };
  if (/\s/.test(s) || CONTROL_CHARS.test(s)) return { error: 'This URL contains spaces or invalid characters.' };
  if (!/^https?:\/\//i.test(s)) return { error: 'Enter a full address starting with http:// or https://.' };
  let u;
  try { u = new URL(s); } catch (e) { return { error: 'This is not a valid URL.' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'Only http(s) URLs are allowed.' };
  if (u.username || u.password) return { error: 'URLs with embedded credentials are not allowed.' };
  const host = u.hostname.toLowerCase();
  if (!HOST_RE.test(host) || BLOCKED_TLD_RE.test(host)) {
    return { error: 'Enter a public website address such as https://example.com.' };
  }
  return {
    href : u.href.replace(/'/g, '%27'),
    host,
    key  : host + u.pathname.replace(/\/+$/, '') + u.search,
  };
}

function hostMatches(host, domains) {
  return domains.some(d => host === d || host.endsWith('.' + d));
}

// ── Money in: decimal string/number -> integer cents without floating point ──
function parseMoneyToCents(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const s = typeof raw === 'number' ? String(raw) : raw;
  if (typeof s !== 'string' || !/^\d{1,7}(\.\d{1,2})?$/.test(s.trim())) return null;
  const [whole, frac = ''] = s.trim().split('.');
  return parseInt(whole, 10) * 100 + parseInt((frac + '00').slice(0, 2), 10);
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-service calculators. Each returns
//   { lineItems: [{description, quantity, unitPriceCents}], storedDetails, ads? }
// or null when validation fails (errors are recorded in `errs`).
// storedDetails keeps the legacy keys the rest of the app already reads
// (websites, socialUrls, quantity, days, hours, niche, country, ...).
// ─────────────────────────────────────────────────────────────────────────────
function calcSeo(d, errs) {
  const list = d.websites;
  if (!Array.isArray(list) || list.length === 0) {
    errs.add('details.websites', 'Please add at least one website URL.'); return null;
  }
  if (list.length > ORDER_LIMITS.seoWebsites) {
    errs.add('details.websites', `You can order up to ${ORDER_LIMITS.seoWebsites} websites at a time.`); return null;
  }
  const before = errs.list.length;
  const seen = new Set();
  const websites = [];
  list.forEach((raw, i) => {
    const f = `details.websites[${i}]`;
    const r = parseHttpUrl(raw);
    if (r.error) errs.add(f, `Website ${i + 1}: ${r.error}`);
    else if (seen.has(r.key)) errs.add(f, `Website ${i + 1} is a duplicate — each website needs its own URL.`);
    else { seen.add(r.key); websites.push(r.href); }
  });
  if (errs.list.length > before) return null;
  return {
    lineItems: [{ description: 'SEO Services — per website (30 days)', quantity: websites.length, unitPriceCents: PRICE_CENTS[SERVICE_IDS.SEO] }],
    storedDetails: { websites, quantity: websites.length, periodDays: 30 },
  };
}

function calcSmm(d, errs) {
  const rows = d.accounts;
  if (!Array.isArray(rows) || rows.length === 0) {
    errs.add('details.accounts', 'Please add at least one social media account.'); return null;
  }
  if (rows.length > ORDER_LIMITS.smmAccounts) {
    errs.add('details.accounts', `You can order up to ${ORDER_LIMITS.smmAccounts} accounts at a time.`); return null;
  }
  const before = errs.list.length;
  const seen = new Set();
  const accounts = [];
  const perPlatform = {};
  rows.forEach((row, i) => {
    const f = `details.accounts[${i}]`;
    if (!isPlainObject(row) || !hasOnlyKeys(row, ['platform', 'url'])) {
      errs.add(f, `Account ${i + 1} is invalid.`); return;
    }
    const platform = typeof row.platform === 'string' ? row.platform.trim().toLowerCase() : '';
    if (!hasOwn(SMM_PLATFORMS, platform)) {
      errs.add(`${f}.platform`, `Account ${i + 1}: choose Facebook, Instagram or LinkedIn.`); return;
    }
    const label = SMM_PLATFORMS[platform].label;
    const r = parseHttpUrl(row.url);
    if (r.error) { errs.add(`${f}.url`, `Account ${i + 1} (${label}): ${r.error}`); return; }
    if (!hostMatches(r.host, SMM_PLATFORMS[platform].hosts)) {
      errs.add(`${f}.url`, `Account ${i + 1}: this URL is not a ${label} address.`); return;
    }
    const dupKey = platform + '|' + r.key;
    if (seen.has(dupKey)) { errs.add(f, `Account ${i + 1} (${label}) is a duplicate.`); return; }
    seen.add(dupKey);
    accounts.push({ platform, url: r.href });
    perPlatform[platform] = (perPlatform[platform] || 0) + 1;
  });
  if (errs.list.length > before) return null;
  const lineItems = Object.keys(SMM_PLATFORMS)
    .filter(p => perPlatform[p])
    .map(p => ({
      description: `SMM Services — ${SMM_PLATFORMS[p].label} account (per month)`,
      quantity: perPlatform[p],
      unitPriceCents: PRICE_CENTS[SERVICE_IDS.SMM],
    }));
  return {
    lineItems,
    storedDetails: { accounts, socialUrls: accounts.map(a => a.url), quantity: accounts.length },
  };
}

function calcEmail(d, errs) {
  const before = errs.list.length;
  const packages = readPositiveInt(errs, 'details.packages', d.packages, 'Number of packages', ORDER_LIMITS.emailPackages);
  const subjectLine = readText(errs, 'details.subjectLine', d.subjectLine, { label: 'Email subject line', min: 3, max: 150, singleLine: true });
  const designBrief = readText(errs, 'details.designBrief', d.designBrief, { label: 'Design brief', min: 10, max: 1000 });
  if (errs.list.length > before) return null;
  return {
    lineItems: [{ description: `Email Marketing — package of ${EMAIL_SENDS_PER_PACKAGE} sends`, quantity: packages, unitPriceCents: PRICE_CENTS[SERVICE_IDS.EMAIL] }],
    storedDetails: { packages, sends: packages * EMAIL_SENDS_PER_PACKAGE, quantity: packages, subjectLine, designBrief },
  };
}

function calcLeads(d, errs) {
  const before = errs.list.length;
  const leads = readPositiveInt(errs, 'details.leads', d.leads, 'Number of leads', ORDER_LIMITS.leadUnits * LEADS_PER_UNIT);
  if (leads !== null && leads % LEADS_PER_UNIT !== 0) {
    errs.add('details.leads', `Leads must be ordered in blocks of ${LEADS_PER_UNIT.toLocaleString('en-US')}.`);
  }
  const niche = readText(errs, 'details.niche', d.niche, { label: 'Target niche / audience', min: 10, max: 1500 });
  if (errs.list.length > before) return null;
  const units = leads / LEADS_PER_UNIT;
  return {
    lineItems: [{ description: 'Lead generation — per 1,000 leads', quantity: units, unitPriceCents: PRICE_CENTS[SERVICE_IDS.LEADS] }],
    storedDetails: { leads, units, quantity: leads, niche },
  };
}

function calcDatabase(d, errs) {
  const before = errs.list.length;
  const contacts = readPositiveInt(errs, 'details.contacts', d.contacts, 'Number of contacts', ORDER_LIMITS.databaseUnits * CONTACTS_PER_UNIT);
  if (contacts !== null && contacts % CONTACTS_PER_UNIT !== 0) {
    errs.add('details.contacts', `Contacts must be ordered in blocks of ${CONTACTS_PER_UNIT.toLocaleString('en-US')}.`);
  }
  const niche   = readText(errs, 'details.niche',   d.niche,   { label: 'Target niche / industry', min: 10, max: 1500 });
  const country = readText(errs, 'details.country', d.country, { label: 'Country / region', min: 2, max: 100, singleLine: true });
  if (errs.list.length > before) return null;
  const units = contacts / CONTACTS_PER_UNIT;
  return {
    lineItems: [{ description: 'Database — per 1,000 ready-to-use contacts', quantity: units, unitPriceCents: PRICE_CENTS[SERVICE_IDS.DATABASE] }],
    storedDetails: { contacts, units, quantity: contacts, niche, country },
  };
}

function calcVa(d, errs) {
  const before = errs.list.length;
  const days = readPositiveInt(errs, 'details.days', d.days, 'Number of days', ORDER_LIMITS.vaDays);
  const taskType = typeof d.taskType === 'string' ? d.taskType.trim() : '';
  if (!VA_TASK_TYPES.includes(taskType)) errs.add('details.taskType', 'Please choose a valid task type.');
  const taskDesc = readText(errs, 'details.taskDesc', d.taskDesc, { label: 'Task description', min: 10, max: 1000 });
  const preferredHours = readText(errs, 'details.preferredHours', d.preferredHours, { label: 'Preferred working hours', max: 100, required: false, singleLine: true });
  if (errs.list.length > before) return null;
  return {
    lineItems: [{ description: `Administrative Support — per day (${VA_HOURS_PER_DAY} work hours)`, quantity: days, unitPriceCents: PRICE_CENTS[SERVICE_IDS.VA] }],
    // `hours` is the legacy key for the customer's preferred working hours.
    storedDetails: { days, workHours: days * VA_HOURS_PER_DAY, quantity: days, taskType, taskDesc, hours: preferredHours, preferredHours },
  };
}

// Meta & Google Ads — management fee only. Budget is a customer PROPOSAL and is
// never approved here. Unreachable until ADS_SERVICE_ID is set (see top).
function calcAds(d, errs) {
  const before = errs.list.length;
  const platformsRaw = d.platforms;
  let platforms = [];
  if (!Array.isArray(platformsRaw) || platformsRaw.length === 0) {
    errs.add('details.platforms', 'Select Meta, Google, or both.');
  } else {
    platformsRaw.forEach((p, i) => {
      if (typeof p !== 'string' || !ADS_PLATFORMS.includes(p)) errs.add(`details.platforms[${i}]`, 'Unsupported ads platform.');
      else if (platforms.includes(p)) errs.add(`details.platforms[${i}]`, 'Each platform can only be selected once.');
      else platforms.push(p);
    });
  }
  if (d.campaignCount !== undefined && d.campaignCount !== platforms.length) {
    errs.add('details.campaignCount', 'Exactly one campaign is created per selected platform.');
  }
  const proposedBudgetCents = parseMoneyToCents(d.proposedBudget);
  if (proposedBudgetCents === null) errs.add('details.proposedBudget', 'Enter the proposed budget as a dollar amount, e.g. 500 or 500.00.');
  else if (proposedBudgetCents > ORDER_LIMITS.adsBudgetCents) errs.add('details.proposedBudget', 'The proposed budget is too large.');
  if (errs.list.length > before) return null;
  const feeCents = ADS_FEE_PER_PLATFORM_CENTS * platforms.length;
  return {
    lineItems: [{ description: 'Meta & Google Ads — management fee per campaign (per platform)', quantity: platforms.length, unitPriceCents: ADS_FEE_PER_PLATFORM_CENTS }],
    storedDetails: { platforms, campaignCount: platforms.length, proposedBudgetCents },
    ads: {
      platforms,
      campaignCount: platforms.length,
      managementFeeCents: feeCents,
      proposedBudgetCents,
      budgetApprovalStatus: 'pending',   // only an authorized process may change this
      approvedBudgetCents: null,
      finalAmountDueCents: null,         // set only once the amount is agreed
    },
  };
}

const CALCULATORS = {
  [SERVICE_IDS.SEO]      : calcSeo,
  [SERVICE_IDS.SMM]      : calcSmm,
  [SERVICE_IDS.EMAIL]    : calcEmail,
  [SERVICE_IDS.LEADS]    : calcLeads,
  [SERVICE_IDS.DATABASE] : calcDatabase,
  [SERVICE_IDS.VA]       : calcVa,
};
if (ADS_SERVICE_ID) CALCULATORS[ADS_SERVICE_ID] = calcAds;

// Pure entry point: (service, details) -> { ok, errors, priceCents, pricing, storedDetails, ads }
function calculateOrder(service, details, calculators = CALCULATORS) {
  const errs = makeErrors();
  if (typeof service !== 'string' || !hasOwn(calculators, service)) {
    errs.add('service', 'Please choose a valid service.');
    return { ok: false, errors: errs.list };
  }
  if (!isPlainObject(details)) {
    errs.add('details', 'Service details are required.');
    return { ok: false, errors: errs.list };
  }
  const calc = calculators[service](details, errs);
  if (!calc || errs.list.length) return { ok: false, errors: errs.list };

  const lineItems = calc.lineItems.map(li => ({ ...li, totalCents: li.quantity * li.unitPriceCents }));
  const subtotalCents = lineItems.reduce((sum, li) => sum + li.totalCents, 0);
  return {
    ok: true,
    errors: [],
    priceCents: subtotalCents,
    pricing: {
      currency: 'USD',
      version: ORDER_PRICING_VERSION,
      lineItems,
      subtotalCents,
      taxCents: 0,
      totalCents: subtotalCents,
      calculatedBy: 'server',
    },
    storedDetails: calc.storedDetails,
    ads: calc.ads,
  };
}

// ── Contact + reference validation ──
function validateContact(body, errs) {
  const name = (field, raw, label) => {
    if (typeof raw !== 'string' || !/^[\p{L}\p{M}][\p{L}\p{M}'’ .\-]{1,49}$/u.test(raw.normalize('NFC').trim())) {
      errs.add(field, `Please enter a valid ${label} (2–50 letters).`);
      return '';
    }
    return raw.normalize('NFC').trim();
  };
  const firstName = name('firstName', body.firstName, 'first name');
  const lastName  = name('lastName',  body.lastName,  'last name');

  let email = '';
  if (typeof body.email !== 'string') errs.add('email', 'Please enter a valid email address.');
  else {
    const e = body.email.trim();
    if (e.length > 254 || !/^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]+$/.test(e)) errs.add('email', 'Please enter a valid email address.');
    else email = e;   // case preserved: /orders/mine matches on exact email
  }

  let phone = '';
  if (body.phone !== undefined && body.phone !== null && body.phone !== '') {
    if (typeof body.phone !== 'string' || !/^\+?[0-9][0-9 ()\-.]{4,24}$/.test(body.phone.trim())) {
      errs.add('phone', 'Please enter a valid phone number or leave it blank.');
    } else phone = body.phone.trim();
  }

  let skrillReference = '';
  if (body.skrillReference !== undefined && body.skrillReference !== null && body.skrillReference !== '') {
    // Customer-typed reference only. It is NOT proof of payment.
    if (typeof body.skrillReference !== 'string' || !/^[A-Za-z0-9._\-#]{3,64}$/.test(body.skrillReference.trim())) {
      errs.add('skrillReference', 'The Skrill transaction ID looks invalid. Leave it blank if you have not paid yet.');
    } else skrillReference = body.skrillReference.trim();
  }
  return { firstName, lastName, email, phone, skrillReference };
}

function isAllowedOrigin(req, allowedOrigins) {
  const rawOrigin = req.get('origin');
  // This endpoint is called by the browser payment page. A missing Origin is
  // rejected rather than treating an unverifiable request as same-origin.
  if (!rawOrigin || rawOrigin === 'null') return false;
  try {
    const origin = new URL(rawOrigin);
    if (origin.origin !== rawOrigin || !['https:', 'http:'].includes(origin.protocol)) return false;
    if (allowedOrigins.includes(origin.origin)) return true;
    const requestOrigin = new URL(`${req.protocol}://${req.get('host')}`).origin;
    return origin.origin === requestOrigin;
  } catch (e) {
    return false;
  }
}

function orderView(order) {
  const pricing = order.pricing || {};
  const view = {
    id            : String(order._id),
    service       : order.service,
    firstName     : order.firstName,
    lastName      : order.lastName,
    email         : order.email,
    currency      : 'USD',
    amountCents   : order.priceCents,
    amount        : formatCents(order.priceCents),
    lineItems     : (pricing.lineItems || []).map(li => ({
      description : li.description,
      quantity    : li.quantity,
      unitPrice   : formatCents(li.unitPriceCents),
      total       : formatCents(li.totalCents),
    })),
    paymentStatus   : order.paymentStatus,
    paymentVerified : order.paymentStatus === 'confirmed',
    orderStage      : order.orderStage,
    status          : order.status,
    paymentDeadline : order.paymentDeadline,
  };
  if (order.ads) {
    view.ads = {
      platforms            : order.ads.platforms,
      managementFee        : formatCents(order.ads.managementFeeCents),
      proposedBudget       : formatCents(order.ads.proposedBudgetCents || 0),
      budgetApprovalStatus : order.ads.budgetApprovalStatus,
      approvedBudget       : order.ads.approvedBudgetCents == null ? null : formatCents(order.ads.approvedBudgetCents),
      finalAmountDue       : order.ads.finalAmountDueCents == null ? null : formatCents(order.ads.finalAmountDueCents),
    };
  }
  return view;
}

function reply(res, status, code, message, extra) {
  return res.status(status).json(Object.assign({ success: false, code, message }, extra || {}));
}

function createPlaceOrderHandler(deps) {
  const { Order, User, sendEmails, allowedOrigins = [], now = () => Date.now(), calculators = CALCULATORS } = deps;

  return async function placeOrder(req, res) {
    try {
      // 1) Require JSON and validate the browser origin before doing database work.
      if (!req.is('application/json')) return reply(res, 415, 'BAD_CONTENT_TYPE', 'Unsupported request format.');
      if (!isAllowedOrigin(req, allowedOrigins)) {
        return reply(res, 403, 'BAD_ORIGIN', 'This request could not be verified. Refresh the payment page and try again.');
      }

      // 2) Authentication — ownership always comes from the server session.
      const userId = req.session && req.session.userId;
      if (!userId) return reply(res, 401, 'AUTH_REQUIRED', 'Please log in to place your order.');
      let user = null;
      try { user = await User.findById(userId).select('_id'); } catch (e) { user = null; }
      if (!user) return reply(res, 401, 'AUTH_REQUIRED', 'Your session is no longer valid. Please log in again.');

      // 3) Shape + tamper checks. The client cannot submit prices or status fields.
      const body = req.body;
      if (!isPlainObject(body) || !hasOnlyKeys(body, BODY_FIELDS)) {
        return reply(res, 400, 'VALIDATION_FAILED', 'The order request contains missing or unsupported fields. Refresh the page and try again.');
      }
      if (body.meetingAcknowledged !== true) {
        return reply(res, 400, 'MEETING_ACK_REQUIRED', 'Please acknowledge the required pre-purchase meeting before placing an order.');
      }
      const detailsRaw = body.details;
      const tampered = FORBIDDEN_CLIENT_FIELDS.some(k =>
        hasOwn(body, k) || (isPlainObject(detailsRaw) && hasOwn(detailsRaw, k)));
      if (tampered) {
        return reply(res, 400, 'FORBIDDEN_FIELDS',
          'This page is out of date or the request was altered. Please refresh the page and try again.');
      }
      if (!isPlainObject(detailsRaw) || !hasOwn(DETAIL_FIELDS, body.service) || !hasOnlyKeys(detailsRaw, DETAIL_FIELDS[body.service])) {
        return reply(res, 400, 'VALIDATION_FAILED', 'The service details do not match the selected service. Refresh the page and try again.');
      }

      // 4) Validate everything; price is computed ONLY from server constants.
      const errs = makeErrors();
      const contact = validateContact(body, errs);
      const result = calculateOrder(body.service, detailsRaw, calculators);
      result.errors.forEach(e => errs.add(e.field, e.message));
      if (errs.list.length) {
        return reply(res, 400, 'VALIDATION_FAILED', 'Some order details are missing or invalid.', { errors: errs.list });
      }

      // 5) Duplicate-submission protection.
      const service = body.service;
      const fingerprint = crypto.createHash('sha256')
        .update(JSON.stringify({ u: String(user._id), s: service, d: result.storedDetails }))
        .digest('hex');
      const t = now();
      const duplicateReply = (existingId) => reply(res, 409, 'DUPLICATE_ORDER',
        `You already submitted this exact order a few minutes ago (Order ID: ${existingId}). It was not submitted again. You can check its status under "Your Orders".`,
        { orderId: String(existingId) });

      const existing = await Order.findOne({
        userId: user._id,
        fingerprint,
        createdAt: { $gte: new Date(t - DUPLICATE_WINDOW_MS) },
        paymentStatus: { $ne: 'cancelled' },
        orderStage: { $ne: 'failed' },
      });
      if (existing) return duplicateReply(existing._id);

      // 6) Build the order EXPLICITLY — never spread req.body into the model.
      const dedupeKey = `${fingerprint}:${Math.floor(t / DUPLICATE_WINDOW_MS)}`;
      const doc = {
        userId          : user._id,
        firstName       : contact.firstName,
        lastName        : contact.lastName,
        email           : contact.email,
        phone           : contact.phone,
        service,
        price           : result.priceCents / 100,   // legacy dollars field, derived from integer cents
        priceCents      : result.priceCents,
        currency        : 'USD',
        pricing         : result.pricing,
        details         : result.storedDetails,
        skrillReference : contact.skrillReference,
        meetingAcknowledged: true,
        meetingAcknowledgedAt: new Date(t),
        paymentMethod   : 'Skrill',
        paymentStatus   : 'pending',                 // only an authenticated administrator can confirm
        paymentCheckStatus: 'not_checked',
        paymentLastCheckedAt: null,
        status          : 'new',
        orderStage      : 'pending',
        paymentDeadline : new Date(t + TWO_HOURS_MS),
        fingerprint,
        dedupeKey,
      };
      if (result.ads) doc.ads = result.ads;

      let order;
      try {
        order = new Order(doc);
        await order.save();
      } catch (e) {
        if (e && e.code === 11000) {
          const dupe = await Order.findOne({ dedupeKey });
          if (dupe) return duplicateReply(dupe._id);
        }
        throw e;
      }

      // 7) Notification emails (failures are logged, never fail the order).
      try { await sendEmails(order); }
      catch (mailErr) { console.error('⚠️ Order email step failed for order', String(order._id), mailErr && mailErr.message); }

      return res.json({
        success : true,
        orderId : order._id,
        order   : orderView(order),
        message : 'Order placed successfully. It is awaiting your Skrill payment and our verification.',
      });

    } catch (err) {
      console.error('Order error:', err && err.name, err && err.message);
      return reply(res, 500, 'SERVER_ERROR', 'Server error. Please try again.');
    }
  };
}

// <ORDER-CORE-END>

// Emails: same two notifications as before, each isolated so one failure
// cannot block the other. No customer addresses are written to the logs.
async function sendOrderEmails(order) {
  const mailer = require('./utils/sendMailer');
  try {
    // Admin email contains a dashboard link only; it does not authorize actions.
    await mailer.sendOrderNotificationEmail(order);
    console.log(`✅ Order notification email sent for order ${order._id}`);
  } catch (e) {
    console.error('⚠️ Admin email failed:', e && e.message);
  }
  try {
    await mailer.sendOrderConfirmationEmail(order);
    console.log(`✅ Order confirmation email sent for order ${order._id}`);
  } catch (e) {
    console.error('⚠️ Customer email failed:', e && e.message);
  }
}

// ─── APP ──────────────────────────────────────────────────────────────────────
const app = express();
app.disable('x-powered-by');

// FIX 1 — CRITICAL: Tell Express it is running behind Railway's reverse proxy.
// Without this line, Express sees an HTTP connection (Railway terminates TLS),
// so secure:true cookies are never sent → the session cookie never reaches the
// browser → every request creates a NEW session → verify-code always "not found".
// This single line is the root cause of the 400 error on verify-code.
app.set('trust proxy', 1);

// ─── GLOBAL CRASH LOGGING ─────────────────────────────────────────────────────
process.on('uncaughtException', err => {
  console.error('💥 Uncaught Exception — shutting down:', err?.stack || err);
  process.exit(1);
});
process.on('unhandledRejection', err => {
  console.error('💥 Unhandled Promise Rejection — shutting down:', err?.stack || err);
  process.exit(1);
});

// ─── CORE MIDDLEWARE ──────────────────────────────────────────────────────────
// Small request limits reduce parser abuse. The browser submits compact JSON.
app.use(express.urlencoded({ extended: true, limit: '10kb', parameterLimit: 50 }));
app.use(express.json({ limit: '64kb', strict: true }));

// Baseline security headers. A strict CSP is intentionally not forced here
// because the existing public pages still contain inline scripts/styles.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
});

// FIX 7 — Permanently redirect /home.html → /
// MUST stay above express.static, otherwise static serves public/home.html first
// and Google would see two versions of the homepage (/ and /home.html).
app.get('/home.html', (req, res) => res.redirect(301, '/'));

// Static files are deliberately mounted AFTER the session middleware and
// protected-page routes below. This prevents express.static from serving private
// account/order HTML before authentication has been checked.
console.log('✅ Core middleware registered.');

// ─── SESSION ──────────────────────────────────────────────────────────────────
app.use(session({
  secret:            SESSION_SECRET,
  resave:            false,
  saveUninitialized: false,
  store: MongoStore.create({
    mongoUrl:       MONGO_URI,
    collectionName: 'sessions',
    ttl:            86400,         // 24 hours in seconds
    autoRemove:     'native'       // let MongoDB TTL index clean up expired sessions
  }),
  cookie: {
    maxAge:   1000 * 60 * 60 * 24, // 24 hours in ms
    secure:   IS_PROD,              // HTTPS-only cookies in production
    httpOnly: true,                 // not readable by client-side JS
    sameSite: 'lax' // same-origin payment flow; reduces cross-site cookie exposure
  }
}));

console.log('✅ Session middleware registered.');
console.log('  cookie.secure  :', IS_PROD);
console.log('  cookie.sameSite: lax');

// FIX 5 / FIX 8 — Session debug middleware (development only).
// Logs session ID and any stored keys on every request so you can confirm
// the same session is arriving between /auth/signup and /auth/verify-code.
// Disabled in production: session IDs are credentials and must not sit in logs.
if (!IS_PROD) {
  app.use((req, res, next) => {
    console.log(`[${req.method}] ${req.path} | authenticated: ${Boolean(req.session && req.session.userId)}`);
    next();
  });
}

// ─── ROUTES ───────────────────────────────────────────────────────────────────
// FIX 6 — Root now serves the actual homepage instead of a JSON blob.
// Previously '/' returned a health-check JSON response, which meant your real
// site was only reachable at /home.html — search engines and visitors hitting
// the bare domain got a technical response instead of your marketing page.
app.get('/', (req, res) => {
  res.sendFile('home.html', { root: path.join(__dirname, 'public') });
});

// Health check — moved off '/' so it no longer blocks the real homepage.
app.get('/health', (req, res) => {
  res.json({
    status:  'ok',
    db:      mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    // Deliberately do not expose session identifiers in public health output.
  });
});

// Auth routes
const authRoutesPath = path.join(__dirname, 'routes', 'auth.js');
if (fs.existsSync(authRoutesPath)) {
  try {
    app.use('/auth', require('./routes/auth'));
    console.log('✅ Auth routes mounted at /auth.');
  } catch (e) {
    console.error('❌ Error mounting auth routes:', e?.stack || e);
  }
} else {
  console.warn('⚠️ routes/auth.js not found — skipping.');
}

// Secure order placement is registered here exactly once. routes/orders.js
// contains customer order history only; it has no legacy price-trusting
// order-creation fallback and no bearer-token state-changing endpoints.
// A small process-local limit discourages repeated automated order attempts.
// For multiple Railway replicas, replace this with a shared Redis limiter.
const orderAttemptWindows = new Map();
function orderAttemptRateLimit(req, res, next) {
  const key = String((req.session && req.session.userId) || req.ip || 'unknown');
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const maxAttempts = 12;
  let state = orderAttemptWindows.get(key);
  if (!state || now - state.startedAt >= windowMs) state = { startedAt: now, count: 0 };
  state.count += 1;
  orderAttemptWindows.set(key, state);

  if (orderAttemptWindows.size > 10000) {
    for (const [entryKey, entry] of orderAttemptWindows) {
      if (now - entry.startedAt >= windowMs) orderAttemptWindows.delete(entryKey);
    }
  }
  if (state.count > maxAttempts) {
    return res.status(429).json({ success: false, code: 'RATE_LIMITED', message: 'Too many order attempts. Please wait a few minutes and try again.' });
  }
  return next();
}

try {
  const Order = require('./models/Order');
  const User  = require('./models/User');
  app.post('/orders/place', orderAttemptRateLimit, createPlaceOrderHandler({
    Order, User, sendEmails: sendOrderEmails, allowedOrigins: ALLOWED_ORIGINS,
  }));
  // Malformed / oversized JSON on this route: JSON error, no stack trace.
  app.use('/orders/place', (err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
      return res.status(err.type === 'entity.too.large' ? 413 : 400)
        .json({ success: false, code: 'BAD_REQUEST', message: 'The order request could not be read. Please refresh the page and try again.' });
    }
    return next(err);
  });
  console.log('✅ Secure POST /orders/place registered.');
} catch (e) {
  console.error('❌ Error registering POST /orders/place:', e?.stack || e);
}

// Order routes
const ordersRoutePath = path.join(__dirname, 'routes', 'orders.js');
if (fs.existsSync(ordersRoutePath)) {
  try {
    app.use('/orders', require('./routes/orders'));
    console.log('✅ Order routes mounted at /orders.');
  } catch (e) {
    console.error('❌ Error mounting order routes:', e?.stack || e);
  }
} else {
  console.warn('⚠️ routes/orders.js not found — skipping.');
}

// Administrator API: every endpoint re-checks the database-backed admin role.
const adminRoutePath = path.join(__dirname, 'routes', 'admin.js');
if (fs.existsSync(adminRoutePath)) {
  try {
    app.use('/admin/api', require('./routes/admin'));
    console.log('✅ Administrator API mounted at /admin/api.');
  } catch (e) {
    console.error('❌ Error mounting administrator API:', e?.stack || e);
  }
} else {
  console.warn('⚠️ routes/admin.js not found — administrator API disabled.');
}

// The administrator HTML is private too. Static hosting is not the access gate.
app.get(['/admin', '/admin.html'], async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const userId = req.session && req.session.userId;
  if (!userId) return res.redirect(302, '/auth/login');
  try {
    const User = require('./models/User');
    const user = await User.findById(userId).select('_id verified +role');
    if (!user || user.verified === false) {
      await new Promise(resolve => req.session.destroy(() => resolve()));
      res.clearCookie('connect.sid', { path: '/', httpOnly: true, secure: IS_PROD, sameSite: 'lax' });
      return res.redirect(302, '/auth/login');
    }
    if (user.role !== 'admin') {
      return res.status(403).send('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Access denied | Cr@ckFlow</title><body style="font-family:Arial,sans-serif;background:#0b1426;color:#f7f3ec;display:grid;place-items:center;min-height:100vh;margin:0"><main style="max-width:440px;padding:32px;text-align:center"><h1>Administrator access only</h1><p>This account is not authorized to open the CrackFlow administrator dashboard.</p><a style="color:#e8c97a" href="/">Return to Cr@ckFlow</a></main></body></html>');
    }
    const lastAdminActivity = Number(req.session.adminLastActivity || 0);
    if (lastAdminActivity && Date.now() - lastAdminActivity > 20 * 60 * 1000) {
      await new Promise(resolve => req.session.destroy(() => resolve()));
      res.clearCookie('connect.sid', { path: '/', httpOnly: true, secure: IS_PROD, sameSite: 'lax' });
      return res.redirect(302, '/auth/login');
    }
    req.session.adminLastActivity = Date.now();
    return res.sendFile(path.join(__dirname, 'public', 'admin.html'));
  } catch (error) {
    console.error('Admin page authorization error:', error && error.message);
    return res.status(500).send('Unable to verify administrator access. Please try again.');
  }
});

// Protect private HTML pages at the server level. auth-check.js provides the
// matching UI, but it is not used as the authorization boundary.
const privatePages = {
  '/accountdetais.html': 'accountdetais.html',
  '/refer.html': 'refer.html',
  '/yourorders.html': 'yourorders.html',
};
app.get([
  '/accountdetais.html', '/accountdetais',
  '/refer.html', '/refer',
  '/yourorders.html', '/Yourorders.html', '/yourorders',
], async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const requested = req.path.toLowerCase();
  const normalized = requested.endsWith('.html') ? requested : requested + '.html';
  let filename = privatePages[normalized];
  if (!filename) return res.status(404).send('Page not found.');
  if (filename === 'yourorders.html' && !fs.existsSync(path.join(__dirname, 'public', filename)) && fs.existsSync(path.join(__dirname, 'public', 'Yourorders.html'))) {
    filename = 'Yourorders.html';
  }

  try {
    const userId = req.session && req.session.userId;
    if (!userId) return res.redirect(302, '/auth/login');
    const User = require('./models/User');
    const user = await User.findById(userId).select('_id');
    if (!user) {
      await new Promise(resolve => req.session.destroy(() => resolve()));
      res.clearCookie('connect.sid', { path: '/', httpOnly: true, secure: IS_PROD, sameSite: 'lax' });
      return res.redirect(302, '/auth/login');
    }
    return res.sendFile(path.join(__dirname, 'public', filename));
  } catch (error) {
    console.error('Private page authorization error:', error && error.message);
    return res.status(500).send('Unable to load this page. Please try again.');
  }
});

// Public static assets and public HTML are served only after session setup and
// the private-page gates above.
app.use(express.static(path.join(__dirname, 'public'), { fallthrough: true }));

// ─── DATABASE → SERVER START ──────────────────────────────────────────────────
// FIX 4 — Do NOT start the server if MongoDB fails.
// Previously the catch block started the server anyway, which meant MongoStore
// sessions were silently broken — requests appeared to work but never had
// a valid session, so verify-code would always return "not found".
mongoose.connect(MONGO_URI, {
  connectTimeoutMS:         10000,
  serverSelectionTimeoutMS: 10000
})
.then(() => {
  console.log('✅ MongoDB connected.');
  app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
})
.catch(err => {
  console.error('❌ MongoDB connection failed — server will NOT start:', err?.message || err);
  console.error('   Check MONGO_URI in Railway → Variables, and that your Atlas IP allowlist includes 0.0.0.0/0.');
  process.exit(1); // FIX 4 — exit instead of silently starting a broken server
});