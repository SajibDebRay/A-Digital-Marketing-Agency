/* =============================================
   Cr@ckFlow Payment Page — payment.js
   Manual Skrill payment workflow.

   Integration contract:
   - service-options.js validates and collects service details.
   - This file sends only contact details, canonical service name,
     normalized service details, and an optional Skrill reference.
   - The server is the sole authority for price and order status.
   ============================================= */

document.addEventListener('DOMContentLoaded', function () {
  'use strict';

  const SKRILL_EMAIL = 'sajibroyal57@gmail.com';
  const WHATSAPP_NUM = '8801753565232';
  const LOGIN_URL = '/auth/login';
  const ORDERS_URL = '/yourorders.html';

  const serviceDescriptions = Object.freeze({
    'Email Marketing': 'Grow your business via targeted email campaigns. Each package includes 500 email sends, newsletter design, and software management. One-time purchase.',
    'Data Scraping': 'B2B and B2C leads — 1,000 leads per block: emails, phone numbers (if available), and LinkedIn profiles.',
    'SEO Services': 'Search engine optimisation for your website. Rank higher, drive organic growth, and turn clicks into customers. 30 days per website.',
    'Administrative Support': 'Virtual assistant service (5 work hours per day). Includes WordPress management, real estate listing, and Excel data entry.',
    'Database': 'Promote your business with a targeted database — 1,000 ready-to-use contacts per block, with company information.',
    'SMM Services': 'Social media management and marketing per account, per month. Each account has its own platform and URL.',
  });

  const optionsApi = window.CrackFlowServiceOptions || null;
  const query = new URLSearchParams(window.location.search);
  let storedService = '';
  try { storedService = localStorage.getItem('selectedService') || ''; } catch (e) { /* storage unavailable */ }
  const serviceName = (optionsApi && optionsApi.getService && optionsApi.getService()) || query.get('service') || storedService || '';
  const serviceKnown = Object.prototype.hasOwnProperty.call(serviceDescriptions, serviceName);

  function setText(id, value) {
    const node = document.getElementById(id);
    if (node) node.textContent = value == null ? '' : String(value);
  }

  function getVal(id) {
    const node = document.getElementById(id);
    return node ? String(node.value || '').trim() : '';
  }

  function markInvalid(id, message) {
    const node = document.getElementById(id);
    if (!node) return;
    node.classList.add('is-invalid');
    const group = node.closest('.form-group');
    const feedback = group && group.querySelector('.invalid-feedback');
    if (feedback) {
      if (message) feedback.textContent = message;
      feedback.classList.add('show-feedback');
    }
    node.setAttribute('aria-invalid', 'true');
  }

  function markValid(id) {
    const node = document.getElementById(id);
    if (!node) return;
    node.classList.remove('is-invalid');
    node.removeAttribute('aria-invalid');
    const group = node.closest('.form-group');
    const feedback = group && group.querySelector('.invalid-feedback');
    if (feedback) feedback.classList.remove('show-feedback');
  }

  function validName(value) {
    return /^[\p{L}\p{M}][\p{L}\p{M}'’ .\-]{1,49}$/u.test(value);
  }

  function validEmail(value) {
    return value.length <= 254 && /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]+$/.test(value);
  }

  function validPhone(value) {
    return !value || /^\+?[0-9][0-9 ()\-.]{4,24}$/.test(value);
  }

  function validSkrillReference(value) {
    return !value || /^[A-Za-z0-9._\-#]{3,64}$/.test(value);
  }

  setText('serviceName', serviceKnown ? serviceName : 'Service not found');
  setText('serviceDesc', serviceKnown
    ? serviceDescriptions[serviceName]
    : 'We could not identify the service you selected. Please return to Pricing and choose a service.');

  const skrillEmailNode = document.getElementById('skrill-display-email');
  if (skrillEmailNode) skrillEmailNode.textContent = SKRILL_EMAIL;

  // Clearly label the browser-calculated total as an estimate.
  const summary = document.querySelector('.order-summary');
  if (summary && !document.getElementById('estimate-note')) {
    const note = document.createElement('p');
    note.id = 'estimate-note';
    note.style.cssText = 'font-size:0.72rem;color:#8a96b0;margin:0.6rem 0 0;line-height:1.5;';
    note.textContent = 'Estimated total. The final amount is calculated by our server when you place your order.';
    summary.appendChild(note);
  }

  // Restore only customer convenience fields; never restore an order price.
  ['firstName', 'lastName', 'email', 'phone'].forEach(function (id) {
    const key = 'saved' + id.charAt(0).toUpperCase() + id.slice(1);
    const node = document.getElementById(id);
    try {
      if (node && localStorage.getItem(key)) node.value = localStorage.getItem(key);
    } catch (e) { /* storage unavailable */ }
  });

  function validateContactForm() {
    let valid = true;
    const checks = [
      ['firstName', validName, 'Enter a valid first name (2–50 characters).'],
      ['lastName', validName, 'Enter a valid last name (2–50 characters).'],
      ['email', validEmail, 'Enter a valid email address.'],
      ['phone', validPhone, 'Enter a valid phone number or leave it blank.'],
      ['skrillRef', validSkrillReference, 'Enter a valid Skrill transaction ID or leave it blank.'],
    ];

    checks.forEach(function (item) {
      const id = item[0];
      const node = document.getElementById(id);
      // Skrill reference is optional and its input may be absent on older HTML.
      if (!node && (id === 'phone' || id === 'skrillRef')) return;
      const value = getVal(id);
      if (!item[1](value)) {
        markInvalid(id, item[2]);
        valid = false;
      } else {
        markValid(id);
      }
    });

    if (!valid) {
      const first = document.querySelector('.is-invalid');
      if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return valid;
  }

  ['firstName', 'lastName', 'email', 'phone', 'skrillRef'].forEach(function (id) {
    const node = document.getElementById(id);
    if (!node) return;
    node.addEventListener('blur', validateContactForm);
    node.addEventListener('input', function () {
      if (node.classList.contains('is-invalid')) validateContactForm();
    });
  });

  function getErrorBox() {
    let box = document.getElementById('order-error');
    if (!box) {
      box = document.createElement('div');
      box.id = 'order-error';
      box.setAttribute('role', 'alert');
      box.setAttribute('aria-live', 'assertive');
      box.style.cssText = 'display:none;margin:0 0 1rem;padding:0.8rem 1rem;border-radius:8px;' +
        'border:1px solid rgba(224,112,112,0.5);background:rgba(224,112,112,0.1);color:#f0b4b4;' +
        'font-size:0.82rem;line-height:1.6;';
      const button = document.getElementById('proceedBtn');
      if (button && button.parentNode) button.parentNode.insertBefore(box, button);
    }
    return box;
  }

  function clearError() {
    const box = document.getElementById('order-error');
    if (box) {
      box.style.display = 'none';
      box.textContent = '';
    }
  }

  function showError(message, items, link) {
    const box = getErrorBox();
    box.textContent = '';
    const heading = document.createElement('div');
    heading.style.fontWeight = '600';
    heading.textContent = message;
    box.appendChild(heading);

    if (Array.isArray(items) && items.length) {
      const list = document.createElement('ul');
      list.style.cssText = 'margin:0.4rem 0 0;padding-left:1.2rem;';
      items.forEach(function (item) {
        const li = document.createElement('li');
        li.textContent = String(item);
        list.appendChild(li);
      });
      box.appendChild(list);
    }

    if (link && link.href) {
      const anchor = document.createElement('a');
      anchor.href = link.href;
      anchor.textContent = link.text || 'Open link';
      anchor.style.cssText = 'display:inline-block;margin-top:0.5rem;color:#e8c97a;text-decoration:underline;';
      box.appendChild(anchor);
    }

    box.style.display = 'block';
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function handleFailure(status, data) {
    const serverMessage = data && typeof data.message === 'string' ? data.message.slice(0, 300) : '';
    const code = data && data.code;

    if (status === 401 || code === 'AUTH_REQUIRED') {
      showError('Please log in to place your order. Your session may have expired.', null,
        { href: LOGIN_URL, text: 'Log in' });
      return;
    }
    if (status === 409 || code === 'DUPLICATE_ORDER') {
      showError(serverMessage || 'This order was already submitted.', null,
        { href: ORDERS_URL, text: 'View Your Orders' });
      return;
    }
    if (code === 'VALIDATION_FAILED' && data && Array.isArray(data.errors)) {
      const messages = data.errors.slice(0, 12)
        .map(function (error) { return error && typeof error.message === 'string' ? error.message.slice(0, 200) : ''; })
        .filter(Boolean);
      showError(serverMessage || 'Please correct the following details:', messages);
      return;
    }
    if (status === 400 || status === 403 || status === 413 || status === 415) {
      showError(serverMessage || 'We could not accept this order. Refresh the page and try again.');
      return;
    }
    if (status === 429) {
      showError('Too many attempts. Please wait a moment and try again.');
      return;
    }
    showError('Something went wrong on our side. Your order was not confirmed. Please try again in a moment.');
  }

  let submitting = false;
  let orderPlaced = false;

  function setBusy(isBusy) {
    const button = document.getElementById('proceedBtn');
    if (!button) return;
    const buttonText = button.querySelector('.btn-text');
    const buttonLoading = button.querySelector('.btn-loading');
    if (buttonText) buttonText.style.display = isBusy ? 'none' : '';
    if (buttonLoading) buttonLoading.style.display = isBusy ? 'inline-flex' : 'none';
    button.disabled = isBusy || orderPlaced;
    button.setAttribute('aria-busy', isBusy ? 'true' : 'false');
  }

  function showConfirmation(responseData, skrillReference) {
    const order = responseData.order || {};
    const orderId = String(responseData.orderId || order.id || '');
    const amount = order.amount != null ? '$' + String(order.amount) : 'See Your Orders';
    const fullName = [order.firstName, order.lastName].filter(Boolean).join(' ');

    setText('confirm-service', order.service || serviceName);
    setText('confirm-price', amount);
    setText('confirm-order-id', orderId);
    setText('confirm-name', fullName);
    setText('confirm-email', order.email || '');

    const priceNode = document.getElementById('confirm-price');
    const summaryNode = priceNode && priceNode.parentNode && priceNode.parentNode.parentNode;
    if (summaryNode) {
      const oldBreakdown = document.getElementById('confirm-breakdown');
      if (oldBreakdown) oldBreakdown.remove();
      if (Array.isArray(order.lineItems) && order.lineItems.length) {
        const breakdown = document.createElement('div');
        breakdown.id = 'confirm-breakdown';
        breakdown.style.cssText = 'margin-top:0.5rem;padding-top:0.5rem;border-top:1px solid rgba(201,168,76,0.2);font-size:0.78rem;';
        order.lineItems.forEach(function (item) {
          const row = document.createElement('div');
          row.textContent = String(item.quantity) + ' × ' + String(item.description) +
            ' @ $' + String(item.unitPrice) + ' = $' + String(item.total);
          breakdown.appendChild(row);
        });
        summaryNode.appendChild(breakdown);
      }
    }

    const subtitle = document.querySelector('#confirmationModal .result-sub');
    if (subtitle) {
      let note = document.getElementById('confirm-status-note');
      if (!note) {
        note = document.createElement('p');
        note.id = 'confirm-status-note';
        note.style.cssText = 'font-size:0.8rem;color:#e8c97a;margin:-0.4rem 0 1.2rem;line-height:1.6;';
        subtitle.parentNode.insertBefore(note, subtitle.nextSibling);
      }
      note.textContent = order.paymentVerified === true
        ? 'Your payment has been verified.'
        : 'Status: awaiting your payment. We start work only after we receive and verify the exact amount.';
    }

    const whatsappMessage = encodeURIComponent(
      'Hi Cr@ckFlow! 👋\n\n' +
      "I've placed an order.\n\n" +
      'Order details\n' +
      'Service: ' + (order.service || serviceName) + '\n' +
      'Amount: ' + amount + '\n' +
      'Order ID: ' + orderId + '\n' +
      'Name: ' + fullName + '\n' +
      'Email: ' + (order.email || '') + '\n' +
      (skrillReference ? 'Skrill transaction ID: ' + skrillReference + '\n' : '') +
      '\nSkrill account: ' + SKRILL_EMAIL + '\n\n' +
      'I will send my payment screenshot in this chat after completing the Skrill payment.'
    );
    const whatsappButton = document.getElementById('confirm-whatsapp-btn');
    if (whatsappButton) {
      whatsappButton.href = 'https://wa.me/' + WHATSAPP_NUM + '?text=' + whatsappMessage;
      whatsappButton.target = '_blank';
      whatsappButton.rel = 'noopener noreferrer';
    }

    if (window.jQuery && window.jQuery.fn && window.jQuery.fn.modal) {
      window.jQuery('#confirmationModal').modal('show');
    }
  }

  window.handlePayment = async function handlePayment() {
    if (submitting || orderPlaced) return;
    clearError();

    if (!serviceKnown) {
      showError('We could not identify your selected service. Please return to Pricing.', null,
        { href: '/pricing.html', text: 'Back to Pricing' });
      return;
    }

    if (!optionsApi || typeof optionsApi.getOrderDetails !== 'function') {
      showError('The service form could not be loaded. Please refresh the page and try again.');
      return;
    }

    if (!validateContactForm()) return;

    // The meeting acknowledgement is required on the browser and again should
    // be verified by the server against a real meeting/approval record.
    const meetingAck = document.getElementById('meetingAck');
    const meetingAckError = document.getElementById('meetingAckError');
    if (!meetingAck || !meetingAck.checked) {
      if (meetingAckError) meetingAckError.hidden = false;
      showError('Please confirm the pre-purchase meeting acknowledgement before submitting your order.');
      if (meetingAck) {
        meetingAck.focus();
        meetingAck.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }
    if (meetingAckError) meetingAckError.hidden = true;

    const serviceResult = optionsApi.getOrderDetails();
    if (!serviceResult || serviceResult.valid !== true || !serviceResult.order || !serviceResult.order.details) {
      const errors = serviceResult && Array.isArray(serviceResult.errors) ? serviceResult.errors : [];
      showError('Please correct the service details before placing your order.', errors.slice(0, 12));
      return;
    }

    const skrillReference = getVal('skrillRef');
    const payload = {
      firstName: getVal('firstName'),
      lastName: getVal('lastName'),
      email: getVal('email'),
      phone: getVal('phone'),
      service: serviceResult.order.service,
      details: serviceResult.order.details,
      meetingAcknowledged: true,
    };
    if (skrillReference) payload.skrillReference = skrillReference;

    submitting = true;
    setBusy(true);

    try {
      const response = await fetch('/orders/place', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      let data = null;
      try { data = await response.json(); } catch (e) { data = null; }

      if (!response.ok || !data || data.success !== true || !data.order) {
        handleFailure(response.status, data);
        return;
      }

      orderPlaced = true;
      const saveInfo = document.getElementById('saveInfo');
      if (saveInfo && saveInfo.checked) {
        try {
          localStorage.setItem('savedFirstName', payload.firstName);
          localStorage.setItem('savedLastName', payload.lastName);
          localStorage.setItem('savedEmail', payload.email);
          localStorage.setItem('savedPhone', payload.phone);
        } catch (e) { /* storage unavailable */ }
      }
      try {
        localStorage.removeItem('selectedService');
        localStorage.removeItem('selectedPrice');
      } catch (e) { /* storage unavailable */ }

      showConfirmation(data, skrillReference);

    } catch (error) {
      showError('Network error. Check your connection. If you are unsure whether your order was saved, check Your Orders before submitting again.',
        null, { href: ORDERS_URL, text: 'View Your Orders' });
    } finally {
      submitting = false;
      setBusy(false);
    }
  };

  // Payment-page summary and submit wiring live here, avoiding a second inline
  // script in payment.html. Figures displayed in the browser are estimates.
  function formatMoneyCents(cents) {
    return '$' + (cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function formatCount(value) {
    return Number(value).toLocaleString('en-US');
  }

  function updatePaymentSummary() {
    setText('summaryService', serviceName || '—');
    const serviceProblem = document.getElementById('serviceProblem');
    if (serviceProblem) serviceProblem.hidden = serviceKnown;

    const unitPriceCents = optionsApi && typeof optionsApi.getUnitPriceCents === 'function'
      ? optionsApi.getUnitPriceCents(serviceName)
      : 0;
    const totalNode = document.getElementById('totalDue');
    const totalText = totalNode ? totalNode.textContent : '';
    const totalNumber = Number.parseFloat(String(totalText).replace(/[^0-9.]/g, ''));
    const totalCents = Number.isFinite(totalNumber) ? Math.round(totalNumber * 100) : 0;
    const quantity = unitPriceCents > 0 && totalCents > 0
      ? Math.max(1, Math.round(totalCents / unitPriceCents))
      : 0;

    let quantityLabel = '—';
    let unitLabel = '—';
    if (quantity > 0) {
      switch (serviceName) {
        case 'SEO Services':
          quantityLabel = quantity + (quantity === 1 ? ' website (30 days)' : ' websites (30 days each)');
          unitLabel = formatMoneyCents(unitPriceCents) + ' per website';
          break;
        case 'SMM Services':
          quantityLabel = quantity + (quantity === 1 ? ' account (1 month)' : ' accounts (1 month)');
          unitLabel = formatMoneyCents(unitPriceCents) + ' per account per month';
          break;
        case 'Email Marketing':
          quantityLabel = quantity + (quantity === 1 ? ' package = ' : ' packages = ') + formatCount(quantity * 500) + ' sends';
          unitLabel = formatMoneyCents(unitPriceCents) + ' per 500 sends';
          break;
        case 'Data Scraping':
          quantityLabel = formatCount(quantity * 1000) + ' leads';
          unitLabel = formatMoneyCents(unitPriceCents) + ' per 1,000 leads';
          break;
        case 'Database':
          quantityLabel = formatCount(quantity * 1000) + ' contacts';
          unitLabel = formatMoneyCents(unitPriceCents) + ' per 1,000 contacts';
          break;
        case 'Administrative Support':
          quantityLabel = quantity + (quantity === 1 ? ' day' : ' days') + ' (' + (quantity * 5) + ' hours)';
          unitLabel = formatMoneyCents(unitPriceCents) + ' per day (5 hours)';
          break;
      }
    }
    setText('summaryQty', quantityLabel);
    setText('summaryUnit', unitLabel);

    const summaryNote = document.getElementById('summaryNote');
    if (summaryNote) {
      summaryNote.textContent = 'This is an estimate based on your selected options. The server calculates the order amount. Any final scope or amount discussed in your meeting must be confirmed before payment.';
    }
  }

  updatePaymentSummary();
  const totalNode = document.getElementById('totalDue');
  if (totalNode && typeof MutationObserver !== 'undefined') {
    const summaryObserver = new MutationObserver(updatePaymentSummary);
    summaryObserver.observe(totalNode, { childList: true, characterData: true, subtree: true });
  }

  const meetingAck = document.getElementById('meetingAck');
  const meetingAckError = document.getElementById('meetingAckError');
  if (meetingAck && meetingAckError) {
    meetingAck.addEventListener('change', function () {
      if (meetingAck.checked) meetingAckError.hidden = true;
    });
  }

  const proceedButton = document.getElementById('proceedBtn');
  if (proceedButton) {
    proceedButton.addEventListener('click', function () {
      if (!serviceKnown || !optionsApi) {
        showError('We could not load your selected service. Please return to Pricing and select it again.', null,
          { href: '/pricing.html', text: 'Back to Pricing' });
        return;
      }
      if (!meetingAck || !meetingAck.checked) {
        if (meetingAckError) meetingAckError.hidden = false;
        if (meetingAck) {
          meetingAck.focus();
          meetingAck.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }
      window.handlePayment();
    });
  }
});
