/* =============================================
   CrackFlow service landing pages — service-page.js
   Shared by every service page. Responsibilities:
   - Handle .sp-order-btn[data-service] clicks.
   - Check the existing session via GET /auth/status.
   - Logged in  -> go to the EXISTING /payment.html?service=<identifier>.
   - Logged out -> inline message with Log In (return path via ?next=) and Sign Up links.
   - Show loading and error states inline (no alert()).
   - Prevent duplicate clicks.
   - Replace a portfolio image that fails to load with a clean fallback.

   No price is read, stored or sent here. payment.html / service-options.js collect
   the details and POST /orders/place, where the server calculates the price.
   ============================================= */
(function () {
  'use strict';

  var STATUS_URL = '/auth/status';
  var LOGIN_URL = '/auth/login';
  var SIGNUP_URL = '/auth/signup';
  var PAYMENT_URL = '/payment.html';

  // Canonical identifiers confirmed in server.js (SERVICE_IDS).
  // Meta & Google Ads is deliberately absent: its identifier is not defined yet.
  var SERVICES = Object.freeze([
    'SEO Services', 'SMM Services', 'Email Marketing',
    'Data Scraping', 'Database', 'Administrative Support'
  ]);

  var pending = false;

  function paymentPath(service) {
    return PAYMENT_URL + '?service=' + encodeURIComponent(service);
  }

  function statusBox(button) {
    var group = button.closest('[data-order-group]');
    return group ? group.querySelector('[data-order-status]') : null;
  }

  function hideBox(box) {
    if (!box) return;
    box.hidden = true;
    box.textContent = '';
  }

  function showBox(box, isError, message, links) {
    if (!box) return;
    box.textContent = '';
    box.className = 'sp-status' + (isError ? ' sp-status--error' : '');
    box.appendChild(document.createTextNode(message));
    (links || []).forEach(function (link) {
      var a = document.createElement('a');
      a.href = link.href;
      a.textContent = link.text;
      box.appendChild(a);
    });
    box.hidden = false;
  }

  function setBusy(busy) {
    document.querySelectorAll('.sp-order-btn').forEach(function (button) {
      if (busy) {
        if (!button.dataset.label) button.dataset.label = button.textContent;
        button.textContent = 'Checking your login\u2026';
        button.setAttribute('aria-busy', 'true');
        button.setAttribute('aria-disabled', 'true');
      } else {
        if (button.dataset.label) button.textContent = button.dataset.label;
        button.removeAttribute('aria-busy');
        button.removeAttribute('aria-disabled');
      }
    });
  }

  async function onOrderClick(button) {
    if (pending) return;
    var service = button.getAttribute('data-service');
    var box = statusBox(button);
    hideBox(box);

    if (SERVICES.indexOf(service) === -1) {
      showBox(box, true, 'This service cannot be ordered online yet. Please contact CrackFlow to arrange it.',
        [{ href: 'contact.html', text: 'Contact CrackFlow' }]);
      return;
    }

    pending = true;
    setBusy(true);
    var navigating = false;

    try {
      var response = await fetch(STATUS_URL, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var data = await response.json();
      if (!data || typeof data.loggedIn !== 'boolean') throw new Error('Invalid response');

      if (data.loggedIn) {
        navigating = true;
        showBox(box, false, 'Taking you to the order page\u2026');
        window.location.assign(paymentPath(service));
        return;
      }

      showBox(box, false, 'Please log in to place your order. New customers can sign up first, then return to this page.', [
        { href: LOGIN_URL + '?next=' + encodeURIComponent(paymentPath(service)), text: 'Log in' },
        { href: SIGNUP_URL, text: 'Sign up' }
      ]);
    } catch (error) {
      console.warn('Order login check failed:', error);
      showBox(box, true, 'We could not check your login status. Check your connection and try again.');
    } finally {
      if (!navigating) {
        pending = false;
        setBusy(false);
      }
    }
  }

  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    var button = target.closest('.sp-order-btn');
    if (!button) return;
    event.preventDefault();
    onOrderClick(button);
  });

  // Back/forward cache: restore a usable page if the visitor returns from checkout.
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted) return;
    pending = false;
    setBusy(false);
    document.querySelectorAll('[data-order-status]').forEach(hideBox);
  });

  // Portfolio images: swap a failed image for a text fallback so no broken icon shows.
  function applyFallback(img) {
    var holder = img.closest('.sp-work-media');
    if (!holder || holder.classList.contains('sp-work-media--fallback')) return;
    var label = img.getAttribute('data-fallback-label') || 'Preview unavailable';
    holder.classList.add('sp-work-media--fallback');
    img.remove();
    holder.appendChild(document.createTextNode(label));
  }

  document.querySelectorAll('img[data-sp-img]').forEach(function (img) {
    if (img.complete && img.naturalWidth === 0) {
      applyFallback(img);
    } else {
      img.addEventListener('error', function () { applyFallback(img); }, { once: true });
    }
  });
})();