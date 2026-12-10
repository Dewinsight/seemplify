const mongoose = require('mongoose');

/**
 * Per-organization settings for pay template run outputs (SS-16 phase 5,
 * spec 7.2): the bank file narration prefix ("Salary" -> "Salary Jan 2026")
 * and which bank file layout the run page offers first. One document per
 * organization; a missing document means the defaults.
 */
const PayrollOutputSettingsSchema = new mongoose.Schema({
  organizationId: { type: String, required: true },
  bankNarrationPrefix: { type: String, trim: true, maxlength: 21, default: 'Salary' },
  defaultBankFormat: { type: String, enum: ['standard_ng', 'kuda_business'], default: 'standard_ng' },
  revision: { type: Number, min: 0, default: 0 },
  updatedBy: String,
}, { timestamps: true });

PayrollOutputSettingsSchema.index({ organizationId: 1 }, { unique: true });

module.exports = mongoose.model('PayrollOutputSettings', PayrollOutputSettingsSchema);
