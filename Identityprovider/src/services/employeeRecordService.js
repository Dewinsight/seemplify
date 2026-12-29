import crypto from 'crypto'
import mongoose from 'mongoose'
import { Account } from '../models/Account.js'
import { EmploymentRecord } from '../models/EmploymentRecord.js'
import { Organization } from '../models/Organization.js'
import { Team } from '../models/Team.js'
import { buildEmployeeRecords } from '../utils/peopleDirectory.js'

const ACCOUNT_FIELDS = 'sub email profile.name profile.picture'
const CHANGE_TYPES = new Set(['promotion', 'transfer'])
const LEASE_MS = 2 * 60 * 1000
const MAX_ATTEMPTS = 8

export function employeeError(statusCode, message, code) {
  return Object.assign(new Error(message), { statusCode, code })
}

const text = (value, limit = 200) => String(value ?? '').trim().slice(0, limit)
const hashOf = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')

async function loadOrganization(organizationId) {
  if (!mongoose.isValidObjectId(organizationId)) throw employeeError(404, 'Organization not found', 'ORGANIZATION_NOT_FOUND')
  const organization = await Organization.findById(organizationId).populate('members.account', ACCOUNT_FIELDS)
  if (!organization) throw employeeError(404, 'Organization not found', 'ORGANIZATION_NOT_FOUND')
  const teams = await Team.find({ organization: organization._id })
    .select('organization name parentTeam department manager members').lean()
  return { organization, teams }
}

export async function listEmployees({ organizationId, status = 'active', subjectIds = null }) {
  const { organization, teams } = await loadOrganization(organizationId)
  const wanted = Array.isArray(subjectIds) ? new Set(subjectIds.map(String)) : null
  const employees = buildEmployeeRecords({ organization, teams, includeInactive: status !== 'active' })
    .filter(person => !wanted || wanted.has(person.userId) || wanted.has(person.idpSubject))
  const active = buildEmployeeRecords({ organization, teams })
  const byId = new Map(active.map(person => [person.userId, person]))
  return {
    organizationId: String(organization._id),
    organizationName: organization.name,
    employees,
    departments: (organization.departments || []).map(department => ({ id: String(department._id), name: department.name })),
    teams: teams.map(team => {
      const manager = (team.members || []).find(member => member.role === 'line_manager' && member.status !== 'inactive')
      return {
        id: String(team._id),
        name: team.name,
        departmentId: team.department ? String(team.department) : null,
        managerId: manager ? String(manager.account) : null,
        managerName: manager ? byId.get(String(manager.account))?.name || '' : ''
      }
    })
  }
}

function positionOf(employee) {
  return {
    designation: employee.designation,
    departmentId: employee.departmentId,
    departmentName: employee.departmentName,
    teamId: employee.teams[0]?.id || null,
    teamName: employee.teams[0]?.name || '',
    managerId: employee.managerId,
    managerName: employee.managerName
  }
}

async function currentEmployee(organizationId, accountId) {
  const { employees } = await listEmployees({ organizationId, subjectIds: [String(accountId)] })
  if (!employees[0]) throw employeeError(409, 'This person is not an active employee', 'EMPLOYEE_NOT_ACTIVE')
  return employees[0]
}

// Everyone's teams sit in one department. Moving someone who also manages a
// team elsewhere would break that, so HR settles the other team first.
async function assertTeamMovePossible(employee, teamId, organizationId) {
  const target = await Team.findOne({ _id: teamId, organization: organizationId }).select('name department').lean()
  if (!target) throw employeeError(409, 'The new team does not belong to this organization', 'TEAM_NOT_FOUND')
  const others = await Team.find({
    organization: organizationId,
    _id: { $in: employee.teams.map(team => team.id).filter(id => id !== String(teamId)) }
  }).select('name department members').lean()
  const blocking = others.find((team) => {
    const role = team.members.find(member => String(member.account) === employee.userId)?.role
    const leaves = String(team._id) === employee.teams[0]?.id && role === 'member'
    return !leaves && String(team.department || '') !== String(target.department || '')
  })
  if (blocking) {
    throw employeeError(409, `${employee.name} also belongs to ${blocking.name}, in another department. Update that team before moving them.`, 'TEAM_IN_OTHER_DEPARTMENT')
  }
}

