const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { processLifecycleEvent } = require('../services/lifecycleService');
const sessionStore = require('../services/sessionStore');

function verifySignature(req, source) {
    const secret = source === 'idp'
        ? process.env.IDP_WEBHOOK_SECRET
        : process.env.LEAVE_WEBHOOK_SECRET;
    if (!secret && process.env.NODE_ENV !== 'production') return true;
    if (!secret) return false;
    const headerName = source === 'idp' ? 'x-idp-signature' : 'x-leave-signature';
    const received = String(req.get(headerName) || '').replace(/^sha256=/, '');
    const expected = crypto.createHmac('sha256', secret).update(JSON.stringify(req.body)).digest('hex');
    if (!/^[a-f0-9]{64}$/i.test(received)) return false;
    return crypto.timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'));
}

// Sessions keep the access they started with for up to a day. End the ones an
// Identity change can affect; signing in again brings the current access.
async function endAffectedSessions(event, data = {}) {
    const subject = String(data.subject || data.userId || '').trim();
    switch (event) {
        case 'team.member.added':
        case 'team.member.removed':
        case 'team.member.role_changed':
        case 'organization.member.added':
        case 'organization.member.removed':
        case 'organization.member.deactivated':
        case 'organization.member.role_changed':
        case 'organization.member.app_access_changed':
        case 'organization.member.app_access_updated':
        case 'user.session.invalidate':
            await sessionStore.invalidateUserSessions(subject);
            break;
        case 'team.manager.changed':
            await sessionStore.invalidateUserSessions(data.oldManagerId);
            await sessionStore.invalidateUserSessions(data.newManagerId);
            break;
        case 'organization.access_control.updated': {
            const appIds = Array.isArray(data.appIds) ? data.appIds.map(String) : null;
            if (appIds && !appIds.some(appId => appId === 'time-attendance' || appId === 'identity')) break;
            if (data.scope === 'member' && subject) await sessionStore.invalidateUserSessions(subject);
            else await sessionStore.invalidateOrganizationSessions(data.organizationId);
            break;
        }
        default:
    }
}

// These change access only. They carry no staff details for the roster.
const ACCESS_ONLY_EVENTS = new Set(['organization.access_control.updated', 'user.session.invalidate']);

async function handle(source, req, res) {
    if (!verifySignature(req, source)) return res.status(401).json({ error: 'Invalid webhook signature' });
    if (source === 'idp' && req.body?.event === 'system.webhook_probe') {
        return res.status(200).json({
            received: true,
            event: req.body.event,
            eventId: req.body.eventId
        });
    }
    if (source === 'idp') {
        try {
            await endAffectedSessions(req.body?.event, req.body?.data);
        } catch (error) {
            console.error('Could not end sessions after an access change:', error.message);
            return res.status(503).json({ error: 'Sessions could not be ended', retryable: true });
        }
        if (ACCESS_ONLY_EVENTS.has(req.body?.event)) {
            return res.status(200).json({ received: true, event: req.body.event, eventId: req.body.eventId });
        }
    }
    try {
        const result = await processLifecycleEvent(
            source,
            req.body,
            req.get(source === 'idp' ? 'x-idp-event' : 'x-leave-event')
        );
        return res.status(result.duplicate ? 200 : 202).json({
            received: true,
            event: req.body?.event || req.get('x-idp-event'),
            eventId: req.body?.eventId,
            accepted: true,
            ...result
        });
    } catch (error) {
        console.error(`${source} webhook error:`, error);
        return res.status(400).json({ error: error.message || 'Webhook processing failed' });
    }
}

router.post('/idp', (req, res) => handle('idp', req, res));
router.post('/leave', (req, res) => handle('leave', req, res));

module.exports = router;
