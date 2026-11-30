// Protected administrator API for CrackFlow order management.
// Every request checks the current database role. State changes also require
// an exact same-origin Origin header and a session-bound CSRF token.

const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const router = express.Router();
const Order = require('../models/Order');
const User = require('../models/User');

const VALID_STAGES = new Set(['all', 'pending', 'processing', 'delivered', 'failed']);
const MAX_AUDIT_ENTRIES = 100;
const ADMIN_IDLE_TIMEOUT_MS = 20 * 60 * 1000; // 20 minutes without an admin request

function noStore(res) {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'Pragma': 'no-cache',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'no-referrer',
  });
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save(error => error ? reject(error) : resolve());
  });
}

function timingSafeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function requireAdmin(req, res, next) {
  noStore(res);
  const userId = req.session && req.session.userId;
  if (!userId || !mongoose.Types.ObjectId.isValid(String(userId))) {
    return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', message: 'Please log in to continue.' });
  }

  try {
    const now = Date.now();
    const lastActivity = Number(req.session.adminLastActivity || 0);
    if (lastActivity && now - lastActivity > ADMIN_IDLE_TIMEOUT_MS) {
      await new Promise(resolve => req.session.destroy(() => resolve()));
      res.clearCookie('connect.sid', { path: '/', httpOnly: true, secure: req.secure, sameSite: 'lax' });
      return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', message: 'Your administrator session expired due to inactivity. Please log in again.' });
    }
    // Role is re-read from MongoDB on every API request, so role removal takes effect immediately.
    const user = await User.findById(userId).select('_id username email verified +role');
    if (!user || user.verified === false) {
      return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', message: 'Your session is no longer valid. Please log in again.' });
    }
    if (user.role !== 'admin') {
      return res.status(403).json({ success: false, code: 'ADMIN_REQUIRED', message: 'You do not have permission to access this area.' });
    }
    req.adminUser = user;
    req.session.adminLastActivity = now;
    return next();
  } catch (error) {
    console.error('Admin authorization error:', error && error.message);
    return res.status(500).json({ success: false, message: 'Could not verify administrator access.' });
  }
}

function requireSameOrigin(req, res, next) {
  const rawOrigin = req.get('origin');
  if (!rawOrigin) return res.status(403).json({ success: false, message: 'Request origin could not be verified.' });
  try {
    const supplied = new URL(rawOrigin);
    const expected = new URL(`${req.protocol}://${req.get('host')}`);
    if (supplied.origin !== rawOrigin || supplied.origin !== expected.origin) {
      return res.status(403).json({ success: false, message: 'Cross-origin requests are not allowed.' });
    }
    return next();
  } catch (error) {
    return res.status(403).json({ success: false, message: 'Request origin could not be verified.' });
  }
}

function requireCsrf(req, res, next) {
  const supplied = req.get('x-csrf-token');
  const expected = req.session && req.session.adminCsrfToken;
  if (!timingSafeStringEqual(supplied, expected)) {
    return res.status(403).json({ success: false, message: 'Security token expired or invalid. Refresh the dashboard and try again.' });
  }
  return next();
}

function readNote(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return null;
  const note = raw.replace(/\r\n?/g, '\n').trim();
  if (note.length > 1000 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(note)) return null;
  return note;
}

function statusSnapshot(order) {
  return {
    paymentStatus: order.paymentStatus || 'pending',
    paymentCheckStatus: order.paymentCheckStatus || 'not_checked',
    orderStage: order.orderStage || 'pending',
    status: order.status || 'new',
  };
}

function appendAudit(order, action, admin, note, previous) {
  const entry = {
    action,
    adminUserId: admin._id,
    adminEmail: admin.email,
    note,
    at: new Date(),
    previous,
    next: statusSnapshot(order),
  };
  order.auditLog.push(entry);
  while (order.auditLog.length > MAX_AUDIT_ENTRIES) order.auditLog.shift();
}

function safeOrder(order) {
  return {
    id: String(order._id),
    firstName: order.firstName || '',
    lastName: order.lastName || '',
    email: order.email || '',
    phone: order.phone || '',
    service: order.service || '',
    price: Number(order.price || 0),
    priceCents: Number.isSafeInteger(order.priceCents) ? order.priceCents : Math.round(Number(order.price || 0) * 100),
    currency: order.currency || 'USD',
    pricing: order.pricing || null,
    details: order.details || {},
    ads: order.ads || null,
    paymentMethod: order.paymentMethod || 'Skrill',
    paymentStatus: order.paymentStatus || 'pending',
    paymentCheckStatus: order.paymentCheckStatus || 'not_checked',
    paymentLastCheckedAt: order.paymentLastCheckedAt || null,
    skrillReference: order.skrillReference || '',
    status: order.status || 'new',
    orderStage: order.orderStage || 'pending',
    paymentDeadline: order.paymentDeadline || null,
    createdAt: order.createdAt || null,
    updatedAt: order.updatedAt || null,
    notes: order.notes || '',
    auditLog: (order.auditLog || []).map(item => ({
      action: item.action,
      adminEmail: item.adminEmail,
      note: item.note || '',
      at: item.at,
      previous: item.previous,
      next: item.next,
    })),
  };
}

async function sendCustomerUpdate(order, event) {
  try {
    const mailer = require('../utils/sendMailer');
    if (typeof mailer.sendOrderUpdateEmail === 'function') {
      await mailer.sendOrderUpdateEmail(order, event);
    }
  } catch (error) {
    console.error('Customer order update email failed for order', String(order._id), error && error.message);
  }
}

// All API routes require an authenticated database-backed administrator.
router.use(requireAdmin);

