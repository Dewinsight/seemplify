import mongoose from 'mongoose'

/** What someone picked on the pricing page before joining. Fills in forms only. */
export const PlanChoiceSchema = new mongoose.Schema({
  planSlug: { type: String, default: null },
  employees: { type: Number, default: null },
  countries: { type: Number, default: null },
  billingCountry: { type: String, default: null }
}, { _id: false })
