// Customer order history only.
// Administrator state changes are handled by routes/admin.js after role + CSRF checks.

const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const User = require('../models/User');

function noStore(res) {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    'Pragma': 'no-cache',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
  });
}

// Customer order history. Return an allowlist only: never expose action tokens,
// userId, internal notes, audit entries, fingerprint or dedupeKey.
router.get('/mine', async (req, res) => {
  noStore(res);
  const sessionUserId = req.session && req.session.userId;
  if (!sessionUserId) return res.status(401).json({ success: false, message: 'Not logged in.' });

  try {
    const user = await User.findById(sessionUserId).select('_id email');
    if (!user) return res.status(401).json({ success: false, message: 'Please log in again.' });

    const escapedEmail = String(user.email || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const legacyEmail = new RegExp('^' + escapedEmail + '$', 'i');
    const records = await Order.find({
      $or: [
        { userId: user._id },
        { userId: null, email: legacyEmail },
      ],
    })
      .select('_id firstName lastName email phone service price priceCents currency pricing details paymentMethod paymentStatus paymentCheckStatus paymentLastCheckedAt status orderStage paymentDeadline createdAt updatedAt')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    const orders = records.map(order => ({
      _id: String(order._id),
      firstName: order.firstName || '',
      lastName: order.lastName || '',
      email: order.email || '',
      phone: order.phone || '',
      service: order.service,
      price: Number(order.price || 0),
      priceCents: Number.isSafeInteger(order.priceCents) ? order.priceCents : Math.round(Number(order.price || 0) * 100),
      currency: order.currency || 'USD',
      pricing: order.pricing || null,
      details: order.details || {},
      paymentMethod: order.paymentMethod || 'Skrill',
      paymentStatus: order.paymentStatus || 'pending',
      paymentCheckStatus: order.paymentCheckStatus || 'not_checked',
      paymentLastCheckedAt: order.paymentLastCheckedAt || null,
      status: order.status || 'new',
      orderStage: order.orderStage || 'pending',
      paymentDeadline: order.paymentDeadline || null,
      createdAt: order.createdAt || null,
      updatedAt: order.updatedAt || null,
    }));

    return res.json({ success: true, orders });
  } catch (error) {
    console.error('Order history error:', error && error.message);
    return res.status(500).json({ success: false, message: 'Could not load your orders.' });
  }
});

module.exports = router;
