// CrackFlow email templates.
// Administrator email notifications now contain a dashboard link only.
// No email link or token authorizes a payment or delivery state change.

const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function getBaseUrl() {
  const production = process.env.NODE_ENV === 'production';
  const configured = process.env.BASE_URL || (production ? '' : 'http://localhost:5500');
  if (!configured) throw new Error('BASE_URL must be configured in production for order emails.');
  const parsed = new URL(configured);
  if (production && parsed.protocol !== 'https:') throw new Error('BASE_URL must use HTTPS in production.');
  return parsed.origin;
}

function orderAmount(order) {
  if (Number.isSafeInteger(order && order.priceCents)) return (order.priceCents / 100).toFixed(2);
  const value = Number(order && order.price);
  return Number.isFinite(value) ? value.toFixed(2) : '0.00';
}

function dateLabel(value) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? '—' : escapeHtml(date.toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short' }));
}

function formatDetailValue(value, depth = 0) {
  if (depth > 4) return escapeHtml('[nested detail omitted]');
  if (value === null || value === undefined || value === '') return '&mdash;';
  if (Array.isArray(value)) {
    if (!value.length) return '&mdash;';
    return value.map(item => formatDetailValue(item, depth + 1)).join('<br>');
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) return '&mdash;';
    return entries.map(([key, item]) => `<strong>${escapeHtml(key)}:</strong> ${formatDetailValue(item, depth + 1)}`).join('<br>');
  }
  return escapeHtml(value);
}

function formatDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details) || !Object.keys(details).length) {
    return '<tr><td colspan="2" style="padding:6px 0;color:#888;">No additional details provided.</td></tr>';
  }
  return Object.entries(details).map(([key, value]) => {
    const label = key.replace(/([A-Z])/g, ' $1').replace(/^./, letter => letter.toUpperCase());
    return `<tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:6px 0;color:#222;overflow-wrap:anywhere;">${formatDetailValue(value)}</td></tr>`;
  }).join('');
}

function formatLineItems(order) {
  const items = order && order.pricing && Array.isArray(order.pricing.lineItems) ? order.pricing.lineItems : [];
  if (!items.length) return '';
  const rows = items.map(item => {
    const quantity = Number(item.quantity) || 0;
    const unit = Number(item.unitPriceCents) / 100;
    const total = Number(item.totalCents) / 100;
    return `<li>${escapeHtml(quantity)} × ${escapeHtml(item.description)} @ $${Number.isFinite(unit) ? unit.toFixed(2) : '0.00'} = $${Number.isFinite(total) ? total.toFixed(2) : '0.00'}</li>`;
  }).join('');
  return `<div style="margin-top:14px;padding-top:12px;border-top:1px solid #eee;"><strong style="font-size:13px;color:#0b1426;">Server-calculated breakdown</strong><ul style="padding-left:18px;margin:8px 0 0;color:#555;font-size:13px;line-height:1.7;">${rows}</ul></div>`;
}

function emailShell(label, content) {
  return `<div style="font-family:'Segoe UI',Arial,sans-serif;max-width:620px;margin:auto;background:#f7f7f7;padding:24px;border-radius:10px;">
    <div style="background:linear-gradient(135deg,#0b1426,#132040);border-radius:10px;padding:24px 28px;margin-bottom:20px;">
      <h1 style="margin:0;color:#e8c97a;font-size:22px;">Cr@ckFlow</h1>
      <p style="margin:6px 0 0;color:#a9b3c9;font-size:13px;">${escapeHtml(label)}</p>
    </div>${content}
    <p style="text-align:center;color:#888;font-size:11px;margin-top:20px;">Cr@ckFlow Digital Marketing Agency · crackflw@gmail.com · +880 1753 565232</p>
  </div>`;
}

async function sendVerificationEmail(toEmail, code) {
  await transporter.sendMail({
    from: `"Cr@ckFlow" <${process.env.EMAIL_USER}>`,
    to: toEmail,
    subject: 'Your Cr@ckFlow Verification Code',
    html: `<div style="font-family:Arial,sans-serif;max-width:500px;margin:auto;padding:24px;"><h2>Email Verification</h2><p>Use this verification code to continue:</p><h1 style="letter-spacing:4px;color:#2563eb;">${escapeHtml(code)}</h1><p>This code expires in <strong>10 minutes</strong>.</p><p>If you did not request this, you can ignore this email.</p></div>`,
  });
}

