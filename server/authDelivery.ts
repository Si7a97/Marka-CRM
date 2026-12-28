/**
 * Real Email & SMS delivery provider interfaces for MARKA CRM onboarding
 * (invitations, password recovery OTP codes, and phone verification OTP codes).
 *
 * Strictly NO fake delivery, NO hardcoded credentials, and NO production OTP bypass.
 * When a provider is not configured, returns `status: 'not_configured'` honestly.
 */

export type DeliveryStatus = 'sent' | 'not_configured' | 'failed';

export interface DeliveryResult {
  delivered: boolean;
  status: DeliveryStatus;
  provider: 'resend' | 'sendgrid' | 'webhook' | 'twilio' | 'none';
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

export function getEmailProviderStatus(): {
  configured: boolean;
  provider: 'resend' | 'sendgrid' | 'webhook' | 'none';
} {
  if ((process.env.RESEND_API_KEY || '').trim() && (process.env.AUTH_EMAIL_FROM || '').trim()) {
    return { configured: true, provider: 'resend' };
  }
  if ((process.env.SENDGRID_API_KEY || '').trim() && (process.env.AUTH_EMAIL_FROM || '').trim()) {
    return { configured: true, provider: 'sendgrid' };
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
        'Email delivery provider is not configured. Configure RESEND_API_KEY + AUTH_EMAIL_FROM, SENDGRID_API_KEY + AUTH_EMAIL_FROM, or AUTH_EMAIL_WEBHOOK_URL.',
    };
  }

  const from = (process.env.AUTH_EMAIL_FROM || '').trim();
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
          from,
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
          from: { email: from },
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
        body: JSON.stringify({ from: from || undefined, ...message }),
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
      reason: err instanceof Error ? err.message : 'Email delivery failed.',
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
