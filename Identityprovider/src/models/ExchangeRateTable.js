import mongoose from 'mongoose'

/** The latest exchange rates we fetched. One document, whose id is the base currency. */
const ExchangeRateTableSchema = new mongoose.Schema({
  _id: { type: String, default: 'USD' },
  rates: { type: Map, of: Number, required: true }, // units of each currency for 1 of the base
  publishedAt: { type: Date, required: true },
  fetchedAt: { type: Date, required: true }
}, { collection: 'aiin_exchange_rate_tables', versionKey: false })

export default mongoose.model('AiinExchangeRateTable', ExchangeRateTableSchema)