// Moves the person's team and sets the job title. Department and line manager
// follow the team, which is where Identity keeps them.
async function applyChange(record, { notify }) {
  const organizationId = String(record.organization)
  const accountId = String(record.account)
  // The first attempt fixes what "before" was, so a retry after a partial
  // failure still knows which team to leave.
  if (!record.startedAt) {
    const employee = await currentEmployee(organizationId, accountId)
    if (record.changes?.teamId) await assertTeamMovePossible(employee, record.changes.teamId, record.organization)
    record.before = positionOf(employee)
    record.startedAt = new Date()
    await record.save()
  }

  const teamId = record.changes?.teamId
  if (teamId) {
    const target = await Team.findOne({ _id: teamId, organization: record.organization })
    if (!target) throw employeeError(409, 'The new team no longer exists', 'TEAM_NOT_FOUND')
    const isIn = (team) => team?.members.find(member => String(member.account) === accountId && member.status !== 'inactive')
    if (!isIn(target)) await target.addMember(accountId, 'member')
    // Leave the team they reported through. A team they manage is a separate
    // decision for HR, so that membership stays.
    if (record.before?.teamId && record.before.teamId !== teamId) {
      const previous = await Team.findOne({ _id: record.before.teamId, organization: record.organization })
      if (isIn(previous)?.role === 'member') await previous.removeMember(accountId)
    }
  }
  if (record.changes?.designation) {
    const organization = await Organization.findById(record.organization)
    await organization.updateMemberDetails(accountId, { designation: record.changes.designation }, null)
  }

  const after = await currentEmployee(organizationId, accountId)
  record.after = positionOf(after)
  record.status = 'applied'
  record.appliedAt = new Date()
  record.lastError = undefined
  record.leaseUntil = undefined
  await record.save()
  const account = await Account.findById(accountId).select('sub email profile.name')
  await notify({ record, account, employee: after }).catch(error => console.error('Employment change notification failed:', error))
  return record
}

export async function requestEmploymentChange(body, { notify = async () => {}, serviceId = '' } = {}) {
  const idempotencyKey = text(body.idempotencyKey, 200)
  if (!idempotencyKey) throw employeeError(400, 'idempotencyKey is required', 'IDEMPOTENCY_KEY_REQUIRED')
  if (!CHANGE_TYPES.has(body.type)) throw employeeError(400, 'type must be promotion or transfer', 'INVALID_CHANGE_TYPE')
  const effectiveAt = new Date(body.effectiveAt || Date.now())
  if (Number.isNaN(effectiveAt.getTime())) throw employeeError(400, 'effectiveAt is not a date', 'INVALID_EFFECTIVE_DATE')
  const changes = { designation: text(body.changes?.designation, 120), teamId: text(body.changes?.teamId, 40) }
  if (!changes.designation && !changes.teamId) throw employeeError(400, 'Nothing would change', 'NO_CHANGES')
  if (changes.teamId && !mongoose.isValidObjectId(changes.teamId)) throw employeeError(400, 'The team is not valid', 'TEAM_NOT_FOUND')

  // A request without a date means "now", which must not make a retry look new.
  const requestHash = hashOf({ organizationId: String(body.organizationId), employeeId: String(body.employeeId), type: body.type, effectiveAt: body.effectiveAt ? effectiveAt.toISOString() : '', changes })
  const replay = async (existing) => {
    if (existing.requestHash !== requestHash) throw employeeError(409, 'This request key was already used for a different change', 'IDEMPOTENCY_CONFLICT')
    if (existing.status === 'failed') return applyChange(existing, { notify })
    return existing
  }
  const existing = await EmploymentRecord.findOne({ idempotencyKey })
  if (existing) return replay(existing)

  const employee = await currentEmployee(body.organizationId, body.employeeId)
  if (changes.teamId) await assertTeamMovePossible(employee, changes.teamId, body.organizationId)
  const due = effectiveAt <= new Date()
  let record
  try {
    record = await EmploymentRecord.create({
      organization: body.organizationId,
      account: employee.userId,
      type: body.type,
      effectiveAt,
      status: due ? 'applying' : 'scheduled',
      leaseUntil: due ? new Date(Date.now() + LEASE_MS) : undefined,
      before: positionOf(employee),
      changes,
      reason: text(body.reason, 1000),
      source: { service: serviceId, transitionId: text(body.transitionId, 80) },
      idempotencyKey,
      requestHash
    })
  } catch (error) {
    // The same request arrived twice at once; the first one owns the change.
    if (error?.code !== 11000) throw error
    return replay(await EmploymentRecord.findOne({ idempotencyKey }))
  }
  if (!due) return record
  try {
    return await applyChange(record, { notify })
  } catch (error) {
    record.status = 'failed'
    record.lastError = text(error.message, 1000)
    await record.save()
    throw error
  }
}