router.get('/csrf', async (req, res) => {
  try {
    if (typeof req.session.adminCsrfToken !== 'string' || req.session.adminCsrfToken.length !== 64) {
      req.session.adminCsrfToken = crypto.randomBytes(32).toString('hex');
      await saveSession(req);
    }
    return res.json({ success: true, csrfToken: req.session.adminCsrfToken });
  } catch (error) {
    console.error('Admin CSRF token error:', error && error.message);
    return res.status(500).json({ success: false, message: 'Could not initialize dashboard security.' });
  }
});

router.get('/orders', async (req, res) => {
  const stage = typeof req.query.stage === 'string' ? req.query.stage : 'all';
  if (!VALID_STAGES.has(stage)) return res.status(400).json({ success: false, message: 'Invalid order filter.' });

  try {
    const filter = stage === 'all' ? {} : { orderStage: stage };
    const records = await Order.find(filter)
      .select('_id firstName lastName email phone service price priceCents currency pricing details ads paymentMethod paymentStatus paymentCheckStatus paymentLastCheckedAt skrillReference status orderStage paymentDeadline createdAt updatedAt notes auditLog')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    return res.json({ success: true, orders: records.map(safeOrder) });
  } catch (error) {
    console.error('Admin order list error:', error && error.message);
    return res.status(500).json({ success: false, message: 'Could not load orders.' });
  }
});

router.post('/orders/:id/payment', requireSameOrigin, requireCsrf, async (req, res) => {
  const { id } = req.params;
  if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) return res.status(404).json({ success: false, message: 'Order not found.' });
  if (!req.body || !['confirm', 'not_received'].includes(req.body.action) || Object.keys(req.body).some(k => !['action', 'note'].includes(k))) {
    return res.status(400).json({ success: false, message: 'Invalid payment action.' });
  }
  const note = readNote(req.body.note);
  if (note === null) return res.status(400).json({ success: false, message: 'The note must be plain text and no longer than 1,000 characters.' });

  try {
    const order = await Order.findById(id);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
    if (order.paymentStatus === 'confirmed' || order.paymentActionTaken) {
      return res.status(409).json({ success: false, message: 'Payment has already been confirmed for this order.' });
    }
    if (order.orderStage !== 'pending') {
      return res.status(409).json({ success: false, message: 'Payment cannot be changed for an order that is no longer pending.' });
    }

    const previous = statusSnapshot(order);
    const now = new Date();
    let auditAction;
    let mailEvent = null;
    if (req.body.action === 'confirm') {
      order.paymentStatus = 'confirmed';
      order.paymentCheckStatus = 'received';
      order.paymentLastCheckedAt = now;
      order.orderStage = 'processing';
      order.status = 'in-progress';
      order.paymentActionTaken = true;
      auditAction = 'payment_confirmed';
      mailEvent = 'payment_confirmed';
    } else {
      order.paymentCheckStatus = 'not_received';
      order.paymentLastCheckedAt = now;
      auditAction = 'payment_not_received';
    }
    appendAudit(order, auditAction, req.adminUser, note, previous);
    await order.save();
    if (mailEvent) await sendCustomerUpdate(order, mailEvent);
    return res.json({ success: true, order: safeOrder(order), message: req.body.action === 'confirm' ? 'Payment confirmed. The order is now processing.' : 'Payment marked as not received. The order remains pending.' });
  } catch (error) {
    if (error && error.name === 'VersionError') return res.status(409).json({ success: false, message: 'This order changed in another request. Refresh the dashboard and review its current status.' });
    console.error('Admin payment action error:', error && error.message);
    return res.status(500).json({ success: false, message: 'Could not update payment status.' });
  }
});

router.post('/orders/:id/delivery', requireSameOrigin, requireCsrf, async (req, res) => {
  const { id } = req.params;
  if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) return res.status(404).json({ success: false, message: 'Order not found.' });
  if (!req.body || !['delivered', 'failed'].includes(req.body.action) || Object.keys(req.body).some(k => !['action', 'note'].includes(k))) {
    return res.status(400).json({ success: false, message: 'Invalid delivery action.' });
  }
  const note = readNote(req.body.note);
  if (note === null) return res.status(400).json({ success: false, message: 'The note must be plain text and no longer than 1,000 characters.' });
  if (req.body.action === 'failed' && !note) return res.status(400).json({ success: false, message: 'Add an internal reason before marking an order as failed.' });

  try {
    const order = await Order.findById(id);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
    if (order.paymentStatus !== 'confirmed' || order.orderStage !== 'processing' || order.deliveryActionTaken) {
      return res.status(409).json({ success: false, message: 'Delivery can be recorded only once, after payment confirmation and while the order is processing.' });
    }

    const previous = statusSnapshot(order);
    if (req.body.action === 'delivered') {
      order.orderStage = 'delivered';
      order.status = 'completed';
      appendAudit(order, 'order_delivered', req.adminUser, note, previous);
    } else {
      order.orderStage = 'failed';
      order.status = 'cancelled';
      appendAudit(order, 'order_failed', req.adminUser, note, previous);
    }
    order.deliveryActionTaken = true;
    await order.save();
    await sendCustomerUpdate(order, req.body.action === 'delivered' ? 'delivered' : 'failed');
    return res.json({ success: true, order: safeOrder(order), message: req.body.action === 'delivered' ? 'Order marked as delivered.' : 'Order marked as failed. Contact the customer to arrange the appropriate resolution or refund.' });
  } catch (error) {
    if (error && error.name === 'VersionError') return res.status(409).json({ success: false, message: 'This order changed in another request. Refresh the dashboard and review its current status.' });
    console.error('Admin delivery action error:', error && error.message);
    return res.status(500).json({ success: false, message: 'Could not update delivery status.' });
  }
});

module.exports = router;
