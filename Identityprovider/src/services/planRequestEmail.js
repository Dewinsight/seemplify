import ejs from 'ejs'
import { formatMoney } from '../utils/planPricing.js'

// The address behind "Email us" on the website. It forwards to the sales team.
const SALES_EMAIL = 'mayowa.olutuyo+hello@aiinnigeria.com'

/** Everyone told about a new plan request: the sales inbox and every administrator, once each. */
export function planRequestRecipients(admins, sales = process.env.PLAN_REQUEST_EMAIL || SALES_EMAIL) {
  return [...new Set([sales, ...admins.map(admin => admin.email)]
    .map(email => String(email || '').trim().toLowerCase()).filter(Boolean))]
}

const oneLine = value => String(value ?? '').replace(/\s+/g, ' ').trim()

/** The email for one request. Everything a customer typed is escaped. */
export function planRequestEmail(request, baseUrl) {
  const hiring = request.aiHiring?.plan
  const details = [
    ['Organization', request.organization.name],
    ['Plan', request.plan.name],
    // An added AI hiring plan is the plan asked for, so it is not named twice.
    ['AI hiring', request.requestType === 'add_on' ? null : hiring?.name],
    ['Employees', request.employees],
    ['Countries', request.countries],
    ['Price', `${formatMoney(request.priceAtRequest, request.currency)} a ${request.billingCycle === 'yearly' ? 'year' : 'month'}`],
    ['Billed in', request.billingCountry],
    ['Type', request.requestTypeDisplay],
    ['Contact', request.contactInfo.name],
    ['Email', request.contactInfo.email],
    ['Phone', request.contactInfo.phone],
    ['Message', request.message]
  ].filter(([, value]) => value)
  const link = `${baseUrl}/admin/requests/${request._id}`
  const intro = 'Contact the customer and agree payment, then a Seemplify administrator can approve the request. The plan starts when it is approved.'
  return {
    subject: oneLine(`Plan request: ${request.organization.name}, ${request.plan.name}`),
    text: [intro, '', ...details.map(([label, value]) => `${label}: ${value}`), '', `Review the request: ${link}`].join('\n'),
    html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:24px;background:#f5f4f0;color:#191816;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.6;">
  <div style="max-width:560px;margin:0 auto;padding:32px;background:#ffffff;border:1px solid #dedbd2;border-radius:8px;">
    <h1 style="margin:0 0 12px;font-size:22px;font-weight:600;">New plan request</h1>
    <p style="margin:0 0 24px;">${intro}</p>
    <table style="width:100%;border-collapse:collapse;">${details.map(([label, value]) => `
      <tr><th scope="row" style="padding:8px 16px 8px 0;border-top:1px solid #dedbd2;color:#66635c;font-weight:400;text-align:left;vertical-align:top;">${label}</th><td style="padding:8px 0;border-top:1px solid #dedbd2;font-weight:600;white-space:pre-line;">${ejs.escapeXML(String(value))}</td></tr>`).join('')}
    </table>
    <p style="margin:28px 0 0;"><a href="${ejs.escapeXML(link)}" style="display:inline-block;padding:12px 20px;background:#191816;color:#ffffff;border-radius:8px;font-weight:600;text-decoration:none;">Review the request</a></p>
  </div>
</body>
</html>`
  }
}
