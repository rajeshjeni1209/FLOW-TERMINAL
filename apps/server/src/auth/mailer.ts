import nodemailer from 'nodemailer';
import { config } from '../config.js';

/** SMTP mailer for the password-reset code (Gmail by default: SMTP_USER = the Gmail address, SMTP_PASS = a Google App Password). */
export const mailConfigured = !!(config.SMTP_USER && config.SMTP_PASS);

export async function sendResetCode(to: string, code: string, minutes: number): Promise<void> {
  if (!mailConfigured) throw new Error('SMTP_USER / SMTP_PASS are not set in .env');
  const secure = config.SMTP_SECURE ? config.SMTP_SECURE === 'true' : config.SMTP_PORT === 465;
  // secure=false → STARTTLS is required (never send the password over a plain connection).
  const transport = nodemailer.createTransport({ host: config.SMTP_HOST, port: config.SMTP_PORT, secure, requireTLS: !secure,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS } });
  await transport.sendMail({
    from: config.SMTP_FROM ?? `FLOW TERMINAL <${config.SMTP_USER}>`, to,
    subject: `FLOW TERMINAL password reset code: ${code}`,
    text: `Your FLOW TERMINAL password reset code is ${code}.\n\nIt is valid for ${minutes} minutes and can be used once.\nIf you did not ask for it, ignore this mail — your password stays the same.`
  });
}

/** Plain operational alert (e.g. order-flow capture problems) to the recovery address. Never includes secrets or tokens. */
export async function sendAlertMail(to: string, subject: string, text: string): Promise<void> {
  if (!mailConfigured) throw new Error('SMTP_USER / SMTP_PASS are not set in .env');
  const secure = config.SMTP_SECURE ? config.SMTP_SECURE === 'true' : config.SMTP_PORT === 465;
  const transport = nodemailer.createTransport({ host: config.SMTP_HOST, port: config.SMTP_PORT, secure, requireTLS: !secure,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS } });
  await transport.sendMail({ from: config.SMTP_FROM ?? `FLOW TERMINAL <${config.SMTP_USER}>`, to, subject, text });
}
