// CrackFlow order schema and document-level invariants.
// Admin state transitions must authorize the administrator before mutating,
// then load the document, modify it, append its audit entry and call save().

const mongoose = require('mongoose');

const CENTS_VALIDATOR = {
  validator: function (value) {
    return value === undefined || value === null || (Number.isSafeInteger(value) && value >= 0);
  },
  message: 'Amount must be a non-negative whole number of cents.',
};

const adsSchema = new mongoose.Schema({
  platforms: { type: [String], enum: ['meta', 'google'], default: [] },
  campaignCount: { type: Number, min: 1, max: 2 },
  managementFeeCents: { type: Number, validate: CENTS_VALIDATOR },
  proposedBudgetCents: { type: Number, default: 0, validate: CENTS_VALIDATOR },
  budgetApprovalStatus: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  approvedBudgetCents: { type: Number, default: null, validate: CENTS_VALIDATOR },
  budgetApprovedAt: { type: Date, default: null },
  finalAmountDueCents: { type: Number, default: null, validate: CENTS_VALIDATOR },
}, { _id: false });

const auditEntrySchema = new mongoose.Schema({
  action: {
    type: String,
    enum: ['payment_confirmed', 'payment_not_received', 'order_delivered', 'order_failed'],
    required: true,
  },
  adminUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  adminEmail: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
  note: { type: String, default: '', trim: true, maxlength: 1000 },
  at: { type: Date, default: Date.now, required: true },
  previous: {
    paymentStatus: { type: String, default: '' },
    paymentCheckStatus: { type: String, default: '' },
    orderStage: { type: String, default: '' },
    status: { type: String, default: '' },
  },
  next: {
    paymentStatus: { type: String, default: '' },
    paymentCheckStatus: { type: String, default: '' },
    orderStage: { type: String, default: '' },
    status: { type: String, default: '' },
  },
}, { _id: true });

const orderSchema = new mongoose.Schema({
  // Customer information
  firstName: { type: String, required: true, trim: true, minlength: 2, maxlength: 50 },
  lastName:  { type: String, required: true, trim: true, minlength: 2, maxlength: 50 },
  email:     { type: String, required: true, trim: true, maxlength: 254 },
  phone:     { type: String, default: '', trim: true, maxlength: 30 },

  // Ownership is attached by the server from the authenticated session.
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },

  // Service and server-calculated pricing.
  service: { type: String, required: true, trim: true, maxlength: 100 },
  price: {
    type: Number,
    required: true,
    min: 0,
    validate: { validator: Number.isFinite, message: 'Order price must be a finite number.' },
  },
  priceCents: { type: Number, validate: CENTS_VALIDATOR },
  currency: { type: String, default: 'USD', enum: ['USD'] },
  pricing: { type: mongoose.Schema.Types.Mixed, default: undefined },
  details: { type: mongoose.Schema.Types.Mixed, default: {} },
  ads: { type: adsSchema, default: undefined },

  // Manual Skrill payment fields. A customer-provided reference is not proof.
  paymentMethod: { type: String, default: 'Skrill', trim: true, maxlength: 40 },
  paymentStatus: { type: String, default: 'pending', trim: true, maxlength: 30 },
  paymentCheckStatus: { type: String, enum: ['not_checked', 'not_received', 'received'], default: 'not_checked' },
  paymentLastCheckedAt: { type: Date, default: null },
  skrillReference: { type: String, default: '', trim: true, maxlength: 64 },
  meetingAcknowledged: { type: Boolean, default: false },
  meetingAcknowledgedAt: { type: Date, default: null },

  // Existing order lifecycle fields retained for compatibility.
  status: { type: String, default: 'new', trim: true, maxlength: 40 },
  notes: { type: String, default: '', maxlength: 10000 },
  orderStage: { type: String, enum: ['pending', 'processing', 'delivered', 'failed'], default: 'pending' },
  paymentDeadline: { type: Date },

  // Legacy email-action token fields are retained only so old records can be
  // read during transition. The new application does not issue or authorize
  // order actions through these bearer links.
  actionTokenHash: { type: String, select: false, maxlength: 64 },
  actionToken: { type: String, select: false, maxlength: 128 },
  paymentActionTaken: { type: Boolean, default: false },
  deliveryActionTaken: { type: Boolean, default: false },

  // Hidden duplicate-submission protection fields.
  fingerprint: { type: String, select: false, maxlength: 128 },
  dedupeKey: { type: String, select: false, maxlength: 180 },

  // Changes and the corresponding audit record are committed in the same
  // MongoDB document save, so there is no separate audit-write failure window.
  auditLog: { type: [auditEntrySchema], default: [] },

  createdAt: { type: Date, default: Date.now, immutable: true },
  updatedAt: { type: Date, default: Date.now },
}, { optimisticConcurrency: true });

orderSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });
orderSchema.index({ userId: 1, fingerprint: 1, createdAt: -1 });
orderSchema.index({ orderStage: 1, createdAt: -1 });

function invariantError(message) { return new Error(message); }

