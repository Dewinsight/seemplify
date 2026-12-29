/**
 * Session Store for Performance Management
 * Handles session manipulation for webhook-triggered updates
 *
 * When IDP sends webhooks about team/org changes:
 * - Invalidate sessions for removed users
 * - Mark claims as needing refresh for updated users
 * - Update session data directly when possible
 */

// Get the session store instance (shared with main app)
let sessionStore = null

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * connect-mongo stores the Express session payload as a JSON string by
 * default. Include both the decoded-object shape (for compatible/custom
 * stores) and the serialized shape used in production.
 */
function buildSessionIdentityFilter(userId) {
  const normalizedUserId = String(userId || '').trim()
  if (!normalizedUserId) return null

  const escapedUserId = escapeRegExp(normalizedUserId)
  const serializedIdentity = new RegExp(
    `"(?:sub|id)"\\s*:\\s*"${escapedUserId}"`
  )

  return {
    $or: [
      { 'session.user.sub': normalizedUserId },
      { 'session.user.id': normalizedUserId },
      { 'session.passport.user.sub': normalizedUserId },
      { session: { $regex: serializedIdentity } },
    ],
  }
}

/** Sessions that hold claims for an organization, in either storage shape. */
function buildOrganizationSessionFilter(organizationId) {
  const normalized = String(organizationId || '').trim()
  if (!normalized) return null
  const serialized = new RegExp(
    `"(?:id|organizationId|currentOrganizationId)"\\s*:\\s*"${escapeRegExp(normalized)}"`
  )
  return {
    $or: [
      { 'session.currentOrganizationId': normalized },
      { 'session.user.organizations.id': normalized },
      { 'session.user.currentOrganization.id': normalized },
      { session: { $regex: serialized } },
    ],
  }
}

/**
 * Initialize session store connection
 * Call this during app startup
 */
function initSessionStore(store) {
  sessionStore = store
  console.log('✅ Session store initialized for webhook updates')
}

/**
 * Get MongoDB client from session store
 */
function getMongoClient() {
  if (!sessionStore) {
    console.warn('⚠️ Session store not initialized')
    return null
  }
  return sessionStore
}

function requireMongoClient() {
  const store = getMongoClient()
  if (!store) throw new Error('Performance session store is not initialized')
  return store
}

async function requireSessionCollection(store) {
  // connect-mongo 5 exposes collectionP. The older/custom store shapes are
  // retained for adapters, but production must use its real collection.
  const collection = await (store.collectionP || store.collectionPromise || store.collection)
  if (!collection) throw new Error('Performance session collection is unavailable')
  return collection
}

async function markSessionClaims(identityFilter, changes) {
  if (!identityFilter) return 0
  const collection = await requireSessionCollection(requireMongoClient())
  const sessions = await collection.find(identityFilter).toArray()
  let modified = 0
  for (const row of sessions) {
    // connect-mongo serializes sessions by default. Dot updates against that
    // string fail, and replacing without a predicate can overwrite a logout
    // or a concurrent request. Preserve the storage shape and compare value.
    const serialized = typeof row.session === 'string'
    const original = serialized ? JSON.parse(row.session) : row.session
    if (!original || typeof original !== 'object' || Array.isArray(original)) {
      throw new Error('Performance session payload is invalid')
    }
    const next = { ...original, claimsNeedRefresh: true, ...changes }
    const result = await collection.updateOne(
      { _id: row._id, session: row.session },
      { $set: { session: serialized ? JSON.stringify(next) : next } }
    )
    if (!result.matchedCount) {
      throw new Error('Performance session changed during claims refresh; retry the webhook')
    }
    modified += result.modifiedCount
  }
  return modified
}

/**
 * Invalidate all sessions for a user
 * Used when user is removed from team/org
 */
async function invalidateUserSessions(userId) {
  const store = requireMongoClient()

  const identityFilter = buildSessionIdentityFilter(userId)
  if (!identityFilter) return 0

  try {
    // Access the underlying MongoDB collection
    const collection = await requireSessionCollection(store)

    // Find and delete all sessions for this user
    const result = await collection.deleteMany(identityFilter)

    console.log(`🔒 Invalidated ${result.deletedCount} sessions for user ${userId}`)
    return result.deletedCount
  } catch (error) {
    console.error(`❌ Failed to invalidate sessions for user ${userId}:`, error)
    throw error
  }
}

/**
 * Update team claims in user's session
 * Used when user is added to a team
 */
async function updateUserTeamClaims(userId, newTeamData) {
  return markSessionClaims(buildSessionIdentityFilter(userId), { pendingTeamUpdate: newTeamData })
}

async function updateUserOrgClaims(userId, newOrgData) {
  return markSessionClaims(buildSessionIdentityFilter(userId), { pendingOrgUpdate: newOrgData })
}

async function refreshUserClaims(userId) {
  return markSessionClaims(buildSessionIdentityFilter(userId), {})
}

async function refreshOrganizationClaims(organizationId) {
  return markSessionClaims(buildOrganizationSessionFilter(organizationId), {})
}

/**
 * Get active session count for a user
 */
async function getUserSessionCount(userId) {
  const store = getMongoClient()
  if (!store) return 0

  try {
    const identityFilter = buildSessionIdentityFilter(userId)
    if (!identityFilter) return 0
    const collection = await requireSessionCollection(store)
    const count = await collection.countDocuments(identityFilter)

    return count
  } catch (error) {
    console.error(`❌ Failed to get session count for user ${userId}:`, error)
    return 0
  }
}

module.exports = {
  initSessionStore,
  buildSessionIdentityFilter,
  invalidateUserSessions,
  updateUserTeamClaims,
  updateUserOrgClaims,
  refreshUserClaims,
  refreshOrganizationClaims,
  getUserSessionCount,
}
