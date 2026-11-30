// CrackFlow user model.
// Public signup never accepts or sets `role`; every new account is a customer.

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  username: {
    type: String,
    required: true,
    trim: true,
    minlength: 3,
    maxlength: 40,
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true,
    maxlength: 254,
  },
  password: {
    type: String,
    required: true,
    minlength: 8,
    maxlength: 128,
    select: false,
  },
  // Role is deliberately hidden from ordinary queries and is not accepted
  // from signup/profile request bodies. Promote the owner account manually.
  role: {
    type: String,
    enum: ['customer', 'admin'],
    default: 'customer',
    select: false,
  },
  verificationCode: { type: String, default: null, select: false },
  codeExpiresAt: { type: Date, default: null, select: false },
  // Legacy accounts without a `verified` value remain usable.
  verified: { type: Boolean, default: true },
}, { timestamps: true });

userSchema.pre('save', async function () {
  if (this.isModified('email') && typeof this.email === 'string') {
    this.email = this.email.trim().toLowerCase();
  }
  if (this.isModified('username') && typeof this.username === 'string') {
    this.username = this.username.trim();
  }
  if (this.isModified('password')) {
    this.password = await bcrypt.hash(this.password, 12);
  }
});

userSchema.methods.comparePassword = async function (candidatePassword) {
  if (typeof candidatePassword !== 'string' || typeof this.password !== 'string') {
    return false;
  }
  return bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
