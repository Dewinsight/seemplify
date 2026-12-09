const { format } = require('date-fns');
const { isConfigured, sendMail } = require('./mailClient');

let emailEnabled = false;

function initializeEmailService() {
  emailEnabled = isConfigured(process.env);
  if (emailEnabled) console.log('Email service initialized (Seemplify mail service)');
  else console.warn('Email service disabled (MAIL_API_BASE_URL / MAIL_API_TOKEN / MAIL_FROM_EMAIL missing)');
  return emailEnabled;
}

// Plain-text part: strip tags, then decode the entities escapeHtml produced
// (&amp; last, so "&amp;lt;" stays the literal text "&lt;").
function htmlToText(html) {
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// Subject lines carry Identity display names, which people can edit: no
// CR/LF (header injection at the mail service) and a bounded length.
function headerSafe(value, maxLength = 150) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

async function sendEmail(to, subject, htmlContent) {
  if (!emailEnabled) return { success: false, reason: 'Email service disabled' };
  if (!to) return { success: false, reason: 'Recipient email missing' };
  try {
    const data = await sendMail({
      to,
      subject: headerSafe(subject),
      html: htmlContent,
      text: htmlToText(htmlContent)
    }, process.env);
    return { success: true, messageId: data.messageId || null };
  } catch (error) {
    console.error(`Leave email send failed: ${subject}`, error.message);
    return { success: false, error: error.message };
  }
}

function leaveRange(request) {
  return `${format(new Date(request.startDate), 'MMM dd, yyyy')} - ${format(new Date(request.endDate), 'MMM dd, yyyy')}`;
}

function leaveName(request) {
  return request.leaveTypeName || String(request.leaveType || '').replace(/[-_]/g, ' ');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

async function sendLeaveRequestSubmittedToApprover(request) {
  const approver = request.assignedApprover;
  return sendLeaveRequestSubmittedToRecipient(request, approver);
}

async function sendLeaveRequestSubmittedToRecipient(request, recipient) {
  if (!recipient?.userEmail) return { success: false, reason: 'Approver email unavailable' };
  const html = `<html><body style="font-family: Arial, sans-serif; line-height: 1.5;">
    <h2>New Leave Request Awaiting Approval</h2>
    <p>Hello ${escapeHtml(recipient.userName || 'Approver')},</p>
    <p><strong>${escapeHtml(request.userName || 'An employee')}</strong> submitted a leave request for <strong>${escapeHtml(leaveName(request))}</strong>.</p>
    <p>Leave period: <strong>${escapeHtml(leaveRange(request))}</strong></p>
    <p>Total days: <strong>${escapeHtml(request.numberOfDays)}</strong></p>
    <p><a href="${process.env.FRONTEND_URL || 'http://localhost:5003'}/approvals">Review request</a></p>
  </body></html>`;
  return sendEmail(recipient.userEmail, `Leave request submitted by ${headerSafe(request.userName || 'employee', 80)}`, html);
}

async function sendLeaveRequestCreatedConfirmation(request) {
  if (!request.userEmail) return { success: false, reason: 'Requester email unavailable' };
  const html = `<html><body style="font-family: Arial, sans-serif; line-height: 1.5;">
    <h2>Leave Request Received</h2>
    <p>Hello ${request.userName || 'there'},</p>
    <p>Your leave request for <strong>${leaveName(request)}</strong> was submitted.</p>
    <p>Leave period: <strong>${leaveRange(request)}</strong></p>
    <p>Status: <strong>${request.status}</strong></p>
    <p><a href="${process.env.FRONTEND_URL || 'http://localhost:5003'}/leave-requests">View request</a></p>
  </body></html>`;
  return sendEmail(request.userEmail, `Leave request submitted (${leaveName(request)})`, html);
}

async function sendLeaveRequestApproved(request) {
  if (!request.userEmail) return { success: false, reason: 'Requester email unavailable' };
  const approverName = request.approvedBy?.userName || 'Approver';
  const comment = request.approvedBy?.comment || 'No comment provided';
  const html = `<html><body style="font-family: Arial, sans-serif; line-height: 1.5;">
    <h2>Leave Request Approved</h2>
    <p>Hello ${request.userName || 'there'},</p>
    <p>Your leave request for <strong>${leaveName(request)}</strong> has been approved by <strong>${approverName}</strong>.</p>
    <p>Leave period: <strong>${leaveRange(request)}</strong></p>
    <p>Comment: ${comment}</p>
    <p><a href="${process.env.FRONTEND_URL || 'http://localhost:5003'}/leave-requests/${request._id}">View request details</a></p>
  </body></html>`;
  return sendEmail(request.userEmail, `Leave request approved (${leaveName(request)})`, html);
}

async function sendLeaveRequestRejected(request) {
  if (!request.userEmail) return { success: false, reason: 'Requester email unavailable' };
  const rejectorName = request.rejectedBy?.userName || 'Approver';
  const reason = request.rejectedBy?.rejectionReason || 'No reason provided';
  const html = `<html><body style="font-family: Arial, sans-serif; line-height: 1.5;">
    <h2>Leave Request Rejected</h2>
    <p>Hello ${request.userName || 'there'},</p>
    <p>Your leave request for <strong>${leaveName(request)}</strong> was rejected by <strong>${rejectorName}</strong>.</p>
    <p>Leave period: <strong>${leaveRange(request)}</strong></p>
    <p>Reason: ${reason}</p>
    <p><a href="${process.env.FRONTEND_URL || 'http://localhost:5003'}/leave-requests/${request._id}">View request details</a></p>
  </body></html>`;
  return sendEmail(request.userEmail, `Leave request rejected (${leaveName(request)})`, html);
}

async function sendLeaveRequestCancelled(request) {
  const approverEmail = request.assignedApprover?.userEmail;
  if (!approverEmail) return { success: false, reason: 'Approver email unavailable' };
  const reason = request.cancelledBy?.cancellationReason || 'No reason provided';
  const html = `<html><body style="font-family: Arial, sans-serif; line-height: 1.5;">
    <h2>Leave Request Cancelled</h2>
    <p>Hello ${request.assignedApprover?.userName || 'Approver'},</p>
    <p><strong>${request.userName || 'An employee'}</strong> cancelled a leave request for <strong>${leaveName(request)}</strong>.</p>
    <p>Leave period: <strong>${leaveRange(request)}</strong></p>
    <p>Cancellation reason: ${reason}</p>
  </body></html>`;
  return sendEmail(approverEmail, `Leave request cancelled by ${request.userName || 'employee'}`, html);
}

async function sendLeaveEntitlementAdjusted(adjustment) {
  if (!adjustment.userEmail) return { success: false, reason: 'Employee email unavailable' };
  const changes = {
    add: `${adjustment.delta} day(s) added`,
    deduct: `${Math.abs(adjustment.delta)} day(s) deducted`,
    set: `total set from ${adjustment.previousTotal} to ${adjustment.newTotal} day(s)`,
    reset: `reset to the organization default of ${adjustment.newTotal} day(s)`,
  };
  const change = changes[adjustment.operation] || `total changed from ${adjustment.previousTotal} to ${adjustment.newTotal} day(s)`;
  const html = `<html><body style="font-family: Arial, sans-serif; line-height: 1.5;">
    <h2>Your leave entitlement changed</h2>
    <p>Hello ${escapeHtml(adjustment.userName || 'there')},</p>
    <p>An administrator updated your <strong>${escapeHtml(adjustment.leaveTypeName)}</strong> entitlement for ${adjustment.year}.</p>
    <p>Change: <strong>${change}</strong><br />New total: <strong>${adjustment.newTotal} day(s)</strong></p>
    <p>Reason: ${escapeHtml(adjustment.reason)}</p>
    <p><a href="${process.env.FRONTEND_URL || 'http://localhost:5003'}/dashboard">View your leave balance and history</a></p>
  </body></html>`;
  return sendEmail(adjustment.userEmail, `Your ${adjustment.leaveTypeName} entitlement changed`, html);
}

// Reliever emails (SS-5) share the employee's name, dates and handover note,
// but never the leave type or reason.
async function sendRelieverAssigned(request) {
  const reliever = request.reliever;
  if (!reliever?.userEmail) return { success: false, reason: 'Reliever email unavailable' };
  const note = request.handoverNote
    ? `<p>Handover note:</p><blockquote style="margin:0;padding:8px 12px;border-left:3px solid #ccc;">${escapeHtml(request.handoverNote)}</blockquote>`
    : '<p>No handover note was added.</p>';
  const html = `<html><body style="font-family: Arial, sans-serif; line-height: 1.5;">
    <h2>You have been named as a reliever</h2>
    <p>Hello ${escapeHtml(reliever.userName || 'there')},</p>
    <p><strong>${escapeHtml(request.userName || 'A colleague')}</strong> has named you to cover their work while they are on leave.</p>
    <p>Dates: <strong>${leaveRange(request)}</strong><br />Status: <strong>${escapeHtml(request.status)}</strong></p>
    ${note}
  </body></html>`;
  return sendEmail(reliever.userEmail, `${request.userName || 'A colleague'} named you as their reliever`, html);
}

const RELIEVER_UPDATES = {
  approved: 'has been approved, so please plan to cover these dates',
  rejected: 'was not approved, so you do not need to cover these dates',
  cancelled: 'was cancelled, so you do not need to cover these dates',
};

async function sendRelieverUpdate(request, outcome) {
  const reliever = request.reliever;
  if (!reliever?.userEmail) return { success: false, reason: 'Reliever email unavailable' };
  const update = RELIEVER_UPDATES[outcome];
  if (!update) return { success: false, reason: `No reliever update for ${outcome}` };
  const html = `<html><body style="font-family: Arial, sans-serif; line-height: 1.5;">
    <h2>Update on the leave you are covering</h2>
    <p>Hello ${escapeHtml(reliever.userName || 'there')},</p>
    <p>The leave you are covering for <strong>${escapeHtml(request.userName || 'a colleague')}</strong> (${leaveRange(request)}) ${update}.</p>
  </body></html>`;
  return sendEmail(reliever.userEmail, `Leave you are covering was ${outcome}`, html);
}

module.exports = {
  initializeEmailService,
  sendRelieverAssigned,
  sendRelieverUpdate,
  sendLeaveRequestSubmittedToApprover,
  sendLeaveRequestSubmittedToRecipient,
  // Exported for tests.
  escapeHtml,
  headerSafe,
  htmlToText,
  sendLeaveRequestCreatedConfirmation,
  sendLeaveRequestApproved,
  sendLeaveRequestRejected,
  sendLeaveRequestCancelled,
  sendLeaveEntitlementAdjusted,
};
