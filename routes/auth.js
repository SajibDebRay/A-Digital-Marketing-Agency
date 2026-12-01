// routes/auth.js
// Session-safe authentication, email verification, password reset and logout.

const express = require('express');
const router = express.Router();
const path = require('path');
const User = require('../models/User');
const generateCode = require('../utils/generatecode');
const { sendVerificationEmail } = require('../utils/sendMailer');

const MAX_CODE_ATTEMPTS = 5;
const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',').map(v => v.trim()).filter(Boolean).map(v => {
    try { return new URL(v).origin; } catch (e) { return ''; }
  }).filter(Boolean);

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function validEmail(value) {
  return value.length <= 254 && /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]+$/.test(value);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Accepts only a same-origin relative path (e.g. /payment.html?service=SEO%20Services).
// Rejects absolute URLs, protocol-relative URLs (//evil.com), backslashes,
// control characters and anything under /auth/ (prevents login loops).
function safeNextPath(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v.length > 300) return null;
  if (v[0] !== '/' || v[1] === '/' || v[1] === '\\') return null;
  if (/[\u0000-\u001f\u007f\\]/.test(v)) return null;
  let parsed;
  try { parsed = new URL(v, 'http://crackflow.invalid'); } catch (e) { return null; }
  if (parsed.origin !== 'http://crackflow.invalid') return null;
  const lowerPath = parsed.pathname.toLowerCase();
  if (lowerPath === '/auth' || lowerPath.startsWith('/auth/')) return null;
  return parsed.pathname + parsed.search;
}

async function findUserByEmail(email, projection) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  let query = User.findOne({ email: normalized });
  if (projection) query = query.select(projection);
  let user = await query;
  if (user) return user;
  // Compatibility for accounts created before email lower-casing was enforced.
  query = User.findOne({ email: new RegExp('^' + escapeRegExp(normalized) + '$', 'i') });
  if (projection) query = query.select(projection);
  return query;
}

function sameOriginRequest(req) {
  const origin = req.get('origin');
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (ALLOWED_ORIGINS.includes(parsed.origin)) return true;
    const requestOrigin = `${req.protocol}://${req.get('host')}`;
    return parsed.origin === new URL(requestOrigin).origin;
  } catch (e) {
    return false;
  }
}

function requireSameOrigin(req, res, next) {
  if (!sameOriginRequest(req)) {
    return res.status(403).json({ success: false, message: 'This request could not be verified. Refresh the page and try again.' });
  }
  return next();
}

// Small per-process limiter. For multiple application replicas, use a shared limiter.
function rateLimit({ windowMs, max, message = 'Too many requests. Please try again later.' }) {
  const hits = new Map();
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, item] of hits) if (item.resetAt <= now) hits.delete(key);
  }, Math.min(windowMs, 60 * 1000));
  if (cleanup.unref) cleanup.unref();

  return (req, res, next) => {
    const now = Date.now();
    const key = String(req.ip || 'unknown').slice(0, 100);
    let item = hits.get(key);
    if (!item || item.resetAt <= now) item = { count: 0, resetAt: now + windowMs };
    item.count += 1;
    hits.set(key, item);

    if (hits.size > 10000) {
      for (const [storedKey, storedItem] of hits) {
        if (storedItem.resetAt <= now) hits.delete(storedKey);
      }
    }
    if (item.count > max) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((item.resetAt - now) / 1000))));
      return res.status(429).json({ success: false, message });
    }
    return next();
  };
}

const signupLimiter = rateLimit({ windowMs: WINDOW_MS, max: 8 });
const loginLimiter = rateLimit({ windowMs: WINDOW_MS, max: 15 });
const sendCodeLimiter = rateLimit({ windowMs: WINDOW_MS, max: 8 });
const verifyCodeLimiter = rateLimit({ windowMs: WINDOW_MS, max: 25 });
const resetPasswordLimiter = rateLimit({ windowMs: WINDOW_MS, max: 5 });

const lastCodeSent = new Map();
function isCoolingDown(email) {
  const last = lastCodeSent.get(email);
  return Boolean(last && Date.now() - last < RESEND_COOLDOWN_MS);
}
function markCodeSent(email) {
  const now = Date.now();
  if (lastCodeSent.size > 5000) {
    for (const [key, timestamp] of lastCodeSent) {
      if (now - timestamp >= RESEND_COOLDOWN_MS) lastCodeSent.delete(key);
    }
  }
  lastCodeSent.set(email, now);
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(err => err ? reject(err) : resolve());
  });
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save(err => err ? reject(err) : resolve());
  });
}

function destroySession(req) {
  return new Promise((resolve, reject) => {
    if (!req.session) return resolve();
    req.session.destroy(err => err ? reject(err) : resolve());
  });
}