async function sendOrderNotificationEmail(order) {
  const amount = orderAmount(order);
  const fullName = `${order.firstName || ''} ${order.lastName || ''}`.trim();
  const adminEmail = process.env.ADMIN_EMAIL || 'crackflw@gmail.com';
  const dashboardUrl = `${getBaseUrl()}/admin.html?order=${encodeURIComponent(String(order._id))}`;
  const content = `
    <div style="background:#fff;border-radius:10px;padding:20px 24px;margin-bottom:16px;border:1px solid #e5e5e5;">
      <h2 style="margin:0 0 16px;font-size:16px;color:#0b1426;">Order Summary</h2>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Order ID</td><td style="padding:6px 0;color:#222;font-family:monospace;">${escapeHtml(order._id)}</td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Service</td><td style="padding:6px 0;color:#222;">${escapeHtml(order.service)}</td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Amount</td><td style="padding:6px 0;color:#c9a84c;font-weight:700;font-size:16px;">$${escapeHtml(amount)}</td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Payment Method</td><td style="padding:6px 0;color:#222;">Skrill</td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Status</td><td style="padding:6px 0;color:#856404;font-weight:700;">PENDING PAYMENT</td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Placed At</td><td style="padding:6px 0;color:#222;">${dateLabel(order.createdAt)}</td></tr>
      </table>${formatLineItems(order)}
    </div>
    <div style="background:#fff;border-radius:10px;padding:20px 24px;margin-bottom:16px;border:1px solid #e5e5e5;">
      <h2 style="margin:0 0 16px;font-size:16px;color:#0b1426;">Customer Details</h2>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Name</td><td style="padding:6px 0;color:#222;">${escapeHtml(fullName)}</td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Email</td><td style="padding:6px 0;"><a href="mailto:${escapeHtml(order.email)}" style="color:#2563eb;">${escapeHtml(order.email)}</a></td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Phone / WhatsApp</td><td style="padding:6px 0;color:#222;">${escapeHtml(order.phone || '—')}</td></tr>
      </table>
    </div>
    <div style="background:#fff;border-radius:10px;padding:20px 24px;margin-bottom:16px;border:1px solid #e5e5e5;">
      <h2 style="margin:0 0 16px;font-size:16px;color:#0b1426;">Service Details</h2>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">${formatDetails(order.details)}</table>
    </div>
    <div style="background:#0b1426;border-radius:10px;padding:20px 24px;margin-bottom:16px;text-align:center;">
      <h2 style="margin:0 0 10px;font-size:16px;color:#e8c97a;">Review this order</h2>
      <p style="margin:0 0 14px;font-size:13px;color:#a9b3c9;">Sign in to the CrackFlow administrator account to verify payment or update delivery status. This email link does not authorize any action.</p>
      <a href="${escapeHtml(dashboardUrl)}" style="display:inline-block;padding:12px 22px;background:#c9a84c;color:#0b1426;text-decoration:none;font-weight:700;font-size:14px;border-radius:8px;">Open Admin Dashboard</a>
    </div>`;

  await transporter.sendMail({
    from: `"Cr@ckFlow Orders" <${process.env.EMAIL_USER}>`,
    to: adminEmail,
    subject: `New Order — ${String(order.service || 'Service').slice(0, 80)} ($${amount}) from ${fullName}`,
    html: emailShell('NEW ORDER RECEIVED', content),
  });
}

