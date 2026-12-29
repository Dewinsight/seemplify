import express from 'express'
import {
  cancelEmploymentChange, employmentHistory, listEmployees, requestEmploymentChange
} from '../services/employeeRecordService.js'

// Employee records for People Transitions (signed service calls only):
//   POST /directory          active employees with position and line manager
//   POST /employment-change  promotion or transfer, now or on a later date
//   POST /employment-change/cancel
//   POST /history
const ALLOWED_SERVICES = new Set(['recruiter', 'unknown-service'])

export function createInternalEmployeesRouter({ auth, notify, service = { cancelEmploymentChange, employmentHistory, listEmployees, requestEmploymentChange } }) {
  const router = express.Router()
  router.use(auth)
  router.use((req, res, next) => {
    // `unknown-service` is only possible where no secret is configured, which
    // the shared check refuses in production.
    if (ALLOWED_SERVICES.has(req.serviceId || 'unknown-service')) return next()
    return res.status(403).json({ error: 'This service cannot read employee records', code: 'SERVICE_NOT_ALLOWED' })
  })

  const answer = (handler) => async (req, res) => {
    try {
      return res.json(await handler(req.body || {}, req))
    } catch (error) {
      const status = error.statusCode || 500
      if (status === 500) console.error('Employee records request failed:', error)
      return res.status(status).json({ error: status === 500 ? 'Employee records request failed' : error.message, code: error.code })
    }
  }
  const changeView = (record) => ({
    id: String(record._id), status: record.status, type: record.type, effectiveAt: record.effectiveAt,
    before: record.before, after: record.after || null, appliedAt: record.appliedAt || null
  })

  router.post('/directory', answer((body) => service.listEmployees({
    organizationId: body.organizationId,
    status: body.status === 'all' ? 'all' : 'active',
    subjectIds: Array.isArray(body.subjectIds) ? body.subjectIds.slice(0, 500) : null
  })))
  router.post('/employment-change', answer(async (body, req) =>
    changeView(await service.requestEmploymentChange(body, { notify, serviceId: req.serviceId || '' }))))
  router.post('/employment-change/cancel', answer(async (body) => changeView(await service.cancelEmploymentChange(body))))
  router.post('/history', answer(async (body) => ({ history: await service.employmentHistory(body.organizationId, body.employeeId) })))
  return router
}
