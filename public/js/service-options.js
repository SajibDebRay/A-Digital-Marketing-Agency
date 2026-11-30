/* =============================================
   Cr@ckFlow — service-options.js
   Renders dynamic per-service order forms on
   payment.html, keeps the displayed estimate in
   sync, and exposes the order details to payment.js
   through window.CrackFlowServiceOptions.

   IMPORTANT: every price here is a DISPLAY ESTIMATE.
   The backend must recalculate the authoritative
   price from the service + quantity + details.
   ============================================= */

(function () {
  'use strict';

  /* ── Base prices in CENTS (avoids floating-point errors).
        Must match BASE_PRICES in pricing.js (dollars). ── */
  const PRICE_CENTS = Object.freeze({
    'SEO Services'           : 24999,  // per website, 30 days
    'SMM Services'           : 4999,   // per account, per month
    'Email Marketing'        : 599,    // per 500-send package
    'Data Scraping'          : 14999,  // per 1,000 leads
    'Database'               : 4999,   // per 1,000 contacts
    'Administrative Support' : 4999,   // per day (5 work hours)
  });

  /* ── Meta & Google Ads — INTEGRATION PENDING ──
     The canonical backend service identifier has NOT been confirmed.
     Leave this null until the backend developer confirms it. While it is
     null, the Ads form is never rendered and nothing is submitted for Ads.
     When confirmed, set it to the exact string the backend expects. */
  const ADS_SERVICE_NAME = null;
  const ADS_FEE_PER_PLATFORM_CENTS = 2000; // management fee per campaign/platform

  const SEND_PACKAGE_SIZE  = 500;
  const LEADS_PER_UNIT     = 1000;
  const CONTACTS_PER_UNIT  = 1000;
  const HOURS_PER_DAY      = 5;
  // These limits intentionally mirror ORDER_LIMITS in server.js.
  const ORDER_LIMITS = Object.freeze({
    seoWebsites: 10, smmAccounts: 20, emailPackages: 200,
    leadUnits: 50, databaseUnits: 50, vaDays: 30,
  });

  const SMM_PLATFORMS = Object.freeze({
    facebook  : { label: 'Facebook',  hosts: ['facebook.com', 'fb.com', 'fb.me'],      placeholder: 'https://facebook.com/yourpage' },
    instagram : { label: 'Instagram', hosts: ['instagram.com', 'instagr.am'],          placeholder: 'https://instagram.com/youraccount' },
    linkedin  : { label: 'LinkedIn',  hosts: ['linkedin.com', 'lnkd.in'],              placeholder: 'https://linkedin.com/company/yourpage' },
  });

  const ADS_PLATFORMS = Object.freeze({
    meta   : { label: 'Meta (Facebook & Instagram)' },
    google : { label: 'Google Ads' },
  });

  const TASK_TYPES = Object.freeze([
    ['data-entry',  'Data Entry / Excel Work'],
    ['wordpress',   'WordPress Website Management'],
    ['real-estate', 'Real Estate Listing'],
    ['research',    'Online Research'],
    ['scheduling',  'Scheduling & Calendar Management'],
    ['other',       'Other (describe below)'],
  ]);

  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  /* ═════════════ Money & number helpers ═════════════ */
  function fmt(cents) {
    return '$' + (cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function num(n) { return n.toLocaleString('en-US'); }

  /** Display estimate for services priced as (unit price × quantity). */
  function estimateCents(service, qty) {
    return hasOwn(PRICE_CENTS, service) ? PRICE_CENTS[service] * qty : 0;
  }

  /* ═════════════ DOM helpers (no innerHTML with user data) ═════════════ */
  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      const v = props[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class')                node.className = v;
      else if (k === 'text')            node.textContent = v;
      else if (k.slice(0, 2) === 'on')  node.addEventListener(k.slice(2), v);
      else                              node.setAttribute(k, v === true ? '' : v);
    });
    (children || []).forEach(function (c) {
      if (c === null || c === undefined) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }
  const icon = (cls) => el('i', { class: cls, 'aria-hidden': 'true' });

  function setText(id, val) {
    const node = document.getElementById(id);
    if (node) node.textContent = val;
  }

  /** Update the existing payment.html price elements. */
  function updatePrice(cents) {
    setText('subtotal',  fmt(cents));
    setText('totalDue',  fmt(cents));
    setText('btnAmount', fmt(cents));
    setText('serviceAmount', (cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','));
  }

  /** Itemised summary shown inside the service form. lines: [{label, value, strong?, muted?}] */
  function setSummary(lines) {
    const box = document.getElementById('so-summary');
    if (!box) return;
    box.textContent = '';
    lines.forEach(function (l) {
      box.appendChild(el('div', {
        class: 'so-summary-row' + (l.strong ? ' so-summary-strong' : '') + (l.muted ? ' so-summary-muted' : '')
      }, [el('span', { text: l.label }), el('span', { text: l.value })]));
    });
  }

  /* ═════════════ Validation helpers ═════════════ */
  function fail(errors, message, field) { errors.push({ message: message, field: field || null }); }

  /** Returns a URL object for a valid http(s) website address, otherwise null. */
  function parseHttpUrl(raw) {
    const value = String(raw || '').trim();
    if (!value || value.length > 2048 || /\s/.test(value)) return null;
    let u;
    try { u = new URL(value); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    const host = u.hostname;
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) return null;       // needs a dot; no localhost
    if (/^\d+(\.\d+){3}$/.test(host)) return null;                      // no raw IPv4
    if (!/\.([a-z]{2,}|xn--[a-z0-9-]+)$/i.test(host)) return null;      // real-looking TLD
    return u;
  }
  function urlKey(u) {
    return (u.hostname.replace(/^www\./i, '') + u.pathname.replace(/\/+$/, '') + u.search).toLowerCase();
  }
  function hostMatches(u, domains) {
    const h = u.hostname.toLowerCase();
    return domains.some(function (d) { return h === d || h.endsWith('.' + d); });
  }

  /* ═════════════ Shared CSS ═════════════ */
  const sharedCSS = `
    .so-wrap { margin-top: 1.5rem; }
    .so-section-label {
      font-size: 0.68rem; font-weight: 600; letter-spacing: 0.2em;
      text-transform: uppercase; color: var(--gold, #c9a84c);
      margin-bottom: 1rem; display: flex; align-items: center; gap: 8px;
    }
    .so-section-label::before {
      content: ''; display: inline-block; width: 18px; height: 1px;
      background: var(--gold, #c9a84c);
    }
    .so-group { margin-bottom: 1.2rem; }
    .so-label {
      display: block; font-size: 0.82rem; font-weight: 500;
      color: #e8c97a; margin-bottom: 0.4rem; letter-spacing: 0.03em;
    }
    .so-input, .so-textarea, .so-select {
      width: 100%; background: rgba(11,20,38,0.7);
      border: 1px solid rgba(201,168,76,0.25); border-radius: 8px;
      color: #f7f3ec; font-family: 'Jost', sans-serif; font-size: 0.88rem;
      padding: 0.6rem 0.9rem; outline: none; transition: border-color 0.2s;
    }
    .so-input:focus, .so-textarea:focus, .so-select:focus { border-color: rgba(201,168,76,0.6); }
    .so-invalid { border-color: #e07070 !important; }
    .so-textarea { resize: vertical; min-height: 90px; }
    .so-hint { font-size: 0.75rem; color: #8a96b0; margin-top: 0.35rem; line-height: 1.5; }
    .so-alert {
      background: rgba(201,168,76,0.1); border: 1px solid rgba(201,168,76,0.3);
      border-radius: 8px; padding: 0.75rem 1rem; font-size: 0.8rem;
      color: #e8c97a; line-height: 1.6; margin-bottom: 1rem;
      display: flex; gap: 8px; align-items: flex-start;
    }
    .so-alert i { margin-top: 2px; flex-shrink: 0; color: var(--gold, #c9a84c); }
    .so-price-preview {
      background: rgba(201,168,76,0.08); border: 1px solid rgba(201,168,76,0.2);
      border-radius: 8px; padding: 0.7rem 1rem; font-size: 0.85rem;
      color: #f7f3ec; margin-bottom: 1.2rem;
      display: flex; justify-content: space-between; align-items: center;
    }
    .so-price-preview span:last-child {
      font-family: 'Cormorant Garamond', serif; font-size: 1.3rem;
      color: #e8c97a; font-weight: 500;
    }
    .so-add-btn {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 0.5rem 1.1rem; background: rgba(201,168,76,0.1);
      border: 1px solid rgba(201,168,76,0.3); border-radius: 7px;
      color: #e8c97a; font-size: 0.78rem; font-weight: 500;
      letter-spacing: 0.08em; cursor: pointer;
      transition: background 0.2s, border-color 0.2s; font-family: 'Jost', sans-serif;
    }
    .so-add-btn:hover { background: rgba(201,168,76,0.18); border-color: rgba(201,168,76,0.5); }
    .so-add-btn:disabled, .so-qty-btn:disabled { opacity: 0.4; cursor: not-allowed; }
    .so-remove-btn {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 0.38rem 0.8rem; background: rgba(224,112,112,0.1);
      border: 1px solid rgba(224,112,112,0.25); border-radius: 6px;
      color: #e07070; font-size: 0.75rem; cursor: pointer;
      font-family: 'Jost', sans-serif; transition: background 0.2s; margin-top: 0.4rem;
    }
    .so-remove-btn:hover { background: rgba(224,112,112,0.2); }
    .so-url-row { display: flex; flex-direction: column; gap: 0.4rem; margin-bottom: 0.8rem; }
    .so-account-fields { display: flex; gap: 0.5rem; flex-wrap: wrap; }
    .so-account-fields .so-select { flex: 0 0 170px; width: 170px; }
    .so-account-fields .so-input  { flex: 1 1 220px; width: auto; }
    .so-check {
      display: flex; align-items: flex-start; gap: 10px; margin-bottom: 0.8rem;
      color: #f7f3ec; font-size: 0.85rem; cursor: pointer;
    }
    .so-check input { margin-top: 3px; }
    .so-divider { height: 1px; background: rgba(201,168,76,0.12); margin: 1.2rem 0; }
    .so-qty-row { display: flex; align-items: center; gap: 10px; }
    .so-qty-btn {
      width: 34px; height: 34px; border-radius: 7px;
      border: 1px solid rgba(201,168,76,0.3); background: rgba(201,168,76,0.08);
      color: #e8c97a; font-size: 1.1rem; cursor: pointer;
      display: flex; align-items: center; justify-content: center;
      flex-shrink: 0; transition: background 0.2s;
    }
    .so-qty-btn:hover:not(:disabled) { background: rgba(201,168,76,0.18); }
    .so-qty-display { font-size: 1rem; font-weight: 600; color: #f7f3ec; min-width: 60px; text-align: center; }
    .so-summary {
      border: 1px solid rgba(201,168,76,0.2); border-radius: 8px;
      padding: 0.6rem 1rem; margin-bottom: 1rem; font-size: 0.85rem; color: #f7f3ec;
    }
    .so-summary-row { display: flex; justify-content: space-between; gap: 12px; padding: 0.25rem 0; }
    .so-summary-strong { font-weight: 600; color: #e8c97a; border-top: 1px solid rgba(201,168,76,0.2); margin-top: 0.3rem; padding-top: 0.5rem; }
    .so-summary-muted { color: #8a96b0; }
    .so-error-box {
      background: rgba(224,112,112,0.1); border: 1px solid rgba(224,112,112,0.35);
      border-radius: 8px; padding: 0.7rem 1rem; color: #f3b3b3; font-size: 0.82rem; margin-bottom: 1rem;
    }
    .so-error-box[hidden] { display: none; }
    .so-error-box ul { margin: 0; padding-left: 1.1rem; }
    /* payment.css styles every ".right-panel label" (uppercase, gold, display:block).
       These ID-scoped rules keep the service form's own label styling. */
    #service-options-container { margin-bottom: 2rem; }
    #service-options-container .so-label {
      font-size: 0.82rem; font-weight: 500; letter-spacing: 0.03em;
      text-transform: none; color: #e8c97a; display: block; margin-bottom: 0.4rem;
    }
    #service-options-container .so-check {
      display: flex; font-size: 0.85rem; font-weight: 400; letter-spacing: 0;
      text-transform: none; color: #f7f3ec; margin-bottom: 0.8rem;
    }
  `;

  if (!document.getElementById('so-styles')) {
    const style = document.createElement('style');
    style.id = 'so-styles';
    style.textContent = sharedCSS;
    document.head.appendChild(style);
  }

  /* ═════════════ Shared UI builders ═════════════ */
  function getContainer() { return document.getElementById('service-options-container'); }

  function mount(iconCls, title, children) {
    const c = getContainer();
    c.textContent = '';
    c.appendChild(el('div', { class: 'so-wrap' }, [
      el('div', { class: 'so-section-label' }, [icon(iconCls), title]),
    ].concat(children, [
      el('div', { id: 'so-summary', class: 'so-summary', 'aria-live': 'polite' }),
      el('div', { id: 'so-errors', class: 'so-error-box', role: 'alert', hidden: true }),
    ])));
  }

  function group(labelText, controls, hint, forId) {
    return el('div', { class: 'so-group' }, [
      el('label', { class: 'so-label', for: forId }, [labelText]),
    ].concat(controls, [hint ? el('div', { class: 'so-hint', text: hint }) : null]));
  }

  function priceRow(label, cents) {
    return el('div', { class: 'so-price-preview' }, [el('span', { text: label }), el('span', { text: fmt(cents) })]);
  }

  function alertBox(iconCls, nodes) {
    return el('div', { class: 'so-alert' }, [icon(iconCls), el('span', {}, nodes)]);
  }

  /** −/＋ quantity control. state.qty is the source of truth. */
  function makeStepper(prefix, unitLabel, state, formatDisplay, onChange, maxQty) {
    const display = el('span', { class: 'so-qty-display', id: prefix + '-qty-display', 'aria-live': 'polite' });
    const minus = el('button', { type: 'button', class: 'so-qty-btn', id: prefix + '-minus', 'aria-label': 'Decrease ' + unitLabel }, ['−']);
    const plus  = el('button', { type: 'button', class: 'so-qty-btn', id: prefix + '-plus',  'aria-label': 'Increase ' + unitLabel }, ['+']);
    function refresh() {
      display.textContent = formatDisplay(state.qty);
      minus.disabled = state.qty <= 1;
      plus.disabled  = state.qty >= maxQty;
      onChange();
    }
    minus.addEventListener('click', function () { if (state.qty > 1)       { state.qty--; refresh(); } });
    plus.addEventListener('click',  function () { if (state.qty < maxQty) { state.qty++; refresh(); } });
    return { node: el('div', { class: 'so-qty-row' }, [minus, display, plus]), refresh: refresh };
  }

  /* ═════════════ 1. EMAIL MARKETING ═════════════
     Quantity = number of 500-send packages. One-time purchase. */
  function buildEmailMarketing() {
    const SERVICE = 'Email Marketing';
    const state = { qty: 1 };
    const subject = el('input', { class: 'so-input', id: 'em-subject', type: 'text', maxlength: '150', placeholder: 'e.g. Exclusive offer just for you 🎯' });
    const design  = el('textarea', { class: 'so-textarea', id: 'em-design', maxlength: '1000', placeholder: "Describe how you'd like the email designed — colors, layout, tone, logo placement, call-to-action text, etc." });

    const stepper = makeStepper('em', '500-send packages', state,
      (q) => q + (q === 1 ? ' package' : ' packages'), refresh, ORDER_LIMITS.emailPackages);

    mount('fas fa-envelope-open-text', 'Email Campaign Details', [
      priceRow('Price per 500-send package', PRICE_CENTS[SERVICE]),
      group('Number of 500-Send Packages', [stepper.node],
        'Each package = ' + SEND_PACKAGE_SIZE + ' email sends = ' + fmt(PRICE_CENTS[SERVICE]) + '. One-time purchase. Total updates automatically.'),
      group('Email Subject Line', [subject], 'Keep it under 60 characters for best open rates.', 'em-subject'),
      group('HTML Design Brief', [design], 'Our team will design the HTML template based on your brief.', 'em-design'),
      alertBox('fas fa-info-circle', ['HTML email templates are designed by our team at no extra cost. Please provide as much detail as possible in the brief above.']),
    ]);

    function refresh() {
      const cents = estimateCents(SERVICE, state.qty);
      updatePrice(cents);
      setSummary([
        { label: '500-send packages', value: String(state.qty) },
        { label: 'Total sends',       value: num(state.qty * SEND_PACKAGE_SIZE) },
        { label: 'Estimated total',   value: fmt(cents), strong: true },
      ]);
    }
    stepper.refresh();

    return function collect() {
      const errors = [];
      const s = subject.value.trim();
      const d = design.value.trim();
      if (s.length < 3 || s.length > 150 || /[<>\u0000-\u001f]/.test(s)) fail(errors, 'Enter an email subject line between 3 and 150 characters.', subject);
      if (d.length < 10 || d.length > 1000 || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(d)) fail(errors, 'Enter a design brief between 10 and 1,000 characters.', design);
      return {
        errors: errors, unit: '500-send package', quantity: state.qty, cents: estimateCents(SERVICE, state.qty),
        details: { packages: state.qty, subjectLine: s, designBrief: d },
      };
    };
  }

  /* ═════════════ 2. DATA SCRAPING / LEAD GENERATION ═════════════
     Quantity = number of 1,000-lead blocks. */
  function buildDataScraping() {
    const SERVICE = 'Data Scraping';
    const state = { qty: 1 };
    const niche = el('textarea', { class: 'so-textarea', id: 'ds-niche', maxlength: '1500', placeholder: 'Describe the type of contacts you need — industry, job titles, company size, country, platforms (LinkedIn, websites, etc.).' });

    const stepper = makeStepper('ds', 'leads', state,
      (q) => num(q * LEADS_PER_UNIT) + ' leads', refresh, ORDER_LIMITS.leadUnits);

    mount('fas fa-database', 'Data Scraping Details', [
      priceRow('Price per 1,000 leads', PRICE_CENTS[SERVICE]),
      group('Number of Leads Required', [stepper.node],
        'Minimum 1,000 · increases in steps of 1,000 · maximum 50,000 per order · ' + fmt(PRICE_CENTS[SERVICE]) + ' per 1,000 leads.'),
      group('Target Niche / Audience', [niche], '250–300 words recommended for best accuracy.', 'ds-niche'),
    ]);

    function refresh() {
      const cents = estimateCents(SERVICE, state.qty);
      updatePrice(cents);
      setSummary([
        { label: 'Total leads',     value: num(state.qty * LEADS_PER_UNIT) },
        { label: 'Estimated total', value: fmt(cents), strong: true },
      ]);
    }
    stepper.refresh();

    return function collect() {
      const errors = [];
      const n = niche.value.trim();
      if (n.length < 10 || n.length > 1500 || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(n)) fail(errors, 'Describe your target niche in 10–1,500 characters.', niche);
      return {
        errors: errors, unit: '1000-lead block', quantity: state.qty, cents: estimateCents(SERVICE, state.qty),
        details: { leads: state.qty * LEADS_PER_UNIT, niche: n },
      };
    };
  }

  /* ═════════════ 3. SEO SERVICES ═════════════
     Quantity = number of websites; each has its own URL. */
  function buildSEO() {
    const SERVICE = 'SEO Services';
    let seq = 0;
    const state = { sites: [{ id: ++seq, url: '', input: null }] };
    const list   = el('div', { id: 'seo-url-list' });
    const addBtn = el('button', { type: 'button', class: 'so-add-btn', id: 'seo-add-url', onclick: function () {
      if (state.sites.length < ORDER_LIMITS.seoWebsites) { state.sites.push({ id: ++seq, url: '', input: null }); renderSites(); }
    } }, [icon('fas fa-plus'), ' Add Another Website']);

    mount('fas fa-search', 'SEO Service Details', [
      alertBox('fas fa-exclamation-triangle', [
        el('strong', { text: 'Important:' }),
        ' Please contact our team before placing your SEO order to get a proper plan tailored to your website. Placing an order without consultation may lead to a mismatch of expectations.',
      ]),
      priceRow('Price per website (30 days)', PRICE_CENTS[SERVICE]),
      el('div', { class: 'so-group' }, [
        el('label', { class: 'so-label', text: 'Website URLs' }),
        list, addBtn,
        el('div', { class: 'so-hint', text: 'Each website needs its own URL. Each website = ' + fmt(PRICE_CENTS[SERVICE]) + ' for 30 days.' }),
      ]),
    ]);

    function renderSites() {
      list.textContent = '';
      state.sites.forEach(function (site, i) {
        const input = el('input', { class: 'so-input seo-url-input', type: 'url', maxlength: '2048', autocomplete: 'off',
                                    placeholder: 'https://yourwebsite.com', 'aria-label': 'Website ' + (i + 1) + ' URL' });
        input.value = site.url;
        input.addEventListener('input', function () { site.url = input.value; });
        site.input = input;
        list.appendChild(el('div', { class: 'so-url-row' }, [
          el('span', { class: 'so-hint', text: 'Website ' + (i + 1) }),
          input,
          i > 0 ? el('button', { type: 'button', class: 'so-remove-btn seo-remove', 'aria-label': 'Remove website ' + (i + 1), onclick: function () {
            state.sites = state.sites.filter(function (s) { return s.id !== site.id; });
            renderSites();
          } }, [icon('fas fa-times'), ' Remove']) : null,
        ]));
      });
      refresh();
    }

    function refresh() {
      const n = state.sites.length;
      const cents = estimateCents(SERVICE, n);
      addBtn.disabled = n >= ORDER_LIMITS.seoWebsites;
      updatePrice(cents);
      setSummary([
        { label: 'Websites',        value: n + ' × ' + fmt(PRICE_CENTS[SERVICE]) },
        { label: 'Estimated total', value: fmt(cents), strong: true },
      ]);
    }
    renderSites();

    return function collect() {
      const errors = [];
      const seen = new Set();
      const websites = [];
      state.sites.forEach(function (site, i) {
        const u = parseHttpUrl(site.url);
        if (!u) { fail(errors, 'Website ' + (i + 1) + ': enter a valid URL starting with http:// or https://.', site.input); return; }
        const k = urlKey(u);
        if (seen.has(k)) { fail(errors, 'Website ' + (i + 1) + ': this URL is already listed. Each website needs its own URL.', site.input); return; }
        seen.add(k);
        websites.push(site.url.trim());
      });
      return {
        errors: errors, unit: 'website', quantity: state.sites.length, cents: estimateCents(SERVICE, state.sites.length),
        details: { websites: websites },
      };
    };
  }

  /* ═════════════ 4. ADMINISTRATIVE SUPPORT ═════════════
     Quantity = days. Each day = 5 work hours. */
  function buildAdminSupport() {
    const SERVICE = 'Administrative Support';
    const state = { qty: 1 };
    const taskType = el('select', { class: 'so-select', id: 'as-task-type' }, [
      el('option', { value: '', text: '— Select a task type —' }),
    ].concat(TASK_TYPES.map(function (t) { return el('option', { value: t[0], text: t[1] }); })));
    const desc  = el('textarea', { class: 'so-textarea', id: 'as-desc', maxlength: '1000', placeholder: 'Describe the tasks you need completed — tools, platforms, access requirements, deadlines.' });
    const hours = el('input', { class: 'so-input', id: 'as-hours', type: 'text', maxlength: '100', placeholder: 'e.g. 9am–2pm GMT, weekdays only' });

    const stepper = makeStepper('as', 'days', state,
      (q) => q + (q === 1 ? ' day' : ' days') + ' (' + (q * HOURS_PER_DAY) + ' hrs)', refresh, ORDER_LIMITS.vaDays);

    mount('fas fa-briefcase', 'Administrative Support Details', [
      priceRow('Price per day (' + HOURS_PER_DAY + ' work hours)', PRICE_CENTS[SERVICE]),
      group('Number of Days', [stepper.node],
        'Each day = ' + HOURS_PER_DAY + ' work hours = ' + fmt(PRICE_CENTS[SERVICE]) + ' (not per hour).'),
      group('Type of Task', [taskType], null, 'as-task-type'),
      group('Task Description', [desc], 'The more detail you provide, the faster we can get started.', 'as-desc'),
      el('div', { class: 'so-group' }, [
        el('label', { class: 'so-label', for: 'as-hours' }, ['Preferred Working Hours ', el('span', { style: 'color:#8a96b0;font-weight:300;', text: '(optional)' })]),
        hours,
      ]),
    ]);

    function refresh() {
      const cents = estimateCents(SERVICE, state.qty);
      updatePrice(cents);
      setSummary([
        { label: 'Days',            value: String(state.qty) },
        { label: 'Total work hours', value: String(state.qty * HOURS_PER_DAY) },
        { label: 'Estimated total', value: fmt(cents), strong: true },
      ]);
    }
    stepper.refresh();

    return function collect() {
      const errors = [];
      const d = desc.value.trim();
      const validType = TASK_TYPES.some(function (t) { return t[0] === taskType.value; });
      if (!validType) fail(errors, 'Select a type of task.', taskType);
      if (d.length < 10 || d.length > 1000 || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(d)) fail(errors, 'Describe the tasks in 10–1,000 characters.', desc);
      if (hours.value.trim().length > 100 || /[<>\u0000-\u001f]/.test(hours.value.trim())) fail(errors, 'Preferred working hours must be 100 characters or fewer.', hours);
      return {
        errors: errors, unit: 'day', quantity: state.qty, cents: estimateCents(SERVICE, state.qty),
        details: { days: state.qty, taskType: taskType.value, taskDesc: d, preferredHours: hours.value.trim() },
      };
    };
  }

  /* ═════════════ 5. DATABASE ═════════════
     Quantity = number of 1,000-contact blocks. */
  function buildDatabase() {
    const SERVICE = 'Database';
    const state = { qty: 1 };
    const niche   = el('textarea', { class: 'so-textarea', id: 'db-niche', maxlength: '1500', placeholder: 'Describe the niche or industry — e.g. real estate agents in the USA, e-commerce store owners in the UK, healthcare professionals, etc.' });
    const country = el('input', { class: 'so-input', id: 'db-country', type: 'text', maxlength: '100', placeholder: 'e.g. USA, UK, Canada, Australia, or Worldwide' });

    const stepper = makeStepper('db', 'contacts', state,
      (q) => num(q * CONTACTS_PER_UNIT) + ' contacts', refresh, ORDER_LIMITS.databaseUnits);

    mount('fas fa-server', 'Database Order Details', [
      alertBox('fas fa-exclamation-triangle', [
        el('strong', { text: 'Important:' }),
        ' Please contact our team before ordering to confirm we have data available for your specific niche. ',
        el('strong', { text: 'Refunds are not available' }),
        ' if the order is placed without prior confirmation.',
      ]),
      priceRow('Price per 1,000 contacts', PRICE_CENTS[SERVICE]),
      group('Number of Contacts Required', [stepper.node],
        'Minimum 1,000 · increases in steps of 1,000 · maximum 50,000 per order · ' + fmt(PRICE_CENTS[SERVICE]) + ' per 1,000 ready-to-use contacts.'),
      group('Target Niche / Industry', [niche], null, 'db-niche'),
      group('Country / Region', [country], null, 'db-country'),
    ]);

    function refresh() {
      const cents = estimateCents(SERVICE, state.qty);
      updatePrice(cents);
      setSummary([
        { label: 'Total contacts',  value: num(state.qty * CONTACTS_PER_UNIT) },
        { label: 'Estimated total', value: fmt(cents), strong: true },
      ]);
    }
    stepper.refresh();

    return function collect() {
      const errors = [];
      const n = niche.value.trim();
      const c = country.value.trim();
      if (n.length < 10 || n.length > 1500 || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(n)) fail(errors, 'Describe the niche in 10–1,500 characters.', niche);
      if (c.length < 2 || c.length > 100 || /[<>\r\n\u0000-\u001f]/.test(c)) fail(errors, 'Enter a country or region in 2–100 characters.', country);
      return {
        errors: errors, unit: '1000-contact block', quantity: state.qty, cents: estimateCents(SERVICE, state.qty),
        details: { contacts: state.qty * CONTACTS_PER_UNIT, niche: n, country: c },
      };
    };
  }

  /* ═════════════ 6. SMM SERVICES ═════════════
     Quantity = number of ACCOUNTS. Every account row has its own
     platform + URL; the same platform may appear several times. */
  function buildSMM() {
    const SERVICE = 'SMM Services';
    let seq = 0;
    const newAccount = () => ({ id: ++seq, platform: '', url: '', input: null, select: null });
    const state = { accounts: [newAccount()] };
    const list   = el('div', { id: 'smm-account-list' });
    const addBtn = el('button', { type: 'button', class: 'so-add-btn', id: 'smm-add-account', onclick: function () {
      if (state.accounts.length < ORDER_LIMITS.smmAccounts) { state.accounts.push(newAccount()); renderAccounts(); }
    } }, [icon('fas fa-plus'), ' Add Another Account']);

    mount('fas fa-share-alt', 'SMM Service Details', [
      priceRow('Price per account / month', PRICE_CENTS[SERVICE]),
      el('div', { class: 'so-group' }, [
        el('label', { class: 'so-label', text: 'Social Media Accounts' }),
        list, addBtn,
        el('div', { class: 'so-hint', text: 'One account on one platform = ' + fmt(PRICE_CENTS[SERVICE]) + ' per month. You can add several accounts, including more than one on the same platform.' }),
      ]),
    ]);

    function renderAccounts() {
      list.textContent = '';
      state.accounts.forEach(function (acc, i) {
        const select = el('select', { class: 'so-select smm-platform-select', 'aria-label': 'Account ' + (i + 1) + ' platform' }, [
          el('option', { value: '', text: '— Platform —' }),
        ].concat(Object.keys(SMM_PLATFORMS).map(function (k) { return el('option', { value: k, text: SMM_PLATFORMS[k].label }); })));
        select.value = acc.platform;
        const input = el('input', { class: 'so-input smm-url-inp', type: 'url', maxlength: '2048', autocomplete: 'off',
                                    placeholder: acc.platform ? SMM_PLATFORMS[acc.platform].placeholder : 'https://…', 'aria-label': 'Account ' + (i + 1) + ' URL' });
        input.value = acc.url;
        select.addEventListener('change', function () {
          acc.platform = hasOwn(SMM_PLATFORMS, select.value) ? select.value : '';
          input.placeholder = acc.platform ? SMM_PLATFORMS[acc.platform].placeholder : 'https://…';
        });
        input.addEventListener('input', function () { acc.url = input.value; });
        acc.select = select; acc.input = input;
        list.appendChild(el('div', { class: 'so-url-row' }, [
          el('span', { class: 'so-hint', text: 'Account ' + (i + 1) }),
          el('div', { class: 'so-account-fields' }, [select, input]),
          i > 0 ? el('button', { type: 'button', class: 'so-remove-btn smm-remove-url', 'aria-label': 'Remove account ' + (i + 1), onclick: function () {
            state.accounts = state.accounts.filter(function (a) { return a.id !== acc.id; });
            renderAccounts();
          } }, [icon('fas fa-times'), ' Remove']) : null,
        ]));
      });
      refresh();
    }

    function refresh() {
      const n = state.accounts.length;
      const cents = estimateCents(SERVICE, n);
      addBtn.disabled = n >= ORDER_LIMITS.smmAccounts;
      updatePrice(cents);
      setSummary([
        { label: 'Accounts',        value: n + ' × ' + fmt(PRICE_CENTS[SERVICE]) + ' / month' },
        { label: 'Estimated total', value: fmt(cents), strong: true },
      ]);
    }
    renderAccounts();

    return function collect() {
      const errors = [];
      const seen = new Set();
      const accounts = [];
      state.accounts.forEach(function (acc, i) {
        const n = i + 1;
        if (!hasOwn(SMM_PLATFORMS, acc.platform)) { fail(errors, 'Account ' + n + ': select a platform.', acc.select); return; }
        const p = SMM_PLATFORMS[acc.platform];
        const u = parseHttpUrl(acc.url);
        if (!u) { fail(errors, 'Account ' + n + ': enter a valid ' + p.label + ' URL starting with http:// or https://.', acc.input); return; }
        if (!hostMatches(u, p.hosts)) { fail(errors, 'Account ' + n + ': the URL does not look like a ' + p.label + ' address.', acc.input); return; }
        const k = acc.platform + '|' + urlKey(u);
        if (seen.has(k)) { fail(errors, 'Account ' + n + ': this account is already listed.', acc.input); return; }
        seen.add(k);
        accounts.push({ platform: acc.platform, url: acc.url.trim() });
      });
      return {
        errors: errors, unit: 'account', quantity: state.accounts.length, cents: estimateCents(SERVICE, state.accounts.length),
        details: { accounts: accounts },
      };
    };
  }

  /* ═════════════ 7. META & GOOGLE ADS — INTEGRATION PENDING ═════════════
     Only rendered when ADS_SERVICE_NAME is set (see top of file).
     Payable amount here = management fee ONLY. The ad budget is never
     part of the total and is always sent as "pending_approval". */
  function buildAds() {
    const state = { meta: false, google: false };
    const checks = {};
    const boxes = Object.keys(ADS_PLATFORMS).map(function (key) {
      const cb = el('input', { type: 'checkbox', id: 'ads-' + key });
      cb.addEventListener('change', function () { state[key] = cb.checked; refresh(); });
      checks[key] = cb;
      return el('label', { class: 'so-check', for: 'ads-' + key }, [cb, el('span', { text: ADS_PLATFORMS[key].label + ' — ' + fmt(ADS_FEE_PER_PLATFORM_CENTS) + ' management fee' })]);
    });
    const note = el('input', { class: 'so-input', id: 'ads-budget-note', type: 'text', maxlength: '200', placeholder: 'e.g. around $500/month (optional)' });
    const ack  = el('input', { type: 'checkbox', id: 'ads-budget-ack' });

    mount('fas fa-bullhorn', 'Meta & Google Ads Details', [
      alertBox('fas fa-info-circle', [
        el('strong', { text: 'Ad budget is separate. ' }),
        'The fee below is CrackFlow\u2019s management fee only (one campaign per selected platform). Your advertising budget is additional and must be discussed and approved by CrackFlow in a pre-purchase meeting. Typing a figure here does not approve it.',
      ]),
      priceRow('Management fee per campaign / platform', ADS_FEE_PER_PLATFORM_CENTS),
      el('div', { class: 'so-group' }, [el('label', { class: 'so-label', text: 'Platforms' })].concat(boxes)),
      group('Budget you would like to discuss (not binding)', [note], 'For discussion only. It is not charged and not approved.', 'ads-budget-note'),
      el('label', { class: 'so-check', for: 'ads-budget-ack' }, [ack, el('span', { text: 'I understand the ad budget is not included in this payment and must be approved by CrackFlow before any ad spend.' })]),
    ]);

    function count() { return (state.meta ? 1 : 0) + (state.google ? 1 : 0); }
    function fee()   { return count() * ADS_FEE_PER_PLATFORM_CENTS; }
    function refresh() {
      updatePrice(fee());
      const lines = [];
      if (state.meta)   lines.push({ label: 'Meta campaign — management fee',   value: fmt(ADS_FEE_PER_PLATFORM_CENTS) });
      if (state.google) lines.push({ label: 'Google campaign — management fee', value: fmt(ADS_FEE_PER_PLATFORM_CENTS) });
      lines.push({ label: 'Management fee total', value: fmt(fee()), strong: true });
      lines.push({ label: 'Ad budget', value: 'Pending approval — not included', muted: true });
      setSummary(lines);
    }
    refresh();

    return function collect() {
      const errors = [];
      if (count() === 0) fail(errors, 'Select at least one platform (Meta and/or Google).', checks.meta);
      if (!ack.checked)  fail(errors, 'Please confirm you understand the ad budget is separate and must be approved by CrackFlow.', ack);
      const platforms = Object.keys(ADS_PLATFORMS).filter(function (k) { return state[k]; });
      return {
        errors: errors, unit: 'campaign', quantity: count(), cents: fee(),
        details: {
          platforms: platforms,
          campaigns: count(),
          adBudget: { status: 'pending_approval', approvedAmount: null, discussionNote: note.value.trim() },
        },
      };
    };
  }

  /* ═════════════ Errors ═════════════ */
  function showErrors(errors) {
    const box = document.getElementById('so-errors');
    const c = getContainer();
    if (c) c.querySelectorAll('.so-invalid').forEach(function (n) { n.classList.remove('so-invalid'); n.removeAttribute('aria-invalid'); });
    if (!box) return;
    box.textContent = '';
    if (!errors.length) { box.hidden = true; return; }
    box.appendChild(el('ul', {}, errors.map(function (e) { return el('li', { text: e.message }); })));
    box.hidden = false;
    errors.forEach(function (e) { if (e.field) { e.field.classList.add('so-invalid'); e.field.setAttribute('aria-invalid', 'true'); } });
    const first = errors.find(function (e) { return e.field; });
    if (first && typeof first.field.focus === 'function') first.field.focus();
  }

  /* ═════════════ Public API for payment.js ═════════════ */
  let current = null; // { service, collect }

  /**
   * Validates the form, shows inline errors, and returns:
   *   { valid: boolean, errors: string[], order: object|null }
   * `order` is what payment.js should submit. clientEstimate is for
   * display/diagnostics only — the backend must recompute the price.
   */
  function getOrderDetails() {
    if (!current) return { valid: false, errors: ['No service form is loaded.'], order: null };
    const r = current.collect();
    showErrors(r.errors);
    if (r.errors.length) return { valid: false, errors: r.errors.map(function (e) { return e.message; }), order: null };
    return {
      valid: true, errors: [],
      order: {
        schemaVersion: 1,
        service: current.service,
        unit: r.unit,
        quantity: r.quantity,
        details: r.details,
        clientEstimate: { currency: 'USD', totalCents: r.cents, total: (r.cents / 100).toFixed(2), estimateOnly: true },
      },
    };
  }

  window.CrackFlowServiceOptions = Object.freeze({
    getService: function () { return current ? current.service : null; },
    getOrderDetails: getOrderDetails,
    getUnitPriceCents: function (service) { return hasOwn(PRICE_CENTS, service) ? PRICE_CENTS[service] : 0; },
    estimateCents: estimateCents, // display-only helper; never sent as the order price
  });

  /* ═════════════ INIT ═════════════ */
  function getRequestedService() {
    // Used ONLY to choose which form to show — never as proof of price.
    let name = new URLSearchParams(window.location.search).get('service') || '';
    if (!name) { try { name = localStorage.getItem('selectedService') || ''; } catch (e) { name = ''; } }
    return name;
  }

  function init() {
    if (current) return; // already initialised

    const builders = {
      'Email Marketing'        : buildEmailMarketing,
      'Data Scraping'          : buildDataScraping,
      'SEO Services'           : buildSEO,
      'Administrative Support' : buildAdminSupport,
      'Database'               : buildDatabase,
      'SMM Services'           : buildSMM,
    };
    if (ADS_SERVICE_NAME) builders[ADS_SERVICE_NAME] = buildAds;

    const serviceName = getRequestedService();
    if (!hasOwn(builders, serviceName)) return;

    // Prefer a placeholder <div id="service-options-container"> in payment.html;
    // otherwise fall back to inserting before the first .form-section.
    let container = getContainer();
    if (!container) {
      const formSection = document.querySelector('.form-section');
      if (!formSection) return;
      container = el('div', { id: 'service-options-container' });
      formSection.parentNode.insertBefore(container, formSection);
    }
    // Clear the red "invalid" marker as soon as the customer edits a field.
    container.addEventListener('input',  function (e) { if (e.target.classList) { e.target.classList.remove('so-invalid'); e.target.removeAttribute('aria-invalid'); } });
    container.addEventListener('change', function (e) { if (e.target.classList) { e.target.classList.remove('so-invalid'); e.target.removeAttribute('aria-invalid'); } });

    current = { service: serviceName, collect: builders[serviceName]() };
  }

  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); }
  else { init(); }

})();