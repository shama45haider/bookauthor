// Optional email: when SMTP_* settings are present, a new booking emails the owner
// and sends the visitor a short "we received your request" note.
'use strict';

let transport = null;
function getTransport() {
  if (!process.env.SMTP_HOST) return null;
  if (!transport) {
    const nodemailer = require('nodemailer');
    const port = Number(process.env.SMTP_PORT) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? /^(1|true|yes)$/i.test(process.env.SMTP_SECURE) : port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return transport;
}

const configured = () => !!process.env.SMTP_HOST;

function prettyDate(iso) {
  return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

async function bookingReceived(b) {
  const t = getTransport();
  if (!t) return;
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  const site = process.env.SITE_NAME || 'Successful Marriage';
  const jobs = [];
  if (process.env.NOTIFY_EMAIL) {
    jobs.push(t.sendMail({
      from,
      to: process.env.NOTIFY_EMAIL,
      replyTo: b.email,
      subject: `New appointment request: ${b.name}, ${prettyDate(b.date)}`,
      text: [
        `New appointment request on the ${site} website.`,
        '',
        `Date:    ${prettyDate(b.date)}`,
        `Name:    ${b.name}`,
        `Email:   ${b.email}`,
        `Phone:   ${b.phone}`,
        b.message ? `Message: ${b.message}` : '',
        '',
        'Reply to this email to answer them directly, or open the admin dashboard' + (process.env.PANEL_HOST ? ': https://' + process.env.PANEL_HOST.trim() + '/portal/' : '.'),
      ].join('\n'),
    }));
  }
  if (!/^(0|false|no)$/i.test(process.env.SEND_CONFIRMATION || '')) {
    jobs.push(t.sendMail({
      from,
      to: b.email,
      replyTo: process.env.NOTIFY_EMAIL || from,
      subject: `We received your appointment request`,
      text: [
        `Dear ${b.name},`,
        '',
        `Thank you for your request for an appointment on ${prettyDate(b.date)}.`,
        'We will be in touch by email shortly to confirm a time.',
        '',
        site,
      ].join('\n'),
    }));
  }
  await Promise.all(jobs);
}

module.exports = { configured, bookingReceived };