async function startVerification(req, user, purpose) {
  const code = String(generateCode()).trim();
  const email = normalizeEmail(user.email);

  req.session.pendingUserId = purpose === 'signup' ? String(user._id) : null;
  req.session.verificationPurpose = purpose;
  req.session.codeVerified = false;
  req.session.codeAttempts = 0;
  req.session.verificationCode = code;
  req.session.verificationEmail = email;
  req.session.codeExpiresAt = Date.now() + CODE_TTL_MS;

  try {
    await sendVerificationEmail(email, code);
    markCodeSent(email);
  } catch (error) {
    req.session.verificationCode = null;
    req.session.codeExpiresAt = null;
    throw error;
  }
}

router.get('/signup', (req, res) => {
  res.sendFile('signup.html', { root: path.join(__dirname, '../public') });
});

router.get('/login', (req, res) => {
  res.sendFile('login.html', { root: path.join(__dirname, '../public') });
});

router.post('/signup', requireSameOrigin, signupLimiter, async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const email = normalizeEmail(req.body?.email);
  const password = req.body?.password;

  if (typeof req.body?.username !== 'string' || username.length < 3 || username.length > 40 || !/^[\p{L}\p{M}0-9_. -]+$/u.test(username)) {
    return res.status(400).json({ success: false, message: 'Username must be 3–40 characters and use letters, numbers, spaces, dots, underscores or hyphens.' });
  }
  if (!validEmail(email)) {
    return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return res.status(400).json({ success: false, message: 'Password must be between 8 and 128 characters.' });
  }

  try {
    const existing = await findUserByEmail(email);
    if (existing) return res.status(409).json({ success: false, message: 'An account already exists for this email address. Please log in.' });

    const user = new User({ username, email, password, verified: false });
    await user.save();

    try {
      await startVerification(req, user, 'signup');
      await saveSession(req);
    } catch (mailError) {
      console.error('Signup verification email failed:', mailError && mailError.message);
      return res.status(503).json({ success: false, message: 'Your account was created, but the verification email could not be sent. Please try logging in to request another code.' });
    }

    return res.json({
      success: true,
      message: 'Account created. Check your email for a verification code.',
      redirect: '/vcode.html',
    });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(409).json({ success: false, message: 'An account already exists for this email address. Please log in.' });
    }
    console.error('Signup error:', error && error.message);
    return res.status(500).json({ success: false, message: 'We could not create your account. Please try again.' });
  }
});

router.post('/login', requireSameOrigin, loginLimiter, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = req.body?.password;
  if (!validEmail(email) || typeof password !== 'string' || password.length > 128) {
    return res.status(400).json({ success: false, message: 'Invalid email or password.' });
  }

  try {
    const user = await findUserByEmail(email, '+password');
    if (!user || !(await user.comparePassword(password))) {
      return res.status(400).json({ success: false, message: 'Invalid email or password.' });
    }

    if (user.verified === false) {
      if (isCoolingDown(email)) {
        return res.status(429).json({ success: false, message: 'A verification code was sent recently. Please wait before requesting another.' });
      }
      try {
        await startVerification(req, user, 'signup');
        await saveSession(req);
      } catch (mailError) {
        console.error('Login verification email failed:', mailError && mailError.message);
        return res.status(503).json({ success: false, message: 'We could not send your verification email. Please try again shortly.' });
      }
      return res.status(403).json({
        success: false,
        message: 'Please verify your email first. We sent you a new code.',
        redirect: '/vcode.html',
      });
    }

    // Rotate the session ID after authentication to prevent session fixation.
    await regenerateSession(req);
    req.session.userId = String(user._id);
    await saveSession(req);

        const next = safeNextPath(req.body && req.body.next);
    return res.json({ success: true, message: 'Welcome back!', redirect: next || '/' });
  } catch (error) {
    console.error('Login error:', error && error.message);
    return res.status(500).json({ success: false, message: 'We could not log you in. Please try again.' });
  }
});

// Logout is POST-only. A GET request must never destroy a customer's session.
router.post('/logout', requireSameOrigin, async (req, res) => {
  try {
    await destroySession(req);
    res.clearCookie('connect.sid', {
      path: '/',
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
    });
    return res.redirect(303, '/');
  } catch (error) {
    console.error('Logout error:', error && error.message);
    return res.status(500).send('Could not log out. Please try again.');
  }
});

router.get('/logout', (req, res) => {
  res.set('Allow', 'POST');
  return res.status(405).send('Use the logout button to sign out.');
});

router.get('/me', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!req.session?.userId) return res.status(401).json({ message: 'Not authenticated' });
  try {
    const user = await User.findById(req.session.userId).select('username email');
    if (!user) return res.status(401).json({ message: 'Not authenticated' });
    return res.json({ username: user.username, email: user.email });
  } catch (error) {
    console.error('Auth me error:', error && error.message);
    return res.status(500).json({ message: 'Server error' });
  }
});

