const mongoose = require('mongoose');
const { LEVELS, UNIT_TYPES, DIRECTIONS, METHODS } = require('../services/scorecardDefinition');

const { Schema } = mongoose;
const actor = { userId: String, name: String };

const perspective = new Schema({ key: { type: String, required: true }, name: { type: String, required: true }, description: String, weight: { type: Number, min: 0, max: 100, required: true } }, { _id: false });
const scoring = new Schema({
  cap: { type: Number, default: 100 },
  scale: { min: Number, max: Number },
  bands: [{ _id: false, from: Number, score: Number }],
  grades: [{ _id: false, from: Number, label: String }]
}, { _id: false });
const measureShape = {
  name: { type: String, required: true }, description: String,
  unitType: { type: String, enum: UNIT_TYPES, default: 'number' }, unit: String,
  direction: { type: String, enum: DIRECTIONS, default: 'higher' },
  method: { type: String, enum: METHODS, default: 'linear' },
  baseline: { type: Number, default: null }, target: { type: Number, default: null }
};

const templateSchema = new Schema({
  organizationId: { type: String, required: true, index: true },
  name: { type: String, required: true }, description: String,
  status: { type: String, enum: ['active', 'archived'], default: 'active' },
  isDefault: { type: Boolean, default: false },
  version: { type: Number, default: 1 },
  perspectives: [perspective], scoring,
  weightsEditable: { type: Boolean, default: true },
  // When on, a person's scorecard score is the goals part of their appraisal.
  feedsAppraisal: { type: Boolean, default: false },
  starters: [{ _id: false, perspectiveKey: String, title: String, measures: [new Schema(measureShape, { _id: false })] }],
  createdBy: actor, updatedBy: actor
}, { timestamps: true });
// Two people opening the page at once must not create two starting templates.
templateSchema.index({ organizationId: 1 }, { unique: true, partialFilterExpression: { isDefault: true }, name: 'one_default_scorecard_template' });

const measureSchema = new Schema({
  ...measureShape,
  weight: { type: Number, min: 0, max: 100, default: 0 },
  actual: { type: Number, default: null },
  notApplicable: { reason: String, by: actor, at: Date },
  updatedAt: Date, updatedBy: actor
});
const objectiveSchema = new Schema({
  perspectiveKey: { type: String, required: true }, title: { type: String, required: true }, description: String,
  weight: { type: Number, min: 0, max: 100, default: 0 },
  // The objective one level up that this one supports.
  parentObjectiveId: { type: Schema.Types.ObjectId, default: null }, parentTitle: String,
  measures: [measureSchema]
});

const scorecardSchema = new Schema({
  organizationId: { type: String, required: true, index: true },
  level: { type: String, enum: LEVELS, required: true },
  // A person's sign-in subject, or the team, department or organization id.
  ownerId: { type: String, required: true },
  owner: { name: String, email: String, jobTitle: String, departmentId: String, departmentName: String, teamId: String, teamName: String },
  periodId: { type: Schema.Types.ObjectId, ref: 'GoalPeriod', required: true },
  period: { name: String, startDate: Date, endDate: Date },
  template: { templateId: { type: Schema.Types.ObjectId, ref: 'ScorecardTemplate' }, name: String, version: Number, weightsEditable: Boolean, feedsAppraisal: Boolean },
  perspectives: [perspective], scoring,
  parentId: { type: Schema.Types.ObjectId, ref: 'Scorecard', default: null },
  objectives: [objectiveSchema],
  status: { type: String, enum: ['draft', 'active', 'finalised'], default: 'draft' },
  revision: { type: Number, default: 1 },
  score: { type: Number, default: null }, coverage: { type: Number, default: 0 }, grade: String,
  perspectiveScores: [{ _id: false, key: String, name: String, weight: Number, score: Number, coverage: Number, state: String }],
  finalised: { by: actor, at: Date, comment: String },
  createdBy: actor, updatedBy: actor, activatedAt: Date
}, { timestamps: true });
scorecardSchema.index({ organizationId: 1, periodId: 1, level: 1, ownerId: 1 }, { unique: true });
scorecardSchema.index({ organizationId: 1, ownerId: 1, status: 1 });
scorecardSchema.index({ organizationId: 1, parentId: 1 });

// Audit history. Written once and never changed.
const eventSchema = new Schema({
  organizationId: { type: String, required: true },
  scorecardId: { type: Schema.Types.ObjectId }, templateId: { type: Schema.Types.ObjectId },
  type: { type: String, required: true },
  actor: { type: new Schema(actor, { _id: false }), required: true },
  note: String, details: Schema.Types.Mixed,
  at: { type: Date, default: Date.now }
});
eventSchema.index({ organizationId: 1, scorecardId: 1, at: -1 });
eventSchema.index({ organizationId: 1, templateId: 1, at: -1 });

module.exports = {
  ScorecardTemplate: mongoose.models.ScorecardTemplate || mongoose.model('ScorecardTemplate', templateSchema),
  Scorecard: mongoose.models.Scorecard || mongoose.model('Scorecard', scorecardSchema),
  ScorecardEvent: mongoose.models.ScorecardEvent || mongoose.model('ScorecardEvent', eventSchema)
};
