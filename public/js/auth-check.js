/*
 * CrackFlow authentication UI
 * - Populates the account dropdown on public pages.
 * - Shows the guest notice when the visitor is logged out.
 * - Provides a visual access screen on protected pages.
 *
 * IMPORTANT: UI checks are not authorization. server.js protects private HTML
 * routes and the API independently.
 */
(function (window, document) {
  'use strict';

  var AUTH_STATUS_URL = '/auth/status';
  var PROTECTED_PATHS = new Set([
    '/accountdetais.html',
    '/accountdetais',
    '/refer.html',
    '/refer',
    '/yourorders.html',
    '/yourorders'
  ]);

  function escapeHTML(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (character) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character];
    });
  }

  function getCurrentPath() {
    var path = window.location.pathname.toLowerCase().replace(/\/+$/, '');
    return path || '/';
  }

  function isProtectedPage() {
    return PROTECTED_PATHS.has(getCurrentPath());
  }

  async function getAuthStatus() {
    var response = await fetch(AUTH_STATUS_URL, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) throw new Error('Authentication request failed: HTTP ' + response.status);
    var data = await response.json();
    if (!data || typeof data.loggedIn !== 'boolean') throw new Error('Invalid authentication response.');
    return data;
  }

  function renderLoggedInDropdown(menu, user) {
    if (!menu) return;
    var userName = escapeHTML((user && user.name) || 'My Account');
    menu.innerHTML = `
      <div style="padding:0.6rem 1.2rem 0.4rem;font-size:0.75rem;color:var(--gold);letter-spacing:0.1em;text-transform:uppercase;">👤 ${userName}</div>
      <div class="dropdown-divider-gold"></div>
      <a class="dropdown-item" href="/accountdetais.html">Account Details</a>
      <a class="dropdown-item" href="/refer.html">Refer a Friend</a>
      <div class="dropdown-divider-gold"></div>
      <form method="POST" action="/auth/logout" style="margin:0;">
        <button class="dropdown-item" type="submit" style="width:100%;text-align:left;background:none;border:0;color:#e07070 !important;cursor:pointer;">Log Out</button>
      </form>
    `;
  }

  function renderGuestDropdown(menu) {
    if (!menu) return;
    menu.innerHTML = `
      <a class="dropdown-item" href="/auth/login">Log In</a>
      <a class="dropdown-item" href="/auth/signup" style="color:var(--gold-light) !important;">Sign Up</a>
    `;
  }

  function showGuestNotice(notice) {
    if (notice) notice.style.display = 'block';
  }

  function renderProtectedScreen(mode) {
    var verificationError = mode === 'verification-error';
    var heading = verificationError ? 'Unable to Verify Your Session' : 'Members Only';
    var message = verificationError
      ? 'We could not verify your login status. Please try again or log in to continue.'
      : 'You need to be logged in to access this page. Please log in or create a free account to continue.';

    document.body.innerHTML = `
      <main style="min-height:100vh;background:#0b1426;display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:'Jost',sans-serif;text-align:center;padding:2rem;">
        <section style="background:rgba(19,32,64,0.9);border:1px solid rgba(201,168,76,0.3);border-radius:16px;padding:3rem 2.5rem;max-width:440px;width:100%;">
          <div aria-hidden="true" style="font-size:2.5rem;margin-bottom:1rem;">🔒</div>
          <h1 style="font-family:'Cormorant Garamond',serif;color:#fff;font-size:1.8rem;font-weight:500;margin-bottom:.8rem;">${heading}</h1>
          <p style="color:#8a96b0;font-size:.9rem;line-height:1.7;margin-bottom:2rem;">${message}</p>
          <a href="/auth/login" style="display:inline-block;padding:.8rem 2rem;background:linear-gradient(135deg,#c9a84c,#e8c97a);color:#0b1426;font-size:.75rem;font-weight:600;letter-spacing:.15em;text-transform:uppercase;border-radius:8px;text-decoration:none;margin-right:.8rem;margin-bottom:.5rem;">Log In</a>
          <a href="/auth/signup" style="display:inline-block;padding:.78rem 1.8rem;border:1px solid rgba(201,168,76,.35);color:#e8c97a;font-size:.75rem;font-weight:500;letter-spacing:.15em;text-transform:uppercase;border-radius:8px;text-decoration:none;margin-bottom:.5rem;">Sign Up</a>
          <div style="margin-top:1.5rem;"><a href="/" style="color:#8a96b0;font-size:.8rem;text-decoration:none;letter-spacing:.05em;">← Back to Home</a></div>
        </section>
      </main>
    `;
  }

  async function initAuthUI() {
    var menu = document.getElementById('user-dropdown-menu');
    var notice = document.getElementById('auth-notice');
    var protectedPage = isProtectedPage();
    try {
      var auth = await getAuthStatus();
      if (auth.loggedIn) {
        renderLoggedInDropdown(menu, auth.user);
        if (notice) notice.style.display = 'none';
        return;
      }
      if (protectedPage) return renderProtectedScreen('logged-out');
      renderGuestDropdown(menu);
      showGuestNotice(notice);
    } catch (error) {
      console.warn('Auth check failed:', error);
      if (!protectedPage) {
        renderGuestDropdown(menu);
        showGuestNotice(notice);
        return;
      }
      renderProtectedScreen('verification-error');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAuthUI, { once: true });
  } else {
    initAuthUI();
  }
})(window, document);
