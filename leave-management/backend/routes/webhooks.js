'use strict';

const express = require('express');
const sessionStore = require('../services/sessionStore');
const { verifyIdpWebhook } = require('../services/idpWebhookSecurity');
const {
  claimIdpWebhookEvent,
  markIdpWebhookProcessed,
  markIdpWebhookFailed,
} = require('../services/idpWebhookReceiptService');

const router = express.Router();

let websocketService = null;
try {
  websocketService = require('../services/websocketService');
} catch {
  // Session invalidation remains authoritative without WebSocket notices.
}

function verifyIdpSignature(req, res, next) {
  const result = verifyIdpWebhook({
    payload: req.body,
    rawBody: req.rawBody,
    eventHeader: req.headers['x-idp-event'],
    deliveryTimestamp: req.headers['x-idp-delivery-timestamp'],
    signature: req.headers['x-idp-signature-v2'],
  });
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error, code: result.code });
  }
  return next();
}

// Leave authority reads its own matrix and Identity's (HR = members.manage).
const LEAVE_RELEVANT_APP_IDS = new Set(['leave-management', 'identity']);

// Decide which Leave sessions an organization.access_control.updated event
// can affect. Anything this cannot narrow safely is organization-wide:
// events from an older IdP carry no scope or appIds and so fail safe.
function planAccessControlInvalidation(data = {}) {
  const appIds = Array.isArray(data.appIds) ? data.appIds.map(String) : null;
  if (appIds && !appIds.some((appId) => LEAVE_RELEVANT_APP_IDS.has(appId))) {
    return { target: 'none', reason: 'no Leave or Identity permission changed' };
  }
  const subject = String(data.subject || '').trim();
  if (data.scope === 'member' && subject) {
    return { target: 'member', subject, reason: 'one member changed' };
  }
  return { target: 'organization', reason: appIds ? 'Leave or Identity permissions changed' : 'change not narrowed' };
}

function stableSubject(data = {}) {
  return String(data.subject || data.userId || '').trim();
}

router.post('/idp', verifyIdpSignature, async (req, res) => {
  let receiptClaim;
  const { event, data: payloadData = {}, timestamp } = req.body;
  const userId = stableSubject(payloadData);
  const data = { ...payloadData, userId };

  console.log(`Received IDP webhook: ${event}`, {
    userId,
    teamId: data.teamId,
    action: data.action,
    timestamp,
  });

  try {
    receiptClaim = await claimIdpWebhookEvent(req.body);
    if (receiptClaim.duplicate) {
      return res.status(200).json({ received: true, event, eventId: req.body.eventId, duplicate: true });
    }
    if (!receiptClaim.claimed) {
      res.set('Retry-After', '1');
      return res.status(409).json({ error: 'Webhook event is already processing', retryable: true });
    }

    switch (event) {
      case 'team.member.removed':
        await sessionStore.invalidateUserSessions(userId);
        websocketService?.notifyUserLogout(userId, 'You have been removed from a team');
        break;

      case 'team.member.added':
        // Never grant from an asynchronously delivered payload. A delayed
        // add may arrive after removal; invalidate and obtain authoritative
        // claims through a fresh IdP login instead.
        await sessionStore.invalidateUserSessions(userId);
        break;

      case 'team.member.role_changed':
        // A demotion is authorization-sensitive. A fresh login is safer than
        // retaining stale privileged claims during an IdP outage.
        await sessionStore.invalidateUserSessions(userId);
        websocketService?.notifyUserLogout(userId, 'Your team role has changed');
        break;

      case 'team.manager.changed':
        if (data.oldManagerId) await sessionStore.invalidateUserSessions(data.oldManagerId);
        if (data.newManagerId) await sessionStore.invalidateUserSessions(data.newManagerId);
        break;

      case 'organization.member.removed':
      case 'organization.member.role_changed':
      case 'organization.member.app_access_changed':
      case 'organization.member.app_access_updated':
        await sessionStore.invalidateUserSessions(userId);
        websocketService?.notifyUserLogout(userId, 'Your organization access has changed');
        break;

      case 'organization.member.added':
        await sessionStore.invalidateUserSessions(userId);
        break;

      case 'organization.access_control.updated': {
        // Leave sessions cache the IdP permission matrix. Drop the sessions
        // this change can affect; the next request re-authenticates and gets
        // authoritative claims. Never grant from the payload.
        const plan = planAccessControlInvalidation(payloadData);
        let removed = 0;
        if (plan.target === 'member') removed = await sessionStore.invalidateUserSessions(plan.subject);
        else if (plan.target === 'organization') removed = await sessionStore.invalidateOrganizationSessions(data.organizationId);
        console.log('Leave access-control change handled', {
          organizationId: data.organizationId,
          source: data.source || 'organization',
          action: data.action || null,
          target: plan.target,
          reason: plan.reason,
          removed,
        });
        break;
      }

      case 'user.session.invalidate':
        await sessionStore.invalidateUserSessions(userId);
        websocketService?.notifyUserLogout(userId, data.reason || 'Session invalidated by administrator');
        break;

      default:
        // Probe and forward-compatible events are authenticated, receipted and
        // intentionally side-effect free.
        console.log(`Unknown IDP event: ${event}`);
    }

    await markIdpWebhookProcessed(receiptClaim);
    return res.status(200).json({ received: true, event, eventId: req.body.eventId });
  } catch (error) {
    console.error('Webhook processing error:', error);
    if (receiptClaim?.claimed) {
      await markIdpWebhookFailed(receiptClaim, error).catch((receiptError) => {
        console.error('Webhook receipt failure update failed:', receiptError);
      });
    }
    return res.status(500).json({ error: 'Processing failed' });
  }
});

module.exports = router;
module.exports.planAccessControlInvalidation = planAccessControlInvalidation;
