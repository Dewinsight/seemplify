import test from 'node:test'
import assert from 'node:assert/strict'
import Subscription from '../models/Subscription.js'
import { Organization } from '../models/Organization.js'
import { subscriptionService } from '../services/subscriptionService.js'

test('an orphaned subscription does not block grace cleanup for an existing organization', async () => {
  const saved = [], notified = [], cleared = []
  const orphan = { organization: null, async save() { saved.push('orphan') } }
  const live = { organization: 'existing', async save() { saved.push('existing') } }
  const original = [Subscription.findPastGracePeriod, Organization.findById, subscriptionService.notifyOrgOfAccessRemoval]
  Subscription.findPastGracePeriod = async () => [orphan, live]
  Organization.findById = async id => id === 'existing' ? { async updateSubscriptionCache(value) { cleared.push(value) } } : null
  subscriptionService.notifyOrgOfAccessRemoval = async value => notified.push(value)
  try {
    assert.equal(await subscriptionService.processGracePeriodEnd(), 1)
    assert.deepEqual(cleared, [null])
    assert.deepEqual(saved, ['existing'])
    assert.deepEqual(notified, [live])
    assert.equal(live.accessRemovalEmailSent, true)
    assert.equal(orphan.accessRemovalEmailSent, undefined)
  } finally {
    [Subscription.findPastGracePeriod, Organization.findById, subscriptionService.notifyOrgOfAccessRemoval] = original
  }
})
