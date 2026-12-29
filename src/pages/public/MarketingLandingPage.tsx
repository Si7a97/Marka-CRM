import { useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  CheckCircle2,
  Mail,
  MessageSquare,
  Share2,
  ShieldCheck,
  Users,
  Workflow,
  Contact2,
} from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import heroWorkspaceImg from '../../assets/images/marka_hero_workspace_1798553026126.jpg';
import omnichannelImg from '../../assets/images/marka_omnichannel_abstract_1798553026477.jpg';
import teamCollabImg from '../../assets/images/marka_team_collaboration_1798553026359.jpg';

interface MarketingLandingPageProps {
  lang: Lang;
  onNavigate: (path: string, hash?: string) => void;
  onEnterApp: () => void;
}

export function MarketingLandingPage({
  lang,
  onNavigate,
  onEnterApp,
}: MarketingLandingPageProps) {
  const isAr = lang === 'ar';
  const ArrowIcon = isAr ? ArrowLeft : ArrowRight;

  // Image fallback state (Zero-Broken-Image Policy)
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [omniImgFailed, setOmniImgFailed] = useState(false);
  const [teamImgFailed, setTeamImgFailed] = useState(false);

  // Contact form state (prepares a real mailto draft; never fakes backend delivery)
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactCompany, setContactCompany] = useState('');
  const [contactMessage, setContactMessage] = useState('');
  const [contactError, setContactError] = useState<string | null>(null);
  const [contactReady, setContactReady] = useState(false);

  function handleContactSubmit(e: FormEvent) {
    e.preventDefault();
    setContactError(null);
    setContactReady(false);

    const nameTrim = contactName.trim();
    const emailTrim = contactEmail.trim();
    const msgTrim = contactMessage.trim();

    if (nameTrim.length < 2) {
      setContactError(isAr ? 'يرجى إدخال اسمك الكامل.' : 'Please enter your name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim)) {
      setContactError(isAr ? 'يرجى إدخال بريد إلكتروني صحيح.' : 'Please enter a valid email address.');
      return;
    }
    if (msgTrim.length < 10) {
      setContactError(
        isAr
          ? 'يرجى كتابة رسالة موجزة لا تقل عن 10 أحرف.'
          : 'Please include a short message (at least 10 characters).'
      );
      return;
    }

    const subject = `MARKA CRM Inquiry — ${nameTrim}${contactCompany.trim() ? ` (${contactCompany.trim()})` : ''}`;
    const body = [
      `Name: ${nameTrim}`,
      `Email: ${emailTrim}`,
      contactCompany.trim() ? `Company: ${contactCompany.trim()}` : null,
      '',
      msgTrim,
    ]
      .filter(Boolean)
      .join('\n');

    setContactReady(true);
    window.location.href = `mailto:support@marka.it.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  return (
    <div>
      {/* 1. HERO SECTION */}
      <section className="max-w-[1200px] mx-auto px-5 sm:px-8 pt-12 sm:pt-16 pb-16 sm:pb-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
            <div className="space-y-4">
              <p className="text-xs font-medium tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'منصة SaaS لإدارة علاقات العملاء' : 'SaaS Customer Relationship Management'}
              </p>
              <h1
                className="font-display leading-[1.12] tracking-tight"
                style={{
                  fontSize: 'clamp(2.25rem, 4.1vw, 3.6rem)',
                  textWrap: 'balance',
                  color: 'var(--ar-text)',
                }}
              >
                {isAr
                  ? 'حوّل محادثات العملاء إلى عمليات منظمة لفريقك'
                  : 'Organize every customer conversation in one CRM workspace.'}
              </h1>
              <span className="ar-accent-stripe" />
              <p
                className="text-base leading-relaxed max-w-[54ch]"
                style={{ color: 'var(--ar-text-secondary)' }}
              >
                {isAr
                  ? 'تجمع MARKA CRM صندوق المحادثات الموحد، واتساب، وتكاملات التواصل الاجتماعي المصرح بها، وسجلات العملاء، وتوزيع المهام، والأتمتة، والمساعدة الذكية في مساحة عمل واحدة معزولة لكل شركة.'
                  : 'MARKA CRM brings together a unified customer inbox, WhatsApp team messaging, authorized social media integrations, structured contact records, workflow automation, and AI-assisted support inside tenant-isolated workspaces.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-5 pt-2">
              <button
                type="button"
                onClick={onEnterApp}
                className="ar-btn-primary inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg text-sm whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>{isAr ? 'الدخول إلى مساحة العمل' : 'Sign In to Workspace'}</span>
                <ArrowIcon className="w-4 h-4" />
              </button>
              <a
                href="/#integrations"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/', 'integrations');
                }}
                className="text-sm font-medium underline-offset-4 hover:underline whitespace-nowrap shrink-0 py-2"
                style={{ color: 'var(--ar-text)' }}
              >
                {isAr ? 'استعراض التكاملات الاجتماعية' : 'Review Social Integrations'}
              </a>
            </div>

            <div
              className="pt-4 border-t flex flex-wrap items-center gap-x-4 gap-y-2 text-xs"
              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
            >
              <span>{isAr ? 'وصول بالدعوة فقط' : 'Invitation-only workspaces'}</span>
              <span aria-hidden="true">·</span>
              <span>{isAr ? 'دعم العربية والإنجليزية' : 'Arabic RTL & English LTR'}</span>
              <span aria-hidden="true">·</span>
              <span>{isAr ? 'تكاملات OAuth مصرح بها' : 'Authorized OAuth integrations'}</span>
            </div>
          </div>

          <div className="lg:col-span-6 flex">
            <div
              className="relative w-full rounded-xl overflow-hidden border ar-surface-brand min-h-[260px] lg:min-h-[420px]"
              style={{ borderColor: 'var(--ar-text)', backgroundColor: 'var(--ar-surface)' }}
            >
              {!heroImgFailed ? (
                <img
                  src={heroWorkspaceImg}
                  alt={
                    isAr
                      ? 'مساحة عمل حديثة لفرق خدمة العملاء والمبيعات باستخدام MARKA CRM'
                      : 'Modern sunlit collaborative workspace representing teams managing customer operations with MARKA CRM'
                  }
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="w-full h-full object-cover lg:h-full"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-10 text-center ar-halftone">
                  <MessageSquare className="w-10 h-10 mb-3" style={{ color: 'var(--ar-text)' }} />
                  <p className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                    MARKA CRM
                  </p>
                  <p className="text-xs mt-1 max-w-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr
                      ? 'صندوق محادثات موحد وإدارة علاقات العملاء للفرق الحديثة.'
                      : 'Unified customer communication inbox and multi-tenant CRM workspace.'}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 2. CORE SERVICES / CAPABILITIES (Asymmetric editorial bento grid) */}
      <section
        id="features"
        className="border-y scroll-mt-16"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-16 sm:py-24">
          <div className="max-w-2xl space-y-3 mb-12">
            <p className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'الخدمات الأساسية للمنصة' : 'Platform Capabilities'}
            </p>
            <h2
              className="font-display leading-tight"
              style={{ fontSize: 'clamp(1.75rem, 3vw, 2.5rem)', textWrap: 'balance' }}
            >
              {isAr
                ? 'أدوات عملية لإدارة المحادثات والعملاء من مكان واحد'
                : 'Built to manage customer communication end to end.'}
            </h2>
            <p className="text-sm sm:text-base leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'توفر MARKA CRM جميع الأدوات التشغيلية التي تحتاجها فرق المبيعات وخدمة العملاء لمتابعة الرسائل، وتوثيق بيانات العملاء، وتنسيق الردود.'
                : 'Every module in MARKA CRM serves a direct operational workflow for sales and customer support teams without unnecessary complexity.'}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-6 gap-5">
            {/* 01. Unified Inbox (wide) */}
            <article
              className="md:col-span-4 rounded-xl border p-6 sm:p-8 flex flex-col justify-between gap-6"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)' }}
            >
              <div className="space-y-3 max-w-xl">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                    01.
                  </span>
                  <MessageSquare className="w-5 h-5" style={{ color: 'var(--ar-accent)' }} />
                </div>
                <h3 className="font-display text-2xl" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'صندوق محادثات عملاء موحّد' : 'Unified Customer Communication Inbox'}
                </h3>
                <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr
                    ? 'اجمع رسائل العملاء الخاصة والجماعية ضمن واجهة واحدة بتحديثات فورية، وتصفية حسب القناة أو الحالة، وبحث سريع في سجل الرسائل والوسائط.'
                    : 'Bring incoming private and group customer conversations into one real-time inbox with channel filtering, unread tracking, fast message search, media previews, and structured conversation history.'}
                </p>
              </div>
              <div className="text-xs flex flex-wrap gap-x-3 gap-y-1" style={{ color: 'var(--ar-text-muted)' }}>
                <span>{isAr ? 'تحديثات فورية' : 'Real-time updates'}</span>
                <span aria-hidden="true">·</span>
                <span>{isAr ? 'ملاحظات داخلية للفرق' : 'Internal team notes'}</span>
                <span aria-hidden="true">·</span>
                <span>{isAr ? 'ردود جاهزة مشتركة' : 'Shared reply snippets'}</span>
              </div>
            </article>

            {/* 02. WhatsApp Team Inbox */}
            <article
              className="md:col-span-2 rounded-xl border p-6 sm:p-7 flex flex-col justify-between gap-5"
              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                    02.
                  </span>
                  <ShieldCheck className="w-5 h-5" style={{ color: 'var(--ar-text)' }} />
                </div>
                <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'محادثات واتساب وصندوق الفريق' : 'WhatsApp Conversations & Team Inbox'}
                </h3>
                <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr
                    ? 'اربط جلسات واتساب الخاصة بعملك، واستقبل وأرسل الرسائل والوسائط الصوتية والملفات، واسمح لفريقك بمتابعة المحادثات بصلاحيات محددة وجلسات مشفرة.'
                    : 'Connect business WhatsApp sessions, handle private and group chats with media attachments, and let authorized team members respond from one controlled, encrypted workspace.'}
                </p>
              </div>
            </article>

            {/* 03. Facebook & Instagram Messaging */}
            <article
              className="md:col-span-3 rounded-xl border p-6 sm:p-7 space-y-3"
              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-center justify-between gap-4">
                <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                  03.
                </span>
                <Share2 className="w-5 h-5" style={{ color: 'var(--ar-text)' }} />
              </div>
              <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'تكاملات رسائل فيسبوك وإنستغرام' : 'Facebook & Instagram Messaging Integrations'}
              </h3>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'تفويض صفحات فيسبوك وحسابات إنستغرام الاحترافية عبر OAuth الرسمي لاستقبال رسائل العملاء والتعليقات والرد عليها ضمن نطاق الأذونات المعتمدة لكل تطبيق.'
                  : 'Connect Facebook Pages and Instagram professional accounts through official OAuth authorization to receive and reply to customer messages and comments, subject to approved platform permissions.'}
              </p>
            </article>

            {/* 04. Social Media Account Management */}
            <article
              className="md:col-span-3 rounded-xl border p-6 sm:p-7 space-y-3"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-center justify-between gap-4">
                <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                  04.
                </span>
                <Share2 className="w-5 h-5" style={{ color: 'var(--ar-accent)' }} />
              </div>
              <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'إدارة حسابات التواصل الاجتماعي' : 'Social Media Account Management'}
              </h3>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'عرض الحسابات المتصلة، ومتابعة حالة الرموز والأذونات الممنوحة، وتجهيز المنشورات ونشرها حيثما تسمح صلاحيات المنصة، ومراجعة سجلات المزامنة وأحداث الويب هوك.'
                  : 'Manage connected business accounts, inspect granted OAuth scopes, prepare and publish content where supported, and review synchronization logs and webhook delivery records.'}
              </p>
            </article>

            {/* 05. Contact Management */}
            <article
              className="md:col-span-2 rounded-xl border p-6 sm:p-7 space-y-3"
              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-center justify-between gap-4">
                <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                  05.
                </span>
                <Contact2 className="w-5 h-5" style={{ color: 'var(--ar-text)' }} />
              </div>
              <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'إدارة جهات الاتصال والعملاء' : 'Customer Contact Management'}
              </h3>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'ملفات منظمة لكل عميل تتضمن الوسوم والحقول المخصصة وربط هويات القنوات المتعددة ودمج السجلات المكررة مع الحفاظ الكامل على سجل المحادثات والملاحظات.'
                  : 'Maintain structured contact profiles with tags, custom fields, cross-channel identity links, and safe manual contact merging that preserves messages and notes.'}
              </p>
            </article>

            {/* 06. Team Collaboration */}
            <article
              className="md:col-span-2 rounded-xl border p-6 sm:p-7 space-y-3"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-center justify-between gap-4">
                <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                  06.
                </span>
                <Users className="w-5 h-5" style={{ color: 'var(--ar-text)' }} />
              </div>
              <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'تعاون الفريق وإسناد المحادثات' : 'Team Collaboration & Assignment'}
              </h3>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'نظام دعوات فقط مع أدوار وصلاحيات متدرجة، وعزل تام بين مساحات عمل الشركات، وإمكانية إسناد المحادثات وتتبع مسؤولية كل متابعة.'
                  : 'Invitation-only onboarding with granular role-based access control, strict tenant isolation, conversation assignment to team members, and shared internal notes.'}
              </p>
            </article>

            {/* 07. Workflow Automation & AI-Assisted Support */}
            <article
              className="md:col-span-2 rounded-xl border p-6 sm:p-7 space-y-3"
              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-center justify-between gap-4">
                <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                  07.
                </span>
                <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--ar-accent)' }}>
                  <Workflow className="w-5 h-5" />
                  <Bot className="w-5 h-5" />
                </span>
              </div>
              <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'أتمتة سير العمل والدعم بمساعدة الذكاء الاصطناعي' : 'Workflow Automation & AI-Assisted Support'}
              </h3>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'بناء قواعد أتمتة مرتبطة بأحداث العملاء والرسائل، إلى جانب أدوات قابلة للتهيئة لمساعدة الفريق في صياغة الردود واسترجاع المعرفة الداخلية.'
                  : 'Configure event-driven automation workflows for routing and follow-ups, paired with configurable AI-assisted reply drafting and internal knowledge retrieval.'}
              </p>
            </article>
          </div>
        </div>
      </section>

      {/* 3. DEDICATED SOCIAL MEDIA INTEGRATIONS & TIKTOK DISCLOSURE */}
      <section id="integrations" className="max-w-[1200px] mx-auto px-5 sm:px-8 py-16 sm:py-24 scroll-mt-16">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
          <div className="lg:col-span-5 space-y-6">
            <div className="space-y-3">
              <p className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'تكاملات القنوات الاجتماعية' : 'Social Media Integrations'}
              </p>
              <h2
                className="font-display leading-tight"
                style={{ fontSize: 'clamp(1.75rem, 3vw, 2.5rem)', textWrap: 'balance' }}
              >
                {isAr
                  ? 'ربط الحسابات المصرح بها وإدارة محادثات عملك بأمان'
                  : 'Connect authorized accounts and manage conversations transparently.'}
              </h2>
              <span className="ar-accent-stripe" />
              <p className="text-sm sm:text-base leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'لا تقوم MARKA CRM أبداً بطلب كلمات مرور حسابات التواصل الاجتماعي. تقوم الشركات بتفويض حساباتها الخاصة عبر بروتوكول OAuth الرسمي لكل منصة، وتُحفظ الرموز مشفّرة ومعزولة تماماً داخل مساحة عمل كل شركة، مع إمكانية فصل الحساب وإلغاء الوصول في أي وقت.'
                  : 'MARKA CRM never asks for social media passwords. Businesses explicitly authorize their own accounts through each platform’s official OAuth flow. Access tokens are stored encrypted, strictly scoped to the owning tenant workspace, and can be disconnected at any time.'}
              </p>
            </div>

            <div
              className="rounded-xl overflow-hidden border"
              style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface)' }}
            >
              {!omniImgFailed ? (
                <img
                  src={omnichannelImg}
                  alt={
                    isAr
                      ? 'تمثيل تجريدي لتجمع قنوات التواصل داخل صندوق محادثات واحد'
                      : 'Abstract editorial illustration showing multiple channel modules converging into a single organized inbox tray'
                  }
                  referrerPolicy="no-referrer"
                  onError={() => setOmniImgFailed(true)}
                  className="w-full aspect-[4/3] object-cover"
                />
              ) : (
                <div className="w-full aspect-[4/3] flex flex-col items-center justify-center p-8 text-center ar-halftone">
                  <Share2 className="w-9 h-9 mb-2" style={{ color: 'var(--ar-text)' }} />
                  <p className="text-sm font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'تكاملات OAuth مصرح بها ومعزولة' : 'Authorized, tenant-isolated OAuth integrations'}
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-7 divide-y border-y" style={{ borderColor: 'var(--ar-border)' }}>
            {/* WhatsApp */}
            <div className="py-6 space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                  WhatsApp
                </h3>
                <span className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'متاح ضمن مساحة العمل' : 'Workspace channel'}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'ربط رقم واتساب الخاص بالشركة وإدارة المحادثات الفردية والجماعية واستلام وإرسال الرسائل والملفات عبر صندوق فريق مشترك مع تشفير بيانات الجلسات.'
                  : 'Connect your business WhatsApp session to manage private and group conversations, exchange media attachments, and collaborate with team members inside an encrypted session architecture.'}
              </p>
            </div>

            {/* Facebook Pages */}
            <div className="py-6 space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                  Facebook Pages
                </h3>
                <span className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'Meta OAuth · حسب الأذونات المعتمدة' : 'Meta OAuth · Permission-dependent'}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'تفويض صفحات فيسبوك المدارة لربطها بالمنصة واستقبال أحداث الصفحات والرسائل والتعليقات والنشر ضمن الأذونات التي تمنحها Meta للتطبيق والمستخدم.'
                  : 'Authorize managed Facebook Pages to connect with your workspace, subscribe to page webhooks, handle Messenger conversations and comments, and publish posts according to granted Meta API permissions.'}
              </p>
            </div>

            {/* Instagram */}
            <div className="py-6 space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                  Instagram Professional
                </h3>
                <span className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'Meta / Instagram OAuth · حسب الأذونات المعتمدة' : 'Instagram OAuth · Permission-dependent'}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'ربط حسابات إنستغرام الاحترافية عبر OAuth لعرض الملف التعريفي والمحتوى، وإدارة الرسائل المباشرة والتعليقات والنشر وفق نطاق الصلاحيات المعتمد من Meta.'
                  : 'Link professional Instagram accounts through official OAuth to view account profiles, manage direct messages and comments, and support content publishing within approved Meta permissions.'}
              </p>
            </div>

            {/* TikTok — Accurate, Transparent Intended Integration */}
            <div
              className="py-6 px-5 -mx-5 sm:mx-0 sm:px-6 my-2 rounded-xl border space-y-3"
              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
                  TikTok for Business
                </h3>
                <span className="text-xs font-medium" style={{ color: 'var(--ar-accent)' }}>
                  {isAr
                    ? 'قيد المراجعة والموافقة من TikTok'
                    : 'Subject to TikTok approval & API permissions'}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'التكامل الحالي يركز على ربط حسابات TikTok المصرح بها عبر TikTok OAuth (Login Kit وDisplay API وContent Posting API حيثما يكون ذلك مسموحاً ومراجعاً). بالنسبة لميزات الرسائل المباشرة للأعمال (TikTok Business Messaging)، فهي التكامل المستهدف في MARKA CRM:'
                  : 'MARKA CRM integrates official TikTok OAuth (Login Kit, Display API, and Content Posting API workflows where approved and audited). For TikTok Business Messaging, our intended integration works as follows:'}
              </p>
              <ul className="space-y-1.5 text-sm list-disc ps-5" style={{ color: 'var(--ar-text-secondary)' }}>
                <li>
                  {isAr
                    ? 'تفوم الشركات بتفويض حسابات TikTok الخاصة بها مباشرة عبر شاشة موافقة TikTok الرسمية.'
                    : 'Businesses explicitly authorize their own TikTok accounts using TikTok’s official OAuth consent flow.'}
                </li>
                <li>
                  {isAr
                    ? 'عند اعتماد TikTok ومنح أذونات المراسلة المطلوبة، ستتمكن الشركات من استقبال رسائل العملاء الواردة داخل صندوق المحادثات الموحد في MARKA CRM.'
                    : 'Once approved by TikTok with required messaging API permissions, businesses will receive incoming customer messages inside the unified MARKA CRM inbox.'}
                </li>
                <li>
                  {isAr
                    ? 'سيتمكن أعضاء الفريق المصرح لهم من الرد على رسائل العملاء وتوثيق المحادثات في سجل جهة الاتصال، وذلك رهناً بموافقة TikTok واستكمال المراجعة الفنية والأذونات المعتمدة.'
                    : 'Authorized team members will reply to those customer messages and link conversations to CRM contacts, strictly subject to TikTok approval, audit completion, and granted API permissions.'}
                </li>
              </ul>
              <p className="text-xs pt-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'ملاحظة شفافية: لا يتم تفعيل أو محاكاة أي ميزات مراسلة على TikTok قبل الموافقة الرسمية وتوفير صلاحيات API من TikTok.'
                  : 'Transparency note: TikTok Business Messaging and reply features are not simulated or activated without official TikTok API approval and granted scopes.'}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 4. HOW IT WORKS */}
      <section
        id="how-it-works"
        className="border-y scroll-mt-16"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-16 sm:py-24">
          <div className="max-w-2xl space-y-3 mb-12">
            <p className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'خطوات العمل' : 'How It Works'}
            </p>
            <h2
              className="font-display leading-tight"
              style={{ fontSize: 'clamp(1.75rem, 3vw, 2.5rem)', textWrap: 'balance' }}
            >
              {isAr
                ? 'من ربط القنوات إلى إدارة كل محادثة بوضوح'
                : 'Four clear steps from connection to organized responses.'}
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {[
              {
                step: '01.',
                title: isAr ? 'إنشاء مساحة عمل ودعوة الفريق' : 'Provision Your Workspace',
                desc: isAr
                  ? 'يتم إنشاء مساحة عمل معزولة للشركة ودعوة أعضاء الفريق بروابط تفعيل لمرة واحدة وتحديد دور وصلاحية كل مستخدم.'
                  : 'An administrator sets up an isolated workspace and invites team members using single-use activation links with role-based permissions.',
              },
              {
                step: '02.',
                title: isAr ? 'تفويض القنوات المصرح بها' : 'Authorize Your Channels',
                desc: isAr
                  ? 'يربط مالك النشاط جلسة واتساب أو حسابات التواصل الاجتماعي الخاصة به عبر OAuth الرسمي لكل منصة دون مشاركة كلمات المرور.'
                  : 'Connect WhatsApp sessions and authorize your own social media accounts through official OAuth flows without sharing passwords.',
              },
              {
                step: '03.',
                title: isAr ? 'تنظيم العملاء وإسناد المحادثات' : 'Manage Contacts & Assign Chats',
                desc: isAr
                  ? 'تُجمع الرسائل داخل صندوق موحد مرتبط بملف العميل والوسوم والملاحظات الداخلية مع إمكانية الإسناد بين أعضاء الفريق.'
                  : 'Incoming conversations appear inside the unified inbox alongside contact records, tags, internal notes, and team assignment controls.',
              },
              {
                step: '04.',
                title: isAr ? 'أتمتة المتابعة والمساعدة الذكية' : 'Automate & Follow Through',
                desc: isAr
                  ? 'فعّل مسارات الأتمتة المخصصة وأدوات صياغة الردود المدعومة بالذكاء الاصطناعي لتقليل وقت الاستجابة وتحسين المتابعة.'
                  : 'Use workflow triggers, reusable reply snippets, and optional AI-assisted drafting to streamline customer follow-up.',
              },
            ].map((item) => (
              <div
                key={item.step}
                className="pt-5 border-t space-y-2.5"
                style={{ borderColor: 'var(--ar-text)' }}
              >
                <span className="font-mono text-sm tabular-nums font-medium" style={{ color: 'var(--ar-accent)' }}>
                  {item.step}
                </span>
                <h3 className="font-display text-lg" style={{ color: 'var(--ar-text)' }}>
                  {item.title}
                </h3>
                <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                  {item.desc}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 5. ABOUT US */}
      <section id="about" className="max-w-[1200px] mx-auto px-5 sm:px-8 py-16 sm:py-24 scroll-mt-16">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          <div className="lg:col-span-5">
            <div
              className="rounded-xl overflow-hidden border"
              style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface)' }}
            >
              {!teamImgFailed ? (
                <img
                  src={teamCollabImg}
                  alt={
                    isAr
                      ? 'فريق عمليات عملاء يتعاون في تنظيم المحادثات'
                      : 'Two customer operations colleagues collaborating calmly at a wooden office table'
                  }
                  referrerPolicy="no-referrer"
                  onError={() => setTeamImgFailed(true)}
                  className="w-full aspect-[4/3] object-cover"
                />
              ) : (
                <div className="w-full aspect-[4/3] flex flex-col items-center justify-center p-8 text-center ar-halftone">
                  <Users className="w-9 h-9 mb-2" style={{ color: 'var(--ar-text)' }} />
                  <p className="text-sm font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'مبنية لفرق المبيعات وخدمة العملاء' : 'Built for customer communication teams'}
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-7 space-y-5">
            <p className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'عن MARKA CRM' : 'About Us'}
            </p>
            <h2
              className="font-display leading-tight"
              style={{ fontSize: 'clamp(1.75rem, 3vw, 2.5rem)', textWrap: 'balance' }}
            >
              {isAr
                ? 'برنامج عملي لإدارة محادثات العملاء بوضوح وخصوصية'
                : 'Focused software for reliable customer communication operations.'}
            </h2>
            <span className="ar-accent-stripe" />
            <p className="text-sm sm:text-base leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'MARKA CRM هي منصة برمجيات كخدمة (SaaS) طُوّرت لمساعدة الشركات والفرق على تنظيم محادثات العملاء القادمة من واتساب ومنصات التواصل الاجتماعي المصرح بها ضمن سجل عملاء موحد وسهل المتابعة.'
                : 'MARKA CRM is a software-as-a-service (SaaS) platform designed to help businesses and support teams manage customer conversations coming from WhatsApp and authorized social media channels inside one structured customer record.'}
            </p>
            <p className="text-sm sm:text-base leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'تعتمد المنصة على مبدأين أساسيين: الفصل الصارم لبيانات كل شركة في مساحة عمل مستقلة، والالتزام الكامل بآليات التفويض الرسمية (OAuth) وسياسات المنصات الشريكة قبل تفعيل أي قناة أو صلاحية.'
                : 'Our engineering approach emphasizes two principles: strict tenant isolation separating every business workspace, and adherence to official OAuth authorization flows and partner platform review policies before enabling channel permissions.'}
            </p>

            <div className="pt-2 grid grid-cols-1 sm:grid-cols-3 gap-5 border-t" style={{ borderColor: 'var(--ar-border)' }}>
              <div className="space-y-1 pt-3">
                <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'عزل الشركات' : 'Tenant Isolation'}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'كل شركة تعمل ضمن نطاق بيانات ومستخدمين وجلسات مستقل.'
                    : 'Every workspace maintains isolated contacts, conversations, and team roles.'}
                </p>
              </div>
              <div className="space-y-1 pt-3">
                <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'تشفير الرموز' : 'Encrypted Tokens'}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'رموز الربط وبيانات الجلسات تُحفظ مشفّرة على الخادم.'
                    : 'OAuth tokens and messaging session credentials are encrypted at rest.'}
                </p>
              </div>
              <div className="space-y-1 pt-3">
                <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'دخول بالدعوة فقط' : 'Invitation Only'}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'لا يوجد تسجيل عام؛ تُدار جميع الحسابات والأدوار بواسطة المسؤولين.'
                    : 'No public sign-up; accounts and permissions are controlled by workspace administrators.'}
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 6. CONTACT US */}
      <section
        id="contact"
        className="border-t scroll-mt-16"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-16 sm:py-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12">
            <div className="lg:col-span-5 space-y-5">
              <p className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'تواصل معنا' : 'Contact Us'}
              </p>
              <h2
                className="font-display leading-tight"
                style={{ fontSize: 'clamp(1.75rem, 3vw, 2.35rem)', textWrap: 'balance' }}
              >
                {isAr
                  ? 'هل لديك استفسار عن MARKA CRM أو التكاملات؟'
                  : 'Questions about MARKA CRM or platform integrations?'}
              </h2>
              <span className="ar-accent-stripe" />
              <p className="text-sm sm:text-base leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'تواصل مع فريق الدعم عبر البريد الإلكتروني الرسمي للاستفسارات التجارية، وطلبات الخصوصية، ومراجعات التكامل.'
                  : 'Reach our team directly via our official support email for product inquiries, privacy or data-deletion requests, and integration review correspondence.'}
              </p>

              <div className="space-y-3 pt-2 text-sm">
                <div className="flex items-center gap-3">
                  <div
                    className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0"
                    style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
                  >
                    <Mail className="w-4 h-4" style={{ color: 'var(--ar-accent)' }} />
                  </div>
                  <div>
                    <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'البريد الإلكتروني الرسمي' : 'Support Email'}
                    </div>
                    <a
                      href="mailto:support@marka.it.com"
                      className="font-medium hover:underline"
                      style={{ color: 'var(--ar-text)' }}
                    >
                      support@marka.it.com
                    </a>
                  </div>
                </div>
                <div className="text-xs pt-2" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'الموقع الرسمي: ' : 'Official Website: '}
                  <span style={{ color: 'var(--ar-text-secondary)' }}>https://marka.it.com</span>
                </div>
              </div>
            </div>

            <div className="lg:col-span-7">
              <form
                onSubmit={handleContactSubmit}
                noValidate
                className="rounded-xl border p-6 sm:p-8 space-y-4"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)' }}
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="contact-name" className="block text-xs font-semibold mb-1.5">
                      {isAr ? 'الاسم الكامل' : 'Full Name'}
                    </label>
                    <input
                      id="contact-name"
                      type="text"
                      required
                      value={contactName}
                      onChange={(e) => setContactName(e.target.value)}
                      placeholder={isAr ? 'اسمك' : 'Your name'}
                      className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="contact-email" className="block text-xs font-semibold mb-1.5">
                      {isAr ? 'البريد الإلكتروني' : 'Work Email'}
                    </label>
                    <input
                      id="contact-email"
                      type="email"
                      required
                      value={contactEmail}
                      onChange={(e) => setContactEmail(e.target.value)}
                      placeholder="name@company.com"
                      className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="contact-company" className="block text-xs font-semibold mb-1.5">
                    {isAr ? 'اسم الشركة (اختياري)' : 'Company Name (Optional)'}
                  </label>
                  <input
                    id="contact-company"
                    type="text"
                    value={contactCompany}
                    onChange={(e) => setContactCompany(e.target.value)}
                    placeholder={isAr ? 'اسم شركتك أو مؤسستك' : 'Your company or organization'}
                    className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="contact-message" className="block text-xs font-semibold mb-1.5">
                    {isAr ? 'الرسالة' : 'Message'}
                  </label>
                  <textarea
                    id="contact-message"
                    required
                    rows={4}
                    value={contactMessage}
                    onChange={(e) => setContactMessage(e.target.value)}
                    placeholder={
                      isAr
                        ? 'اكتب استفسارك حول المنصة أو التكاملات المطلوبة...'
                        : 'Tell us about your inquiry, team workflow, or integration question...'
                    }
                    className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm resize-y"
                  />
                </div>

                {contactError && (
                  <p role="alert" className="text-xs font-medium" style={{ color: 'var(--ar-danger)' }}>
                    {contactError}
                  </p>
                )}

                {contactReady && (
                  <div
                    className="rounded-lg border px-3.5 py-2.5 text-xs flex items-start gap-2"
                    style={{
                      backgroundColor: 'var(--ar-success-soft)',
                      borderColor: 'var(--ar-success)',
                      color: 'var(--ar-success)',
                    }}
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      {isAr
                        ? 'تم تجهيز مسودة الرسالة في برنامج البريد الإلكتروني لإرسالها إلى support@marka.it.com. يمكنك أيضاً مراسلتنا مباشرة على هذا العنوان.'
                        : 'Your email client has been opened with a draft addressed to support@marka.it.com. You may also write directly to that address anytime.'}
                    </span>
                  </div>
                )}

                <div className="pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <button
                    type="submit"
                    className="ar-btn-primary inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg text-sm whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Mail className="w-4 h-4" />
                    <span>{isAr ? 'إرسال عبر البريد الإلكتروني' : 'Prepare Email Inquiry'}</span>
                  </button>
                  <span className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'يفتح برنامج البريد باتجاه support@marka.it.com' : 'Opens your mail client to support@marka.it.com'}
                  </span>
                </div>
              </form>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
