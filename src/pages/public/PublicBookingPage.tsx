import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar as CalendarIcon,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Globe,
  Loader2,
  MapPin,
  Video,
  XCircle,
} from 'lucide-react';
import { calendarApi } from '../../lib/calendarApi.ts';
import type { BookingRouteMatch } from './publicRoutes.ts';
import type {
  Appointment,
  AvailableTimeSlot,
  BookingPage,
  BookingService,
} from '../../types.ts';

function isSafeHttpUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function getTodayDateStr(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatDateHeading(iso: string, tz: string, lang: 'en' | 'ar'): string {
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-US', {
      timeZone: tz,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

const COMMON_TIMEZONES = [
  'Africa/Cairo',
  'Asia/Riyadh',
  'Asia/Dubai',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'UTC',
];

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `bk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function PublicBookingPage({ route }: { route: BookingRouteMatch }) {
  if (route.kind === 'manage') {
    return <ManageBookingView token={route.token} />;
  }
  return <BookingFlowView tenantSlug={route.tenantSlug} pageSlug={route.pageSlug} />;
}

function BookingFlowView({ tenantSlug, pageSlug }: { tenantSlug: string; pageSlug: string }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<BookingPage | null>(null);
  const [tenantName, setTenantName] = useState('');
  const [tenantLogoUrl, setTenantLogoUrl] = useState<string | undefined>(undefined);
  const [services, setServices] = useState<BookingService[]>([]);
  const [calendarName, setCalendarName] = useState('');

  const [step, setStep] = useState<'service' | 'datetime' | 'details' | 'confirmed'>('service');
  const [selectedServiceId, setSelectedServiceId] = useState<string>('');
  const [timezone, setTimezone] = useState<string>(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Cairo';
    } catch {
      return 'Africa/Cairo';
    }
  });
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [slots, setSlots] = useState<AvailableTimeSlot[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<AvailableTimeSlot | null>(null);

  const [attendeeName, setAttendeeName] = useState('');
  const [attendeeEmail, setAttendeeEmail] = useState('');
  const [attendeePhone, setAttendeePhone] = useState('');
  const [notes, setNotes] = useState('');
  const [customResponses, setCustomResponses] = useState<Record<string, string | boolean | number>>({});
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [websiteHp, setWebsiteHp] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmedAppointment, setConfirmedAppointment] = useState<Appointment | null>(null);
  const [idempotencyKey] = useState<string>(() => createIdempotencyKey());

  const lang: 'en' | 'ar' = page?.language === 'ar' ? 'ar' : 'en';
  const isAr = lang === 'ar';

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    calendarApi
      .getPublicBookingPage(tenantSlug, pageSlug)
      .then((res) => {
        if (!active) return;
        setPage(res.page);
        setTenantName(res.tenantName);
        setTenantLogoUrl(res.tenantLogoUrl);
        setServices(res.services);
        setCalendarName(res.calendarName);
        const initialTz = res.timezone || timezone;
        setTimezone(initialTz);
        setSelectedDate(getTodayDateStr(initialTz));
        if (res.services.length === 1) {
          setSelectedServiceId(res.services[0].id);
          setStep('datetime');
        } else if (res.services.length === 0) {
          setStep('datetime');
        }
        document.title = `${res.page.title} · ${res.tenantName}`;
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Booking page could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantSlug, pageSlug]);

  const loadSlots = useCallback(async () => {
    if (!page || !selectedDate) return;
    setLoadingSlots(true);
    setSelectedSlot(null);
    try {
      const res = await calendarApi.getPublicAvailability(tenantSlug, pageSlug, {
        date: selectedDate,
        serviceId: selectedServiceId || undefined,
        timezone,
      });
      setSlots(res.slots || []);
    } catch {
      setSlots([]);
    } finally {
      setLoadingSlots(false);
    }
  }, [page, tenantSlug, pageSlug, selectedDate, selectedServiceId, timezone]);

  useEffect(() => {
    if (step === 'datetime') {
      void loadSlots();
    }
  }, [step, loadSlots]);

  const selectedService = useMemo(
    () => services.find((s) => s.id === selectedServiceId) || null,
    [services, selectedServiceId]
  );

  const brandColor = page?.branding?.primaryColor || '#F4B731';
  const tzOptions = useMemo(
    () => Array.from(new Set([timezone, page?.timezone || 'Africa/Cairo', ...COMMON_TIMEZONES])),
    [timezone, page?.timezone]
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!page || !selectedSlot) return;
    setSubmitError(null);

    if (!attendeeName.trim() || !attendeeEmail.trim()) {
      setSubmitError(isAr ? 'الاسم والبريد الإلكتروني مطلوبان.' : 'Name and email are required.');
      return;
    }
    if (page.policies.consentRequired && !consentAccepted) {
      setSubmitError(
        isAr ? 'يرجى الموافقة على الشروط قبل تأكيد الحجز.' : 'Please accept the booking terms to continue.'
      );
      return;
    }
    for (const field of page.customFields) {
      if (field.required) {
        const val = customResponses[field.key];
        if (field.type === 'checkbox' ? val !== true : !String(val ?? '').trim()) {
          setSubmitError(
            isAr ? `الحقل "${field.label}" مطلوب.` : `"${field.label}" is required.`
          );
          return;
        }
      }
    }

    setSubmitting(true);
    try {
      const res = await calendarApi.submitPublicBooking(tenantSlug, pageSlug, {
        serviceId: selectedServiceId || undefined,
        startTime: selectedSlot.startTime,
        timezone,
        attendeeName: attendeeName.trim(),
        attendeeEmail: attendeeEmail.trim(),
        attendeePhone: attendeePhone.trim() || undefined,
        notes: notes.trim() || undefined,
        customResponses,
        consentAccepted,
        website_hp: websiteHp,
        idempotencyKey,
      });
      setConfirmedAppointment(res.appointment);
      setStep('confirmed');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : isAr ? 'تعذر إتمام الحجز.' : 'Booking failed.');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div
        className="min-h-screen flex items-center justify-center p-6"
        style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text)' }}
      >
        <div className="flex items-center gap-2.5 text-sm">
          <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--ar-primary)' }} />
          <span>Loading booking page...</span>
        </div>
      </div>
    );
  }

  if (error || !page) {
    return (
      <div
        className="min-h-screen flex items-center justify-center p-6"
        style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text)' }}
      >
        <div className="ar-card max-w-md w-full rounded-xl p-8 text-center space-y-3">
          <AlertCircle className="w-10 h-10 mx-auto" style={{ color: 'var(--ar-accent)' }} />
          <h1 className="text-2xl font-display">Booking Unavailable</h1>
          <p className="text-sm" style={{ color: 'var(--ar-text-secondary)' }}>
            {error || 'This booking page could not be found or is currently unpublished.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      dir={isAr ? 'rtl' : 'ltr'}
      className="min-h-screen py-8 px-4 sm:px-6"
      style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text)' }}
    >
      <div className="max-w-4xl mx-auto">
        {page.branding.coverImageUrl && isSafeHttpUrl(page.branding.coverImageUrl) && (
          <div className="rounded-xl overflow-hidden mb-5 border h-40 sm:h-52" style={{ borderColor: 'var(--ar-border)' }}>
            <img
              src={page.branding.coverImageUrl}
              alt={page.title}
              className="w-full h-full object-cover"
            />
          </div>
        )}

        <div className="ar-card rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          {/* Branded summary sidebar */}
          <div
            className="lg:col-span-4 p-6 sm:p-7 border-b lg:border-b-0 lg:border-e space-y-5"
            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
          >
            <div className="space-y-3">
              {tenantLogoUrl && isSafeHttpUrl(tenantLogoUrl) ? (
                <img
                  src={tenantLogoUrl}
                  alt={tenantName}
                  className="h-10 w-auto max-w-[160px] object-contain"
                />
              ) : (
                <div
                  className="w-10 h-10 rounded-lg flex items-center justify-center font-display text-lg text-[#1C1B2E]"
                  style={{ backgroundColor: brandColor }}
                >
                  {(tenantName || 'M').slice(0, 1).toUpperCase()}
                </div>
              )}
              <div>
                <p className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {tenantName} · {calendarName}
                </p>
                <h1 className="text-2xl sm:text-3xl font-display leading-tight mt-1">{page.title}</h1>
                {page.subtitle && (
                  <p className="text-sm mt-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {page.subtitle}
                  </p>
                )}
              </div>
              {(page.branding.welcomeMessage || page.description) && (
                <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                  {page.branding.welcomeMessage || page.description}
                </p>
              )}
            </div>

            {selectedService && (
              <div
                className="rounded-lg p-3.5 border space-y-2"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
              >
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: selectedService.color || brandColor }} />
                  <span className="text-sm font-semibold">{selectedService.name}</span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Clock className="w-3.5 h-3.5" />
                    {selectedService.durationMinutes} {isAr ? 'دقيقة' : 'min'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    {selectedService.locationType === 'google_meet' || selectedService.locationType === 'online' ? (
                      <Video className="w-3.5 h-3.5" />
                    ) : (
                      <MapPin className="w-3.5 h-3.5" />
                    )}
                    {selectedService.locationValue || selectedService.locationType.replace('_', ' ')}
                  </span>
                </div>
                {typeof selectedService.price === 'number' && selectedService.price > 0 && (
                  <div className="text-xs font-mono font-semibold tabular-nums" style={{ color: 'var(--ar-text)' }}>
                    {selectedService.price} {selectedService.currency || 'USD'}
                  </div>
                )}
              </div>
            )}

            {selectedSlot && step !== 'service' && (
              <div className="text-xs space-y-1 pt-2 border-t" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}>
                <div className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--ar-text)' }}>
                  <CalendarIcon className="w-3.5 h-3.5" style={{ color: 'var(--ar-accent)' }} />
                  <span>{formatDateHeading(selectedSlot.startTime, timezone, lang)}</span>
                </div>
                <div className="inline-flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5" />
                  <span>{timezone}</span>
                </div>
              </div>
            )}

            {page.policies.cancellationPolicyText && (
              <p className="text-[11px] leading-relaxed pt-2 border-t" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                {page.policies.cancellationPolicyText}
              </p>
            )}
          </div>

          {/* Interactive booking step area */}
          <div className="lg:col-span-8 p-6 sm:p-8">
            {step === 'service' && (
              <div className="space-y-4">
                <h2 className="text-xl font-display">
                  {isAr ? 'اختر الخدمة' : 'Select a service'}
                </h2>
                <div className="space-y-2.5">
                  {services.map((svc) => {
                    const active = svc.id === selectedServiceId;
                    return (
                      <button
                        key={svc.id}
                        type="button"
                        onClick={() => {
                          setSelectedServiceId(svc.id);
                          setStep('datetime');
                        }}
                        className="w-full text-start rounded-xl border p-4 transition-colors cursor-pointer hover:opacity-95"
                        style={{
                          backgroundColor: active ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                          borderColor: active ? brandColor : 'var(--ar-border)',
                        }}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: svc.color || brandColor }} />
                              <span className="font-semibold text-sm">{svc.name}</span>
                            </div>
                            {svc.description && (
                              <p className="text-xs mt-1" style={{ color: 'var(--ar-text-secondary)' }}>
                                {svc.description}
                              </p>
                            )}
                            <div className="flex items-center gap-3 mt-2 text-xs tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                              <span className="inline-flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                {svc.durationMinutes} {isAr ? 'دقيقة' : 'min'}
                              </span>
                              <span>{svc.locationType.replace('_', ' ')}</span>
                            </div>
                          </div>
                          {typeof svc.price === 'number' && svc.price > 0 && (
                            <span className="font-mono text-xs font-semibold tabular-nums shrink-0">
                              {svc.price} {svc.currency || 'USD'}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {step === 'datetime' && (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    {services.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setStep('service')}
                        className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer"
                      >
                        {isAr ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
                        {isAr ? 'الخدمات' : 'Services'}
                      </button>
                    )}
                    <h2 className="text-xl font-display">
                      {isAr ? 'اختر التاريخ والوقت' : 'Choose date & time'}
                    </h2>
                  </div>
                  <select
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    aria-label="Timezone"
                    className="ar-input rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    {tzOptions.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div>
                    <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'التاريخ' : 'Date'}
                    </label>
                    <input
                      type="date"
                      value={selectedDate}
                      min={getTodayDateStr(timezone)}
                      onChange={(e) => setSelectedDate(e.target.value)}
                      className="ar-input w-full rounded-lg px-3 py-2 text-sm tabular-nums"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isAr ? 'المواعيد المتاحة' : 'Available times'}
                      </span>
                      <span className="text-[11px] tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                        {loadingSlots ? '...' : `${slots.length} ${isAr ? 'موعد' : 'slots'}`}
                      </span>
                    </div>
                    {loadingSlots ? (
                      <div className="h-36 flex items-center justify-center rounded-lg border" style={{ borderColor: 'var(--ar-border)' }}>
                        <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--ar-primary)' }} />
                      </div>
                    ) : slots.length === 0 ? (
                      <div
                        className="rounded-lg border p-5 text-center text-xs"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                      >
                        {isAr
                          ? 'لا توجد مواعيد متاحة في هذا اليوم. اختر يوماً آخر.'
                          : 'No available slots on this date. Try another day.'}
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 max-h-64 overflow-y-auto pe-1">
                        {slots.map((slot) => {
                          const isSelected = selectedSlot?.startTime === slot.startTime;
                          return (
                            <button
                              key={slot.startTime}
                              type="button"
                              onClick={() => {
                                setSelectedSlot(slot);
                                setStep('details');
                              }}
                              className="rounded-lg border px-3 py-2 text-xs font-mono font-medium tabular-nums cursor-pointer transition-colors"
                              style={{
                                backgroundColor: isSelected ? brandColor : 'var(--ar-surface)',
                                color: isSelected ? '#1C1B2E' : 'var(--ar-text)',
                                borderColor: isSelected ? brandColor : 'var(--ar-border)',
                              }}
                            >
                              {slot.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {step === 'details' && selectedSlot && (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setStep('datetime')}
                    className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    {isAr ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
                    {isAr ? 'الوقت' : 'Time'}
                  </button>
                  <h2 className="text-xl font-display">
                    {isAr ? 'بياناتك' : 'Your details'}
                  </h2>
                </div>

                {/* Honeypot anti-spam field */}
                <input
                  type="text"
                  name="website_hp"
                  tabIndex={-1}
                  autoComplete="off"
                  value={websiteHp}
                  onChange={(e) => setWebsiteHp(e.target.value)}
                  className="hidden"
                  aria-hidden="true"
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-medium mb-1">
                      {isAr ? 'الاسم الكامل *' : 'Full name *'}
                    </label>
                    <input
                      type="text"
                      required
                      value={attendeeName}
                      onChange={(e) => setAttendeeName(e.target.value)}
                      className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">
                      {isAr ? 'البريد الإلكتروني *' : 'Email address *'}
                    </label>
                    <input
                      type="email"
                      required
                      value={attendeeEmail}
                      onChange={(e) => setAttendeeEmail(e.target.value)}
                      className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">
                    {isAr ? 'رقم الهاتف / واتساب' : 'Phone / WhatsApp'}
                  </label>
                  <input
                    type="tel"
                    value={attendeePhone}
                    onChange={(e) => setAttendeePhone(e.target.value)}
                    placeholder="+20..."
                    dir="ltr"
                    className="ar-input w-full rounded-lg px-3 py-2 text-sm tabular-nums"
                  />
                </div>

                {page.customFields.map((field) => {
                  const val = customResponses[field.key];
                  return (
                    <div key={field.id}>
                      {field.type === 'checkbox' ? (
                        <label className="flex items-center gap-2 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={val === true}
                            onChange={(e) =>
                              setCustomResponses((prev) => ({ ...prev, [field.key]: e.target.checked }))
                            }
                          />
                          <span>
                            {field.label} {field.required ? '*' : ''}
                          </span>
                        </label>
                      ) : (
                        <>
                          <label className="block text-xs font-medium mb-1">
                            {field.label} {field.required ? '*' : ''}
                          </label>
                          {field.type === 'textarea' ? (
                            <textarea
                              rows={2}
                              required={field.required}
                              placeholder={field.placeholder}
                              value={String(val ?? '')}
                              onChange={(e) =>
                                setCustomResponses((prev) => ({ ...prev, [field.key]: e.target.value }))
                              }
                              className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                            />
                          ) : field.type === 'dropdown' ? (
                            <select
                              required={field.required}
                              value={String(val ?? '')}
                              onChange={(e) =>
                                setCustomResponses((prev) => ({ ...prev, [field.key]: e.target.value }))
                              }
                              className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                            >
                              <option value="">{isAr ? 'اختر...' : 'Select...'}</option>
                              {(field.options || []).map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type={field.type === 'date' ? 'date' : field.type === 'number' ? 'number' : field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text'}
                              required={field.required}
                              placeholder={field.placeholder}
                              value={String(val ?? '')}
                              onChange={(e) =>
                                setCustomResponses((prev) => ({ ...prev, [field.key]: e.target.value }))
                              }
                              className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                            />
                          )}
                        </>
                      )}
                    </div>
                  );
                })}

                <div>
                  <label className="block text-xs font-medium mb-1">
                    {isAr ? 'ملاحظات إضافية' : 'Additional notes'}
                  </label>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                  />
                </div>

                {page.policies.consentRequired && (
                  <label className="flex items-start gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
                    <input
                      type="checkbox"
                      checked={consentAccepted}
                      onChange={(e) => setConsentAccepted(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      {page.policies.consentLabel ||
                        (isAr
                          ? 'أوافق على سياسة الحجز وتلقي تذكيرات الموعد.'
                          : 'I agree to the booking policy and receiving appointment reminders.')}
                    </span>
                  </label>
                )}

                {submitError && (
                  <div
                    className="rounded-lg border px-3 py-2 text-xs flex items-center gap-2"
                    style={{ borderColor: 'var(--ar-accent)', color: 'var(--ar-accent)' }}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{submitError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="ar-btn-primary w-full rounded-lg px-4 py-2.5 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: brandColor, color: '#1C1B2E' }}
                >
                  {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>
                    {submitting
                      ? isAr
                        ? 'جاري التأكيد...'
                        : 'Confirming...'
                      : isAr
                        ? 'تأكيد الحجز'
                        : 'Confirm Booking'}
                  </span>
                </button>
              </form>
            )}

            {step === 'confirmed' && confirmedAppointment && (
              <div className="py-6 text-center space-y-5">
                <CheckCircle2 className="w-14 h-14 mx-auto" style={{ color: 'var(--ar-success)' }} />
                <div className="space-y-1.5">
                  <h2 className="text-2xl sm:text-3xl font-display">
                    {confirmedAppointment.status === 'pending'
                      ? isAr
                        ? 'تم استلام طلب الحجز'
                        : 'Booking request received'
                      : isAr
                        ? 'تم تأكيد موعدك'
                        : 'You are booked!'}
                  </h2>
                  <p className="text-sm" style={{ color: 'var(--ar-text-secondary)' }}>
                    {page.branding.confirmationMessage ||
                      (isAr
                        ? 'تم تسجيل موعدك بنجاح ويمكنك إدارته في أي وقت عبر الرابط أدناه.'
                        : 'Your appointment is scheduled. Use the link below to reschedule or cancel.')}
                  </p>
                </div>

                <div
                  className="max-w-md mx-auto rounded-xl border p-4 text-start space-y-2 text-xs"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
                >
                  <div className="font-semibold text-sm">{confirmedAppointment.title}</div>
                  <div>{formatDateHeading(confirmedAppointment.startTime, timezone, lang)}</div>
                  <div style={{ color: 'var(--ar-text-muted)' }}>{timezone}</div>
                  {confirmedAppointment.meetLink && isSafeHttpUrl(confirmedAppointment.meetLink) && (
                    <a
                      href={confirmedAppointment.meetLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-medium underline"
                      style={{ color: 'var(--ar-accent)' }}
                    >
                      <Video className="w-3.5 h-3.5" />
                      <span>{isAr ? 'انضم عبر Google Meet' : 'Join Google Meet'}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>

                {confirmedAppointment.publicManageUrl && (
                  <div className="flex flex-wrap items-center justify-center gap-2.5">
                    <a
                      href={confirmedAppointment.publicManageUrl}
                      className="ar-btn-secondary rounded-lg px-4 py-2 text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <span>{isAr ? 'إعادة جدولة أو إلغاء الموعد' : 'Reschedule or Cancel'}</span>
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        <p className="text-center text-[11px] mt-4" style={{ color: 'var(--ar-text-muted)' }}>
          {tenantName}
        </p>
      </div>
    </div>
  );
}

function ManageBookingView({ token }: { token: string }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [page, setPage] = useState<BookingPage | null>(null);
  const [calendarName, setCalendarName] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [mode, setMode] = useState<'view' | 'cancel' | 'reschedule'>('view');
  const [newDate, setNewDate] = useState('');
  const [slots, setSlots] = useState<AvailableTimeSlot[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);

  const lang: 'en' | 'ar' = page?.language === 'ar' ? 'ar' : 'en';
  const isAr = lang === 'ar';

  useEffect(() => {
    setLoading(true);
    calendarApi
      .getManagedBooking(token)
      .then((res) => {
        setAppointment(res.appointment);
        setPage(res.page);
        setCalendarName(res.calendarName);
        setNewDate(getTodayDateStr(res.appointment.timezone || 'Africa/Cairo'));
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Invalid booking link.'))
      .finally(() => setLoading(false));
  }, [token]);

  useEffect(() => {
    if (mode !== 'reschedule' || !page || !appointment || !newDate) return;
    setLoadingSlots(true);
    calendarApi
      .getPublicAvailability(page.tenantSlug, page.slug, {
        date: newDate,
        serviceId: appointment.serviceId,
        timezone: appointment.timezone,
      })
      .then((res) => setSlots(res.slots || []))
      .catch(() => setSlots([]))
      .finally(() => setLoadingSlots(false));
  }, [mode, page, appointment, newDate]);

  async function handleCancel() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await calendarApi.cancelManagedBooking(token, cancelReason.trim() || undefined);
      setAppointment(res.appointment);
      setMode('view');
      setNotice(isAr ? 'تم إلغاء الموعد بنجاح.' : 'Your appointment has been cancelled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel booking.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReschedule(startTime: string) {
    if (!appointment) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await calendarApi.rescheduleManagedBooking(token, {
        startTime,
        timezone: appointment.timezone,
      });
      setAppointment(res.appointment);
      setMode('view');
      setNotice(isAr ? 'تم تغيير موعدك بنجاح.' : 'Your appointment has been rescheduled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reschedule booking.');
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ backgroundColor: 'var(--ar-bg)' }}>
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--ar-primary)' }} />
      </div>
    );
  }

  if (!appointment) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text)' }}>
        <div className="ar-card max-w-md w-full rounded-xl p-8 text-center space-y-3">
          <XCircle className="w-10 h-10 mx-auto" style={{ color: 'var(--ar-accent)' }} />
          <h1 className="text-2xl font-display">Link Not Found</h1>
          <p className="text-sm" style={{ color: 'var(--ar-text-secondary)' }}>
            {error || 'This booking management link is invalid or expired.'}
          </p>
        </div>
      </div>
    );
  }

  const isCancelled = appointment.status === 'cancelled';

  return (
    <div
      dir={isAr ? 'rtl' : 'ltr'}
      className="min-h-screen flex items-center justify-center p-4 sm:p-6"
      style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text)' }}
    >
      <div className="ar-card max-w-lg w-full rounded-2xl p-6 sm:p-8 space-y-5">
        <div className="space-y-1">
          <p className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {calendarName}
          </p>
          <h1 className="text-2xl font-display">{appointment.title}</h1>
          <p className="text-sm font-medium">
            {formatDateHeading(appointment.startTime, appointment.timezone, lang)} ({appointment.timezone})
          </p>
          <p className="text-xs uppercase tracking-wider font-semibold" style={{ color: isCancelled ? 'var(--ar-accent)' : 'var(--ar-success)' }}>
            {appointment.status}
          </p>
        </div>

        {notice && (
          <div className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--ar-success)', color: 'var(--ar-success)' }}>
            {notice}
          </div>
        )}
        {error && (
          <div className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--ar-accent)', color: 'var(--ar-accent)' }}>
            {error}
          </div>
        )}

        {!isCancelled && mode === 'view' && (
          <div className="flex flex-wrap gap-2.5 pt-2">
            {page?.policies.rescheduleAllowed !== false && (
              <button
                type="button"
                onClick={() => setMode('reschedule')}
                className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                {isAr ? 'إعادة جدولة الموعد' : 'Reschedule'}
              </button>
            )}
            {page?.policies.cancelAllowed !== false && (
              <button
                type="button"
                onClick={() => setMode('cancel')}
                className="ar-btn-secondary rounded-lg px-4 py-2 text-xs font-medium cursor-pointer"
                style={{ color: 'var(--ar-accent)' }}
              >
                {isAr ? 'إلغاء الموعد' : 'Cancel Appointment'}
              </button>
            )}
          </div>
        )}

        {mode === 'cancel' && (
          <div className="space-y-3 pt-2 border-t" style={{ borderColor: 'var(--ar-border)' }}>
            <label className="block text-xs font-medium">
              {isAr ? 'سبب الإلغاء (اختياري)' : 'Cancellation reason (optional)'}
            </label>
            <textarea
              rows={2}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="ar-input w-full rounded-lg px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleCancel}
                className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer disabled:opacity-60"
                style={{ backgroundColor: 'var(--ar-accent)', color: '#ffffff' }}
              >
                {busy ? '...' : isAr ? 'تأكيد الإلغاء' : 'Confirm Cancel'}
              </button>
              <button
                type="button"
                onClick={() => setMode('view')}
                className="ar-btn-secondary rounded-lg px-4 py-2 text-xs cursor-pointer"
              >
                {isAr ? 'رجوع' : 'Back'}
              </button>
            </div>
          </div>
        )}

        {mode === 'reschedule' && (
          <div className="space-y-3 pt-2 border-t" style={{ borderColor: 'var(--ar-border)' }}>
            <input
              type="date"
              value={newDate}
              min={getTodayDateStr(appointment.timezone || 'Africa/Cairo')}
              onChange={(e) => setNewDate(e.target.value)}
              className="ar-input w-full rounded-lg px-3 py-2 text-sm tabular-nums"
            />
            {loadingSlots ? (
              <div className="py-4 text-center">
                <Loader2 className="w-5 h-5 animate-spin mx-auto" style={{ color: 'var(--ar-primary)' }} />
              </div>
            ) : slots.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'لا توجد مواعيد متاحة في هذا اليوم.' : 'No slots available on this date.'}
              </p>
            ) : (
              <div className="grid grid-cols-3 gap-2 max-h-52 overflow-y-auto">
                {slots.map((slot) => (
                  <button
                    key={slot.startTime}
                    type="button"
                    disabled={busy}
                    onClick={() => handleReschedule(slot.startTime)}
                    className="ar-btn-secondary rounded-lg px-2 py-2 text-xs font-mono tabular-nums cursor-pointer"
                  >
                    {slot.label}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => setMode('view')}
              className="ar-btn-secondary rounded-lg px-3 py-1.5 text-xs cursor-pointer"
            >
              {isAr ? 'رجوع' : 'Back'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
