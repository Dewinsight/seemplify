import mongoose from 'mongoose'
import { PLAN_FEATURES } from '../config/planFeatures.js'
import { PLAN_LIMIT_KEYS } from '../config/planLimits.js'
import { describePrice } from '../utils/planPricing.js'

const PlanSchema = new mongoose.Schema({
  // Basic Info
  name: {
    type: String,
    required: true,
    unique: true,
    trim: true
  },
  slug: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  description: {
    type: String,
    trim: true
  },

  // 'apps' gives a company its apps. 'ai_hiring' is added to one of those.
  product: { type: String, enum: ['apps', 'ai_hiring'], default: 'apps' },

  // AI credits a month in Recruiter. null = this plan does not say, so Recruiter
  // keeps what the company had before AI hiring was sold on its own.
  aiCredits: { type: Number, default: null, min: 0 },

  // Pricing (in smallest currency unit - kobo for NGN, cents for USD)
  pricing: {
    monthly: { type: Number, default: 0 },
    yearly: { type: Number, default: 0 },
    yearlyDiscount: { type: Number, default: 0 }, // Percentage discount for yearly
    currency: { type: String, default: 'NGN', uppercase: true },
    // 'flat' uses monthly/yearly above. The others use prices below.
    model: { type: String, enum: ['flat', 'fixed', 'per_employee'], default: 'flat' },
    // One row per currency; see utils/planPricing.js.
    prices: {
      type: [{
        _id: false,
        currency: { type: String, required: true, uppercase: true, trim: true },
        base: { type: Number, required: true, min: 0 }, // the plan price, a month
        perEmployee: { type: Number, default: 0, min: 0 }, // added for each employee, a month
        extraCountry: { type: Number, default: null, min: 0 }, // a month, each country above limits.maxCountries; null = not sold
        // Set: the amounts are worked out from this currency's row (services/planExchangeRates.js)
        followsCurrency: { type: String, default: null, uppercase: true, trim: true },
        countries: { type: [String], default: [] } // billing countries; empty = everywhere else
      }],
      default: []
    }
  },

  // Limits
  limits: Object.fromEntries(PLAN_LIMIT_KEYS.map(key => [key, { type: Number, default: null }])), // null = unlimited

  // Payroll bank files: 'preview' shows the payment list but does not give the file.
  bankFiles: { type: String, enum: ['full', 'preview'], default: 'full' },

  // How customers on this plan are helped, in words, e.g. "Priority"
  support: { type: String, trim: true, maxLength: 80, default: '' },

  // Hub card visibility: appIds to hide from the hub for this plan (card not shown at all)
  hideHubCards: [{ type: String, trim: true }],

  // Coming soon cards: card IDs to show in hub for this plan (messaging, payroll, performance-management)
  // These are special non-clickable "Coming Soon" cards, shown only when enabled per plan. Default: off.
  showComingSoonCards: { type: [String], default: [] },

  // App Access Toggles
  features: {
    recruiter: { type: Boolean, default: false },
    leaveManagement: { type: Boolean, default: false },
    payrollManagement: { type: Boolean, default: false },
    performanceManagement: { type: Boolean, default: false },
    timeAttendance: { type: Boolean, default: false },
    outlineDocs: { type: Boolean, default: false },
    aiChat: { type: Boolean, default: false },
    lms: { type: Boolean, default: false },
    // These apps predate their plan controls, so enabled defaults preserve access
    // for existing plan documents that do not have the fields yet.
    workspace: { type: Boolean, default: true },
    experienceManagement: { type: Boolean, default: true },
    approver: { type: Boolean, default: true }
  },

  // Additional Feature Flags (for extensibility)
  additionalFeatures: [{
    key: { type: String, required: true },
    value: mongoose.Schema.Types.Mixed,
    description: String
  }],

  // Plan Status
  isActive: { type: Boolean, default: true },
  isPublic: { type: Boolean, default: true }, // Visible to organizations
  isRequestable: { type: Boolean, default: true }, // Can organizations request/renew this plan themselves
  isFeatured: { type: Boolean, default: false }, // Highlight in UI
  isTrial: { type: Boolean, default: false }, // Trial plan flag
  trialDays: { type: Number, default: 14 }, // Trial period in days

  // Display
  displayOrder: { type: Number, default: 0 },
  badgeText: { type: String, trim: true }, // e.g., "Most Popular", "Best Value"
  color: { type: String, default: '#3b82f6' }, // Brand color for plan

  // Metadata
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'AiinAccount' },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'AiinAccount' }
}, {
  timestamps: true,
  collection: 'aiin_plans'
})

// Indexes
PlanSchema.index({ isActive: 1, isPublic: 1 })
PlanSchema.index({ displayOrder: 1 })
PlanSchema.index({ 'pricing.monthly': 1 })

// Pre-save: Generate slug from name if not provided
PlanSchema.pre('save', function(next) {
  if (!this.slug && this.name) {
    this.slug = this.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
  }
  next()
})

// Virtual: Get formatted monthly price
PlanSchema.virtual('formattedMonthlyPrice').get(function() {
  return describePrice(this, 'monthly')
})

// Virtual: Get formatted yearly price
PlanSchema.virtual('formattedYearlyPrice').get(function() {
  return describePrice(this, 'yearly')
})

// Virtual: Get feature list as array
PlanSchema.virtual('featureList').get(function() {
  const featureNames = Object.fromEntries(PLAN_FEATURES.map(feature => [feature.key, feature.label]))

  return Object.entries(this.features.toObject())
    .filter(([, enabled]) => enabled)
    .map(([key]) => featureNames[key] || key)
})

// Method: Check if plan has specific feature
PlanSchema.methods.hasFeature = function(featureKey) {
  return this.features[featureKey] === true
}

// Static: Find active public plans
PlanSchema.statics.findPublicPlans = function() {
  return this.find({ isActive: true, isPublic: true })
    .sort({ displayOrder: 1 })
}

// Static: Find by slug
PlanSchema.statics.findBySlug = function(slug) {
  return this.findOne({ slug: slug.toLowerCase() })
}

// Ensure virtuals are included in JSON
PlanSchema.set('toJSON', { virtuals: true })
PlanSchema.set('toObject', { virtuals: true })

const Plan = mongoose.model('AiinPlan', PlanSchema)

export default Plan
