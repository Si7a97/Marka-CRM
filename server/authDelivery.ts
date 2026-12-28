import nodemailer from 'nodemailer';

/**
 * Real Email & SMS delivery provider interfaces for MARKA CRM onboarding
 * (invitations, password recovery OTP codes, and phone verification OTP codes).
 *
 * Supports:
 * - Resend API (HTTPS)
 * - SendGrid API (HTTPS)
 * - Standard SMTP via nodemailer (Namecheap Private Email, Hetzner Postfix/Mailcow, Brevo, SES, etc.)
 * - Generic Email Webhook
 * - Twilio SMS
 *
 * Strictly NO fake delivery, NO hardcoded credentials, and NO production OTP bypass.
 * When a provider is not configured, returns `status: 'not_configured'` honestly.
 */

export type DeliveryStatus = 'sent' | 'not_configured' | 'failed';
export type EmailProviderName = 'resend' | 'sendgrid' | 'smtp' | 'webhook' | 'none';
export type DeliveryProviderName = EmailProviderName | 'twilio';

export interface DeliveryResult {
  delivered: boolean;
  status: DeliveryStatus;
  provider: DeliveryProviderName;
  reason?: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface SmsMessage {
  to: string;
  body: string;
}

export function resolveEmailFromAddress(): string {
  const explicit = (process.env.AUTH_EMAIL_FROM || process.env.SMTP_FROM || '').trim();
  if (explicit) return explicit;
  const smtpUser = (process.env.SMTP_USER || '').trim();
  if (smtpUser && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(smtpUser)) {
    return smtpUser;
  }
  return '';
}

function formatFromHeader(address: string): string {
  if (!address || address.includes('<')) return address;
  const displayName = (process.env.AUTH_EMAIL_FROM_NAME || '').trim();
  if (!displayName) return address;
  const safeName = displayName.replace(/[\r\n"<>]/g, '').trim();
  return safeName ? `"${safeName}" <${address}>` : address;
}

export interface ResolvedSmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  rejectUnauthorized: boolean;
}

export function resolveSmtpConfig(): ResolvedSmtpConfig | null {
  const host = (process.env.SMTP_HOST || '').trim();
  if (!host) return null;
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  // Reject half-configured credentials (e.g. username set without password or vice versa)
  if ((user && !pass) || (!user && pass)) return null;

  const from = resolveEmailFromAddress();
  if (!from) return null;

  const rawPort = Number((process.env.SMTP_PORT || '').trim());
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 587;
  const rawSecure = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  const secure =
    rawSecure === 'true' || rawSecure === '1'
      ? true
      : rawSecure === 'false' || rawSecure === '0'
        ? false
        : port === 465;

  const rejectUnauthorized =
    (process.env.SMTP_REJECT_UNAUTHORIZED || '').trim().toLowerCase() !== 'false';

  return { host, port, secure, user, pass, from, rejectUnauthorized };
}

export function getEmailProviderStatus(): {
  configured: boolean;
  provider: EmailProviderName;
} {
  const from = resolveEmailFromAddress();
  if ((process.env.RESEND_API_KEY || '').trim() && from) {
    return { configured: true, provider: 'resend' };
  }
  if ((process.env.SENDGRID_API_KEY || '').trim() && from) {
    return { configured: true, provider: 'sendgrid' };
  }
  if (resolveSmtpConfig()) {
    return { configured: true, provider: 'smtp' };
  }
  if ((process.env.AUTH_EMAIL_WEBHOOK_URL || '').trim()) {
    return { configured: true, provider: 'webhook' };
  }
  return { configured: false, provider: 'none' };
}

export function getSmsProviderStatus(): {
  configured: boolean;
  provider: 'twilio' | 'none';
} {
  const sid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
  const token = (process.env.TWILIO_AUTH_TOKEN || '').trim();
  const from = (process.env.TWILIO_FROM_NUMBER || '').trim();
  if (sid && token && from) {
    return { configured: true, provider: 'twilio' };
  }
  return { configured: false, provider: 'none' };
}

function createSmtpTransporter(cfg: ResolvedSmtpConfig) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    ...(cfg.user && cfg.pass ? { auth: { user: cfg.user, pass: cfg.pass } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    tls: {
      rejectUnauthorized: cfg.rejectUnauthorized,
    },
  });
}

function sanitizeMailError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Email delivery failed.';
  const code = (err as { code?: string; responseCode?: number } | null)?.code;
  const responseCode = (err as { responseCode?: number } | null)?.responseCode;
  if (code === 'ETIMEDOUT' || code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH') {
    return `SMTP connection error (${code}). Note: Hetzner blocks ports 25/465 by default — prefer port 587 (STARTTLS) or Resend/SendGrid HTTPS API.`;
  }
  if (responseCode === 535 || /auth/i.test(raw)) {
    return 'SMTP authentication failed (535). Verify SMTP_USER, SMTP_PASS, and that AUTH_EMAIL_FROM matches your mailbox.';
  }
  return raw.slice(0, 240);
}

