const nodemailer = require('nodemailer');
const config = require('../config/env');

async function sendEmail({ to, subject, text, html }, { deadlineMs } = {}) {
  const message = { to, subject, text, ...(html === undefined ? {} : { html }) };
  if (process.env.NODE_ENV === 'test' && globalThis.__JOB_CONNECT_TEST_SEND_EMAIL__) {
    return globalThis.__JOB_CONNECT_TEST_SEND_EMAIL__(message);
  }
  if (!to) return;
  if (!config.smtp.host || !config.smtp.user || !config.smtp.password) {
    console.warn('[email] SMTP is not configured; email was not sent.');
    return;
  }
  const transportOptions = {
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.smtp.user, pass: config.smtp.password }
  };
  const envelope = { from: config.smtp.from, ...message };
  if (deadlineMs === undefined) return nodemailer.createTransport(transportOptions).sendMail(envelope);

  // A single-use pool allows cancellation of an active send without transport-level requeue.
  const transporter = nodemailer.createTransport({
    ...transportOptions,
    pool: true,
    maxConnections: 1,
    maxMessages: 1,
    maxRequeues: 0,
    requireTLS: !config.smtp.secure,
    connectionTimeout: deadlineMs,
    greetingTimeout: deadlineMs,
    socketTimeout: deadlineMs,
    dnsTimeout: deadlineMs,
    disableFileAccess: true,
    disableUrlAccess: true
  });
  let timeout;
  try {
    const deadline = new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(Object.assign(new Error('SMTP delivery deadline exceeded'), {
        code: 'WELCOME_SMTP_DEADLINE',
        outcomeUnknown: true
      })), deadlineMs);
    });
    return await Promise.race([deadline, transporter.sendMail(envelope)]);
  } finally {
    clearTimeout(timeout);
    transporter.close({ force: true });
  }
}

module.exports = { sendEmail };