export async function cancelEmploymentChange({ organizationId, idempotencyKey }) {
  const record = await EmploymentRecord.findOneAndUpdate(
    { organization: organizationId, idempotencyKey: String(idempotencyKey || ''), status: 'scheduled' },
    { $set: { status: 'cancelled' } },
    { new: true }
  )
  if (!record) throw employeeError(409, 'There is no scheduled change to cancel', 'NOTHING_SCHEDULED')
  return record
}

/** Applies scheduled changes whose date has come. Safe to run on several servers. */
export async function processDueEmploymentChanges({ notify = async () => {}, limit = 20 } = {}) {
  let processed = 0
  for (; processed < limit; processed += 1) {
    const now = new Date()
    const record = await EmploymentRecord.findOneAndUpdate(
      { $or: [
        { status: 'scheduled', effectiveAt: { $lte: now }, nextAttemptAt: { $lte: now } },
        { status: 'applying', leaseUntil: { $lt: now } }
      ] },
      { $set: { status: 'applying', leaseUntil: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
      { sort: { effectiveAt: 1 }, new: true }
    )
    if (!record) break
    try {
      await applyChange(record, { notify })
    } catch (error) {
      record.status = record.attempts >= MAX_ATTEMPTS ? 'failed' : 'scheduled'
      record.lastError = text(error.message, 1000)
      record.nextAttemptAt = new Date(Date.now() + 15000 * (2 ** record.attempts))
      record.leaseUntil = undefined
      await record.save()
      console.error('Scheduled employment change failed:', error.message)
    }
  }
  return { processed }
}

/** Adds a joined/exit/retirement/reactivated row. Never fails the caller. */
export async function recordEmploymentEvent({ organizationId, accountId, type, effectiveAt, reason = '', source = {}, idempotencyKey }) {
  try {
    const { employees } = await listEmployees({ organizationId, status: 'all', subjectIds: [String(accountId)] })
    const position = employees[0] ? positionOf(employees[0]) : undefined
    const leaving = ['exit', 'retirement'].includes(type)
    await EmploymentRecord.create({
      organization: organizationId, account: accountId, type,
      effectiveAt: effectiveAt || new Date(), appliedAt: new Date(), reason: text(reason, 1000), source,
      ...(leaving ? { before: position } : { after: position }),
      idempotencyKey: `${idempotencyKey}:history`
    })
  } catch (error) {
    if (error?.code !== 11000) console.error('Employment history could not be written:', error.message)
  }
}

export async function employmentHistory(organizationId, accountId) {
  if (!mongoose.isValidObjectId(accountId)) return []
  const rows = await EmploymentRecord.find({ organization: organizationId, account: accountId, status: { $in: ['applied', 'scheduled'] } })
    .sort({ effectiveAt: -1 }).limit(50).lean()
  return rows.map(row => ({
    id: String(row._id), type: row.type, status: row.status, effectiveAt: row.effectiveAt,
    before: row.before || null, after: row.after || null, changes: row.changes || null
  }))
}