export async function verifyEmailTransport(): Promise<{
  ok: boolean;
  configured: boolean;
  provider: EmailProviderName;
  fromAddress?: string;
  reason?: string;
}> {
  const status = getEmailProviderStatus();
  const from = resolveEmailFromAddress() || undefined;
  if (!status.configured) {
    return {
      ok: false,
      configured: false,
      provider: 'none',
      fromAddress: from,
      reason:
        'Email delivery is not configured. Configure RESEND_API_KEY + AUTH_EMAIL_FROM, SENDGRID_API_KEY + AUTH_EMAIL_FROM, or SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS.',
    };
  }
  if (status.provider === 'smtp') {
    const cfg = resolveSmtpConfig();
    if (!cfg) {
      return {
        ok: false,
        configured: false,
        provider: 'none',
        reason: 'Incomplete SMTP configuration.',
      };
    }
    try {
      const transporter = createSmtpTransporter(cfg);
      await transporter.verify();
      return { ok: true, configured: true, provider: 'smtp', fromAddress: cfg.from };
    } catch (err) {
      return {
        ok: false,
        configured: true,
        provider: 'smtp',
        fromAddress: cfg.from,
        reason: sanitizeMailError(err),
      };
    }
  }
  return {
    ok: true,
    configured: true,
    provider: status.provider,
    fromAddress: from,
  };
}

function isAllowedWebhookUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function sendAuthEmail(message: EmailMessage): Promise<DeliveryResult> {
  const status = getEmailProviderStatus();
  if (!status.configured) {
    return {
      delivered: false,
      status: 'not_configured',
      provider: 'none',
      reason:
        'Email delivery provider is not configured. Configure RESEND_API_KEY + AUTH_EMAIL_FROM, SENDGRID_API_KEY + AUTH_EMAIL_FROM, SMTP_HOST + SMTP_USER + SMTP_PASS, or AUTH_EMAIL_WEBHOOK_URL.',
    };
  }

  const rawFrom = resolveEmailFromAddress();
  const formattedFrom = formatFromHeader(rawFrom);
  try {
    if (status.provider === 'resend') {
      const apiKey = (process.env.RESEND_API_KEY || '').trim();
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: formattedFrom,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
      });
      if (!res.ok) {
        return {
          delivered: false,
          status: 'failed',
          provider: 'resend',
          reason: `Email provider returned HTTP ${res.status}.`,
        };
      }
      return { delivered: true, status: 'sent', provider: 'resend' };
    }

    if (status.provider === 'sendgrid') {
      const apiKey = (process.env.SENDGRID_API_KEY || '').trim();
      const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: message.to }] }],
          from: {
            email: rawFrom,
            ...((process.env.AUTH_EMAIL_FROM_NAME || '').trim()
              ? { name: (process.env.AUTH_EMAIL_FROM_NAME || '').trim() }
              : {}),
          },
          subject: message.subject,
          content: [
            { type: 'text/plain', value: message.text },
            { type: 'text/html', value: message.html },
          ],
        }),
      });
      if (!res.ok) {
        return {
          delivered: false,
          status: 'failed',
          provider: 'sendgrid',
          reason: `Email provider returned HTTP ${res.status}.`,
        };
      }
      return { delivered: true, status: 'sent', provider: 'sendgrid' };
    }

    if (status.provider === 'smtp') {
      const smtpCfg = resolveSmtpConfig();
      if (!smtpCfg) {
        return {
          delivered: false,
          status: 'not_configured',
          provider: 'none',
          reason: 'SMTP configuration is incomplete.',
        };
      }
      const transporter = createSmtpTransporter(smtpCfg);
      await transporter.sendMail({
        from: formatFromHeader(smtpCfg.from),
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
      return { delivered: true, status: 'sent', provider: 'smtp' };
    }

    if (status.provider === 'webhook') {
      const url = (process.env.AUTH_EMAIL_WEBHOOK_URL || '').trim();
      if (!isAllowedWebhookUrl(url)) {
        return {
          delivered: false,
          status: 'failed',
          provider: 'webhook',
          reason: 'AUTH_EMAIL_WEBHOOK_URL must be a public HTTP(S) endpoint.',
        };
      }
      const secret = (process.env.AUTH_EMAIL_WEBHOOK_SECRET || '').trim();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (secret) headers['X-Webhook-Secret'] = secret;
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ from: rawFrom || undefined, ...message }),
      });
      if (!res.ok) {
        return {
          delivered: false,
          status: 'failed',
          provider: 'webhook',
          reason: `Email webhook returned HTTP ${res.status}.`,
        };
      }
      return { delivered: true, status: 'sent', provider: 'webhook' };
    }
  } catch (err) {
    return {
      delivered: false,
      status: 'failed',
      provider: status.provider,
      reason: status.provider === 'smtp' ? sanitizeMailError(err) : err instanceof Error ? err.message : 'Email delivery failed.',
    };
  }

  return { delivered: false, status: 'not_configured', provider: 'none' };
}

