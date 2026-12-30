import {
  OFFICIAL_SUBSCRIPTION_PLANS,
  SUBSCRIPTION_PLAN_ORDER,
  UNLIMITED_PLAN_FEATURES,
  getSubscriptionPlanSpec,
  normalizeSubscriptionPlanId,
} from '../../src/lib/aiCatalog.ts';
import type {
  SubscriptionPlanConfig,
  SubscriptionPlanId,
  SubscriptionResourceKey,
} from '../../src/types.ts';

export {
  OFFICIAL_SUBSCRIPTION_PLANS,
  SUBSCRIPTION_PLAN_ORDER,
  UNLIMITED_PLAN_FEATURES,
  getSubscriptionPlanSpec,
  normalizeSubscriptionPlanId,
};

export const SUBSCRIPTION_RESOURCE_META: Record<
  SubscriptionResourceKey,
  { labelEn: string; labelAr: string }
> = {
  teamMembers: { labelEn: 'Team Members', labelAr: 'أعضاء الفريق' },
  activeWorkflows: { labelEn: 'Active Automation Workflows', labelAr: 'مسارات الأتمتة النشطة' },
  monthlyExecutions: { labelEn: 'Monthly Automation Executions', labelAr: 'التنفيذات الشهرية للأتمتة' },
  connectedSocialAccounts: { labelEn: 'Connected Social Accounts', labelAr: 'حسابات التواصل المتصلة' },
  pipelines: { labelEn: 'Sales Pipelines', labelAr: 'مسارات المبيعات (Pipelines)' },
  bookingPages: { labelEn: 'Booking Pages', labelAr: 'صفحات الحجز' },
  aiSystemPromptWords: { labelEn: 'AI System Prompt Words', labelAr: 'كلمات تعليمات الـ AI (System Prompt)' },
  aiActions: { labelEn: 'AI Actions per Agent', labelAr: 'إجراءات الذكاء الاصطناعي لكل وكيل' },
};

export interface PlanPricingOverride {
  usdPriceMonthly?: number;
  egpPriceMonthly?: number;
}

export function buildEffectivePlanConfig(
  planId: SubscriptionPlanId,
  overrides?: Partial<Record<SubscriptionPlanId, PlanPricingOverride>>
): SubscriptionPlanConfig {
  const base = OFFICIAL_SUBSCRIPTION_PLANS[planId];
  const ov = overrides?.[planId];
  return {
    ...base,
    usdPriceMonthly:
      typeof ov?.usdPriceMonthly === 'number' && Number.isFinite(ov.usdPriceMonthly) && ov.usdPriceMonthly >= 0
        ? ov.usdPriceMonthly
        : base.usdPriceMonthly,
    egpPriceMonthly:
      typeof ov?.egpPriceMonthly === 'number' && Number.isFinite(ov.egpPriceMonthly) && ov.egpPriceMonthly >= 0
        ? ov.egpPriceMonthly
        : base.egpPriceMonthly,
    limits: { ...base.limits },
    unlimitedFeatures: [...base.unlimitedFeatures],
  };
}

function daysInUtcMonth(year: number, zeroBasedMonth: number): number {
  return new Date(Date.UTC(year, zeroBasedMonth + 1, 0)).getUTCDate();
}

function makeClampedUtcDate(
  baseYear: number,
  zeroBasedMonthOffset: number,
  anchorDay: number,
  hour: number,
  minute: number,
  second: number,
  ms: number
): Date {
  const probe = new Date(Date.UTC(baseYear, zeroBasedMonthOffset, 1));
  const y = probe.getUTCFullYear();
  const m = probe.getUTCMonth();
  const clampedDay = Math.min(anchorDay, daysInUtcMonth(y, m));
  return new Date(Date.UTC(y, m, clampedDay, hour, minute, second, ms));
}

/**
 * Computes the active monthly billing/usage cycle anchored to the subscription startDate.
 * Safely clamps end-of-month dates (e.g., Jan 31 -> Feb 28/29 -> Mar 31 -> Apr 30).
 */
export function computeBillingCycleWindow(
  startDateIso: string,
  nowMs = Date.now()
): { cycleKey: string; cycleStart: string; cycleEnd: string } {
  const parsedStart = Date.parse(startDateIso);
  const anchor = Number.isFinite(parsedStart) ? new Date(parsedStart) : new Date(nowMs);
  const now = new Date(nowMs);

  const aY = anchor.getUTCFullYear();
  const aM = anchor.getUTCMonth();
  const aD = anchor.getUTCDate();
  const aH = anchor.getUTCHours();
  const aMin = anchor.getUTCMinutes();
  const aSec = anchor.getUTCSeconds();
  const aMs = anchor.getUTCMilliseconds();

  let offset = 0;
  if (now.getTime() > anchor.getTime()) {
    offset = (now.getUTCFullYear() - aY) * 12 + (now.getUTCMonth() - aM);
    const candidate = makeClampedUtcDate(aY, aM + offset, aD, aH, aMin, aSec, aMs);
    if (now.getTime() < candidate.getTime()) {
      offset = Math.max(0, offset - 1);
    }
  }

  const cycleStartDate = makeClampedUtcDate(aY, aM + offset, aD, aH, aMin, aSec, aMs);
  const cycleEndDate = makeClampedUtcDate(aY, aM + offset + 1, aD, aH, aMin, aSec, aMs);

  return {
    cycleKey: cycleStartDate.toISOString().slice(0, 10),
    cycleStart: cycleStartDate.toISOString(),
    cycleEnd: cycleEndDate.toISOString(),
  };
}