async function sendOrderConfirmationEmail(order) {
  const amount = orderAmount(order);
  const content = `
    <div style="background:#fff;border-radius:10px;padding:20px 24px;margin-bottom:16px;border:1px solid #e5e5e5;">
      <p style="margin:0 0 10px;font-size:15px;color:#222;">Hi <strong>${escapeHtml(order.firstName)}</strong>,</p>
      <p style="margin:0;font-size:14px;color:#555;line-height:1.7;">Thank you for placing an order with Cr@ckFlow. Your order has been saved and is currently <strong>pending payment verification</strong>. Please send the exact confirmed amount through Skrill and share your payment screenshot with us on WhatsApp.</p>
    </div>
    <div style="background:#fff;border-radius:10px;padding:20px 24px;margin-bottom:16px;border:1px solid #e5e5e5;">
      <h2 style="margin:0 0 16px;font-size:16px;color:#0b1426;">Your Order Details</h2>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Order ID</td><td style="padding:6px 0;color:#222;font-family:monospace;">${escapeHtml(order._id)}</td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Service</td><td style="padding:6px 0;color:#222;">${escapeHtml(order.service)}</td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Amount to Pay</td><td style="padding:6px 0;color:#c9a84c;font-weight:700;font-size:16px;">$${escapeHtml(amount)}</td></tr>
        <tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Status</td><td style="padding:6px 0;color:#856404;font-weight:700;">PENDING PAYMENT</td></tr>
      </table>${formatLineItems(order)}
    </div>
    <div style="background:#fff;border-radius:10px;padding:20px 24px;margin-bottom:16px;border:1px solid #e5e5e5;">
      <h2 style="margin:0 0 16px;font-size:16px;color:#0b1426;">How to Complete Payment</h2>
      <ol style="margin:0;padding-left:1.2rem;font-size:14px;color:#555;line-height:2;">
        <li>Open your Skrill account.</li>
        <li>Send exactly <strong style="color:#c9a84c;">$${escapeHtml(amount)}</strong> to <strong>sajibroyal57@gmail.com</strong>.</li>
        <li>Send your payment screenshot to WhatsApp: <a href="https://wa.me/8801753565232" style="color:#25D366;font-weight:600;">+880 1753 565232</a>.</li>
        <li>We will review and verify your payment before starting work.</li>
      </ol>
    </div>
    <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:10px;padding:16px 20px;font-size:13px;color:#795548;line-height:1.7;"><strong>Need help?</strong><br><a href="mailto:crackflw@gmail.com" style="color:#795548;">crackflw@gmail.com</a> · <a href="https://wa.me/8801753565232" style="color:#25D366;">WhatsApp</a></div>`;

  await transporter.sendMail({
    from: `"Cr@ckFlow" <${process.env.EMAIL_USER}>`,
    to: order.email,
    subject: `Order Received — ${String(order.service || 'Service').slice(0, 80)} | Cr@ckFlow`,
    html: emailShell('ORDER RECEIVED', content),
  });
}

async function sendOrderUpdateEmail(order, event) {
  const amount = orderAmount(order);
  const fullName = `${order.firstName || ''} ${order.lastName || ''}`.trim();
  const messages = {
    payment_confirmed: {
      label: 'PAYMENT CONFIRMED',
      subject: 'Payment Confirmed — Your Cr@ckFlow Order',
      message: 'We have verified your Skrill payment. Your order is now in processing.',
    },
    delivered: {
      label: 'ORDER DELIVERED',
      subject: 'Your Cr@ckFlow Order Has Been Delivered',
      message: 'Your order has been marked as delivered. Please check your email and the agreed delivery channel for the completed work.',
    },
    failed: {
      label: 'ORDER NEEDS ATTENTION',
      subject: 'An Update About Your Cr@ckFlow Order',
      message: 'Your order has been marked as unable to complete. Please contact crackflw@gmail.com or WhatsApp +880 1753 565232 so we can discuss the appropriate resolution.',
    },
  };
  const selected = messages[event];
  if (!selected) return;
  const content = `<div style="background:#fff;border-radius:10px;padding:22px 24px;border:1px solid #e5e5e5;"><p style="font-size:15px;color:#222;">Hi <strong>${escapeHtml(order.firstName)}</strong>,</p><p style="font-size:14px;color:#555;line-height:1.7;">${escapeHtml(selected.message)}</p><table style="width:100%;border-collapse:collapse;font-size:14px;"><tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Order ID</td><td style="padding:6px 0;color:#222;font-family:monospace;">${escapeHtml(order._id)}</td></tr><tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Service</td><td style="padding:6px 0;color:#222;">${escapeHtml(order.service)}</td></tr><tr><td style="padding:6px 12px 6px 0;color:#555;font-weight:600;">Amount</td><td style="padding:6px 0;color:#c9a84c;font-weight:700;">$${escapeHtml(amount)}</td></tr></table><p style="font-size:13px;color:#777;">Thank you for choosing Cr@ckFlow, ${escapeHtml(fullName)}.</p></div>`;
  await transporter.sendMail({
    from: `"Cr@ckFlow Orders" <${process.env.EMAIL_USER}>`,
    to: order.email,
    subject: selected.subject,
    html: emailShell(selected.label, content),
  });
}

module.exports = {
  sendVerificationEmail,
  sendOrderNotificationEmail,
  sendOrderConfirmationEmail,
  sendOrderUpdateEmail,
};