export async function sendAuthSms(message: SmsMessage): Promise<DeliveryResult> {
  const status = getSmsProviderStatus();
  if (!status.configured) {
    return {
      delivered: false,
      status: 'not_configured',
      provider: 'none',
      reason:
        'SMS delivery provider is not configured. Configure TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER.',
    };
  }

  try {
    const sid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
    const token = (process.env.TWILIO_AUTH_TOKEN || '').trim();
    const from = (process.env.TWILIO_FROM_NUMBER || '').trim();
    const authHeader = `Basic ${Buffer.from(`${sid}:${token}`, 'utf8').toString('base64')}`;
    const body = new URLSearchParams({
      To: message.to,
      From: from,
      Body: message.body,
    });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      }
    );
    if (!res.ok) {
      return {
        delivered: false,
        status: 'failed',
        provider: 'twilio',
        reason: `SMS provider returned HTTP ${res.status}.`,
      };
    }
    return { delivered: true, status: 'sent', provider: 'twilio' };
  } catch (err) {
    return {
      delivered: false,
      status: 'failed',
      provider: 'twilio',
      reason: err instanceof Error ? err.message : 'SMS delivery failed.',
    };
  }
}

export function buildInvitationEmail(input: {
  name: string;
  role: string;
  workspaceName: string;
  invitedBy: string;
  activationUrl: string;
  expiresHours: number;
}): { subject: string; text: string; html: string } {
  const safeName = escapeHtml(input.name);
  const safeRole = escapeHtml(input.role);
  const safeWorkspace = escapeHtml(input.workspaceName);
  const safeInviter = escapeHtml(input.invitedBy);
  const safeUrl = escapeHtml(input.activationUrl);

  return {
    subject: `You are invited to MARKA CRM (${input.workspaceName})`,
    text: [
      `Hello ${input.name},`,
      '',
      `${input.invitedBy} invited you to join ${input.workspaceName} on MARKA CRM as ${input.role}.`,
      '',
      `Activate your account using this single-use link (valid for ${input.expiresHours} hours):`,
      input.activationUrl,
      '',
      'You can activate using your matching Google account or by creating your own password.',
      'If you were not expecting this invitation, you can safely ignore this email.',
    ].join('\n'),
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#1C1B2E;background:#FFFCF4;border:1px solid #D6CBB3;border-radius:10px;padding:28px;">
      <h2 style="margin:0 0 12px;font-size:20px;color:#1C1B2E;">Activate your MARKA CRM account</h2>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;">Hello ${safeName}, <strong>${safeInviter}</strong> has invited you to join <strong>${safeWorkspace}</strong> as <strong>${safeRole}</strong>.</p>
      <p style="margin:0 0 22px;"><a href="${safeUrl}" style="display:inline-block;background:#F4B731;color:#1C1B2E;font-weight:600;text-decoration:none;padding:12px 22px;border-radius:8px;border:1px solid #1C1B2E;">Activate Account</a></p>
      <p style="margin:0 0 8px;font-size:12px;color:#4B4A60;">This single-use link expires in ${input.expiresHours} hours. You may sign in with your matching Google email or set a password.</p>
      <p style="margin:0;font-size:11px;color:#76728A;word-break:break-all;">${safeUrl}</p>
    </div>`,
  };
}

export function buildRecoveryEmail(input: {
  code: string;
  expiresMinutes: number;
}): { subject: string; text: string; html: string } {
  const safeCode = escapeHtml(input.code);
  return {
    subject: 'Your MARKA CRM verification code',
    text: [
      `Your MARKA CRM password recovery code is: ${input.code}`,
      '',
      `This code expires in ${input.expiresMinutes} minutes and can only be used once.`,
      'If you did not request a password reset, you can safely ignore this email.',
    ].join('\n'),
    html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;color:#1C1B2E;background:#FFFCF4;border:1px solid #D6CBB3;border-radius:10px;padding:24px;">
      <h2 style="margin:0 0 12px;font-size:18px;color:#1C1B2E;">Password Recovery Code</h2>
      <p style="margin:0 0 16px;font-size:13px;line-height:1.6;">Use the verification code below to reset your MARKA CRM password:</p>
      <div style="font-family:monospace;font-size:28px;font-weight:700;letter-spacing:6px;padding:14px;background:#F3EAD9;border:1px solid #1C1B2E;border-radius:8px;text-align:center;margin-bottom:16px;">${safeCode}</div>
      <p style="margin:0;font-size:12px;color:#76728A;">Expires in ${input.expiresMinutes} minutes. Single-use only. If you did not request this, ignore this message.</p>
    </div>`,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