function validatePricingBreakdown(doc) {
  if (!Number.isSafeInteger(doc.priceCents) || doc.priceCents < 0) {
    throw invariantError('New orders require a valid server-calculated priceCents value.');
  }
  const dollarsAsCents = Math.round(Number(doc.price) * 100);
  if (!Number.isSafeInteger(dollarsAsCents) || dollarsAsCents !== doc.priceCents) {
    throw invariantError('Order price and priceCents must represent the same amount.');
  }
  const pricing = doc.pricing;
  if (!pricing || pricing.currency !== 'USD' || pricing.calculatedBy !== 'server' ||
      !Array.isArray(pricing.lineItems) || pricing.lineItems.length === 0 ||
      pricing.subtotalCents !== doc.priceCents || pricing.taxCents !== 0 ||
      pricing.totalCents !== doc.priceCents) {
    throw invariantError('New orders require a complete server-calculated pricing breakdown.');
  }
  let sum = 0;
  for (const item of pricing.lineItems) {
    if (!item || !Number.isSafeInteger(item.quantity) || item.quantity < 1 ||
        !Number.isSafeInteger(item.unitPriceCents) || item.unitPriceCents < 0 ||
        !Number.isSafeInteger(item.totalCents) || item.totalCents !== item.quantity * item.unitPriceCents) {
      throw invariantError('Order pricing contains an invalid line item.');
    }
    sum += item.totalCents;
  }
  if (!Number.isSafeInteger(sum) || sum !== doc.priceCents) {
    throw invariantError('Order line items do not add up to the server-calculated total.');
  }
}

function validateAdsBudget(ads, isNew) {
  if (!ads) return;
  const platforms = Array.isArray(ads.platforms) ? ads.platforms : [];
  const uniquePlatforms = new Set(platforms);
  if (platforms.length < 1 || platforms.length > 2 || uniquePlatforms.size !== platforms.length ||
      platforms.some(p => !['meta', 'google'].includes(p))) {
    throw invariantError('Ads orders must contain one or two unique supported platforms.');
  }
  if (ads.campaignCount !== platforms.length) throw invariantError('Ads campaign count must equal the number of selected platforms.');
  if (!Number.isSafeInteger(ads.managementFeeCents) || ads.managementFeeCents !== platforms.length * 2000) {
    throw invariantError('Ads management fee must be $20 per selected platform.');
  }
  if (!Number.isSafeInteger(ads.proposedBudgetCents) || ads.proposedBudgetCents < 0) {
    throw invariantError('Ads proposed budget must be a non-negative integer amount in cents.');
  }
  if (isNew && (ads.budgetApprovalStatus !== 'pending' || ads.approvedBudgetCents !== null ||
      ads.finalAmountDueCents !== null || ads.budgetApprovedAt)) {
    throw invariantError('New Ads orders must have an unapproved budget and no final amount due.');
  }
  if (ads.budgetApprovalStatus === 'approved') {
    if (!Number.isSafeInteger(ads.approvedBudgetCents) || ads.approvedBudgetCents < 0 ||
        !(ads.budgetApprovedAt instanceof Date) || Number.isNaN(ads.budgetApprovedAt.getTime())) {
      throw invariantError('An approved Ads budget needs an approved amount and approval timestamp.');
    }
  } else if (ads.approvedBudgetCents !== null || ads.budgetApprovedAt) {
    throw invariantError('An unapproved Ads budget cannot contain approved-budget fields.');
  }
  if (ads.finalAmountDueCents !== null &&
      (!Number.isSafeInteger(ads.finalAmountDueCents) || ads.finalAmountDueCents < 0 || ads.budgetApprovalStatus !== 'approved')) {
    throw invariantError('A final Ads amount can only be stored after budget approval.');
  }
}

orderSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  try {
    if (this.isNew) {
      if (!this.userId || !mongoose.Types.ObjectId.isValid(this.userId)) {
        throw invariantError('New orders must belong to an authenticated user.');
      }
      if (this.meetingAcknowledged !== true || !(this.meetingAcknowledgedAt instanceof Date) || Number.isNaN(this.meetingAcknowledgedAt.getTime())) {
        throw invariantError('New orders require a server-recorded pre-purchase meeting acknowledgement.');
      }
      const startsClean = this.paymentStatus === 'pending' && this.status === 'new' &&
        this.orderStage === 'pending' && this.paymentMethod === 'Skrill' &&
        !this.paymentActionTaken && !this.deliveryActionTaken;
      if (!startsClean) throw invariantError('New orders must start unpaid and unstarted.');
      validatePricingBreakdown(this);
    }

    if (this.priceCents !== undefined && this.priceCents !== null) {
      const cents = Math.round(Number(this.price) * 100);
      if (!Number.isSafeInteger(this.priceCents) || this.priceCents < 0 || cents !== this.priceCents) {
        throw invariantError('Order price and priceCents must remain synchronized.');
      }
    }

    if (this.paymentStatus === 'confirmed' && this.isModified('paymentStatus') && !this.paymentActionTaken) {
      throw invariantError('Payment confirmation must be performed through the authorized one-time admin action.');
    }

    const workStarted = this.status === 'in-progress' || this.orderStage === 'processing' || this.orderStage === 'delivered';
    const relevantChange = this.isNew || this.isModified('status') || this.isModified('orderStage') || this.isModified('paymentStatus');
    if (workStarted && relevantChange && this.paymentStatus !== 'confirmed') {
      throw invariantError('Work cannot start before payment is verified.');
    }

    validateAdsBudget(this.ads, this.isNew);
    return next();
  } catch (error) {
    return next(error);
  }
});

module.exports = mongoose.models.Order || mongoose.model('Order', orderSchema);