router.post('/send-code', requireSameOrigin, sendCodeLimiter, async (req, res) => {
  const email = normalizeEmail(req.body?.email || req.session?.verificationEmail);
  if (!validEmail(email)) return res.status(400).send('Please enter a valid email address.');

  try {
    const user = await findUserByEmail(email);
    // Avoid revealing whether an email address has an account.
    if (!user) return res.send('If an account exists for this email, a verification code has been sent.');
    if (isCoolingDown(email)) {
      res.set('Retry-After', String(Math.ceil(RESEND_COOLDOWN_MS / 1000)));
      return res.status(429).send('A code was sent recently. Please wait before requesting another.');
    }

    const isSignupResend = Boolean(req.session?.pendingUserId && String(req.session.pendingUserId) === String(user._id));
    await startVerification(req, user, isSignupResend ? 'signup' : 'reset');
    await saveSession(req);
    return res.send('Verification code sent.');
  } catch (error) {
    console.error('Send-code error:', error && error.message);
    return res.status(503).send('We could not send the verification code. Please try again.');
  }
});

router.post('/verify-code', requireSameOrigin, verifyCodeLimiter, async (req, res) => {
  const code = req.body?.code;
  if (typeof code !== 'string' && typeof code !== 'number') {
    return res.status(400).json({ success: false, message: 'Please enter the verification code.' });
  }
  if (!req.session?.verificationCode || !Number.isFinite(Number(req.session.codeExpiresAt))) {
    return res.status(400).json({ success: false, message: 'No active verification code. Please request another.' });
  }
  if (Date.now() > Number(req.session.codeExpiresAt)) {
    req.session.verificationCode = null;
    req.session.codeExpiresAt = null;
    req.session.codeAttempts = 0;
    await saveSession(req).catch(() => {});
    return res.status(400).json({ success: false, message: 'The code expired. Please request another.' });
  }
  if ((req.session.codeAttempts || 0) >= MAX_CODE_ATTEMPTS) {
    req.session.verificationCode = null;
    req.session.codeExpiresAt = null;
    await saveSession(req).catch(() => {});
    return res.status(429).json({ success: false, message: 'Too many incorrect attempts. Please request a new code.' });
  }

  if (String(code).trim() !== String(req.session.verificationCode).trim()) {
    req.session.codeAttempts = (req.session.codeAttempts || 0) + 1;
    await saveSession(req).catch(() => {});
    return res.status(400).json({ success: false, message: 'Invalid verification code.' });
  }

  try {
    const purpose = req.session.verificationPurpose;
    const pendingUserId = req.session.pendingUserId;
    const verificationEmail = req.session.verificationEmail;

    if (purpose === 'signup' && pendingUserId) {
      const user = await User.findById(pendingUserId);
      if (!user) return res.status(400).json({ success: false, message: 'Account not found. Please sign up again.' });
      user.verified = true;
      await user.save();

      // Verification also establishes the session, so rotate the ID before login.
      await regenerateSession(req);
      req.session.userId = String(user._id);
      await saveSession(req);
      return res.json({ success: true, redirect: '/' });
    }

    if (purpose === 'reset' && validEmail(normalizeEmail(verificationEmail))) {
      req.session.verificationCode = null;
      req.session.codeExpiresAt = null;
      req.session.codeAttempts = 0;
      req.session.codeVerified = true;
      await saveSession(req);
      return res.json({ success: true, redirect: '/passwordreset.html' });
    }

    return res.status(400).json({ success: false, message: 'This verification request is no longer valid. Please request another code.' });
  } catch (error) {
    console.error('Verify-code error:', error && error.message);
    return res.status(500).json({ success: false, message: 'Verification failed. Please try again.' });
  }
});

router.post('/reset-password', requireSameOrigin, resetPasswordLimiter, async (req, res) => {
  const password = req.body?.password;
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return res.status(400).json({ success: false, message: 'Password must be between 8 and 128 characters.' });
  }
  if (req.session?.verificationPurpose !== 'reset' || req.session?.codeVerified !== true) {
    return res.status(403).json({ success: false, message: 'Please verify your email code first.' });
  }

  try {
    const user = await findUserByEmail(req.session.verificationEmail);
    if (!user) return res.status(400).json({ success: false, message: 'The account could not be found.' });
    user.password = password;
    user.verified = true;
    await user.save();

    // Clear reset state and establish a fresh authenticated session.
    await regenerateSession(req);
    req.session.userId = String(user._id);
    await saveSession(req);
    return res.json({ success: true, redirect: '/' });
  } catch (error) {
    console.error('Reset-password error:', error && error.message);
    return res.status(500).json({ success: false, message: 'We could not update your password. Please try again.' });
  }
});

router.get('/status', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!req.session?.userId) return res.json({ loggedIn: false });
  try {
    const user = await User.findById(req.session.userId).select('username email');
    if (!user) return res.json({ loggedIn: false });
    return res.json({ loggedIn: true, user: { name: user.username, email: user.email } });
  } catch (error) {
    console.error('Auth status error:', error && error.message);
    return res.status(500).json({ loggedIn: false });
  }
});

module.exports = router;
