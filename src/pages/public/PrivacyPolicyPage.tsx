import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';

interface PrivacyPolicyPageProps {
  lang: Lang;
  onNavigate: (path: string, hash?: string) => void;
}

export function PrivacyPolicyPage({ lang, onNavigate }: PrivacyPolicyPageProps) {
  const isAr = lang === 'ar';
  const BackIcon = isAr ? ArrowRight : ArrowLeft;
  const effectiveDate = isAr ? '29 ديسمبر 2026' : 'December 29, 2026';

  const sections = isAr
    ? [
        {
          title: '1. مقدمة',
          body: [
            'توضح سياسة الخصوصية هذه كيف تجمع منصة MARKA CRM ("MARKA CRM" أو "المنصة" أو "نحن") وتستخدم وتحمي المعلومات عند زيارة موقعنا العام (https://marka.it.com) أو استخدام خدمات إدارة علاقات العملاء والتكاملات المصرح بها عبر منصتنا.',
            'تم تصميم MARKA CRM كمنصة SaaS متعددة الشركات (Multi-Tenant) بحيث تبقى بيانات كل شركة ومساحة عمل معزولة منطقياً عن غيرها من الشركات.',
          ],
        },
        {
          title: '2. المعلومات التي نعالجها',
          body: [
            'معلومات الحساب والمستخدمين: الاسم، والبريد الإلكتروني، والدور الوظيفي، وبيانات الدخول المحمية (تُخزّن كلمات المرور بتجزئة تشفيرية آمنة ولا تُحفظ كنص واضح)، وبيانات التحقق الاختيارية لرقم الهاتف عند تفعيلها من المستخدم.',
            'بيانات مساحات عمل العملاء (CRM Data): جهات الاتصال، وأرقام الهواتف، والوسوم، والحقول المخصصة، والمحادثات والرسائل الواردة والصادرة، والملاحظات الداخلية، وملفات الوسائط، وسجلات الأتمتة والتدقيق الخاصة بكل مساحة عمل.',
            'بيانات حسابات التواصل الاجتماعي المصرح بها (OAuth): عند ربط شركة لحسابها على فيسبوك أو إنستغرام أو TikTok أو Google عبر بروتوكول OAuth الرسمي، قد نعالج معرّف الحساب، والاسم المعروض، واسم المستخدم، والصورة الرمزية، وقائمة الأذونات الممنوحة (Scopes)، والرسائل أو التعليقات أو بيانات المحتوى اللازمة لتشغيل الميزات التي فوضتها الشركة والمعتمدة من المنصة المعنية.',
            'البيانات التقنية والأمنية: سجلات الوصول الأساسية، وعناوين IP لغرض الحماية من إساءة الاستخدام وتحديد معدل المحاولات، وسجلات تسليم الويب هوك (Webhook Logs).',
          ],
        },
        {
          title: '3. كيفية استخدام المعلومات',
          body: [
            'نستخدم المعلومات حصرياً لتقديم وتشغيل ميزات MARKA CRM المطلوبة من قِبل الشركة المشتركة، بما يشمل: إتاحة صندوق المحادثات الموحد، وإدارة جهات الاتصال، وتنفيذ مسارات الأتمتة، ومساعدة الفريق في الردود، ومزامنة القنوات الاجتماعية المصرح بها.',
            'نستخدم بيانات المصادقة لإدارة الجلسات، والتحقق من الصلاحيات والأدوار، وإرسال روابط الدعوة والتفعيل أو رموز استعادة كلمة المرور عند طلبها.',
            'نحن لا نبيع البيانات الشخصية أو بيانات العملاء أو بيانات المنصات الاجتماعية لأي طرف ثالث، ولا نستخدم رسائل العملاء لتدريب نماذج عامة خارج نطاق تهيئة الشركة.',
          ],
        },
        {
          title: '4. تكاملات TikTok وMeta وWhatsApp',
          body: [
            'تتم جميع روابط حسابات Meta (Facebook وInstagram) وTikTok عبر آليات التفويض الرسمية (OAuth). لا تطلب MARKA CRM كلمات مرور هذه الحسابات.',
            'يقتصر الوصول إلى بيانات TikTok على النطاقات (Scopes) التي يوافق عليها مالك الحساب صراحةً والتي تعتمدها TikTok للتطبيق. أي ميزة مرتبطة بـ TikTok Business Messaging تخضع لموافقة TikTok واستكمال المراجعة الفنية والأذونات المعتمدة.',
            'تلتزم MARKA CRM بحذف أو إيقاف استخدام بيانات الحساب الاجتماعي عند فصل الحساب من قِبل مسؤول مساحة العمل أو عند تلقي طلب حذف رسمي.',
          ],
        },
        {
          title: '5. حماية البيانات والتخزين',
          body: [
            'تُحفظ رموز الوصول الخاصة بتكاملات التواصل الاجتماعي وبيانات جلسات واتساب مشفّرة باستخدام التشفير القياسي.',
            'تُدار الجلسات عبر رموز موقّعة وملفات تعريف ارتباط آمنة (HttpOnly)، مع تطبيق سياسة الدخول بالدعوة فقط ونظام صلاحيات متدرج (RBAC).',
            'على الرغم من تطبيق إجراءات أمنية تقنية وتنظيمية لحماية البيانات، لا يمكن لأي نظام متصل بالإنترنت ضمان أمان مطلق بنسبة 100%.',
          ],
        },
        {
          title: '6. مشاركة البيانات والخدمات المساندة',
          body: [
            'لا تتم مشاركة البيانات إلا بالقدر اللازم لتشغيل الخدمة عبر مزودي البنية التحتية السحابية وقواعد البيانات، أو مزودي البريد الإلكتروني/الرسائل النصية عند إرسال الدعوات أو رموز التحقق، أو المنصات التي تربطها الشركة بنفسها (مثل Meta أو TikTok أو Google)، أو عند وجود التزام قانوني ملزم.',
          ],
        },
        {
          title: '7. الاحتفاظ بالبيانات وحذفها وحقوق المستخدم',
          body: [
            'نحتفظ ببيانات مساحة العمل طالما كان الحساب نشطاً أو حسب الحاجة لتقديم الخدمة والامتثال للمتطلبات الأمنية والقانونية.',
            'يمكن لمسؤولي الشركات فصل أي حساب اجتماعي متصل في أي وقت، مما يوقف أي مزامنة جديدة لذلك الحساب.',
            'لطلب الوصول إلى بياناتك الشخصية، أو تصحيحها، أو طلب حذف بيانات حسابك أو بيانات التكاملات الاجتماعية، راسلنا مباشرة عبر البريد الإلكتروني: support@marka.it.com مع توضيح اسم الحساب أو البريد الإلكتروني ومساحة العمل المعنية.',
          ],
        },
        {
          title: '8. ملفات تعريف الارتباط والتحديثات',
          body: [
            'نستخدم ملفات تعريف الارتباط الأساسية وتخزين المتصفح المحلي (localStorage) فقط لوظائف تقنية مثل إدارة جلسة الدخول وحفظ تفضيل اللغة (العربية/الإنجليزية) والمظهر (الفاتح/الداكن).',
            'قد نحدّث سياسة الخصوصية من وقت لآخر لتعكس التطورات التقنية أو متطلبات المنصات الشريكة، وسيُعرض تاريخ آخر تحديث أعلى هذه الصفحة.',
          ],
        },
        {
          title: '9. التواصل بخصوص الخصوصية',
          body: [
            'لأي استفسار يتعلق بسياسة الخصوصية أو حماية البيانات، يمكن التواصل معنا عبر البريد الإلكتروني الرسمي: support@marka.it.com.',
          ],
        },
      ]
    : [
        {
          title: '1. Overview',
          body: [
            'This Privacy Policy explains how MARKA CRM ("MARKA CRM", "we", "our", or "the Service") collects, uses, stores, and protects information when you visit our public website (https://marka.it.com) or use our software-as-a-service (SaaS) customer relationship management platform.',
            'MARKA CRM is designed as a multi-tenant platform. Each business workspace is logically isolated from other workspaces so customer records, messages, and connected accounts remain strictly scoped to the owning organization.',
          ],
        },
        {
          title: '2. Information We Process',
          body: [
            'Account & Team Member Information: Full name, email address, assigned role and workspace permissions, salted cryptographic password hashes (passwords are never stored in plain text), and optional phone number verification data when initiated by the user.',
            'Customer & Workspace CRM Data: Contact profiles, phone numbers, tags, custom fields, inbound and outbound conversation messages, media attachments, internal team notes, snippets, workflow configurations, and audit logs submitted or synced inside a customer workspace.',
            'Authorized Social Media & Third-Party Account Data: When a business authorizes an integration with Facebook, Instagram, TikTok, or Google through official OAuth flows, we may process account identifiers, display names, usernames, profile images, granted OAuth scopes, encrypted access tokens, and messaging/content/webhook payloads strictly required for the authorized features enabled in that workspace.',
            'Technical & Security Logs: Essential request metadata, IP addresses used solely for authentication rate limiting and security auditing, and synchronization/webhook delivery logs.',
          ],
        },
        {
          title: '3. How We Use Information',
          body: [
            'We use information strictly to operate, maintain, and secure the MARKA CRM features requested by the business workspace—including unified inbox messaging, contact management, conversation assignment, workflow automation, AI-assisted reply drafting, and authorized social media integrations.',
            'We use authentication details to verify sessions, enforce role-based access control, and deliver invitation activation links or password recovery verification codes when requested.',
            'We do not sell personal data, CRM customer lists, or social media platform data to third parties.',
          ],
        },
        {
          title: '4. TikTok, Meta, and WhatsApp Integrations',
          body: [
            'All Facebook, Instagram, and TikTok integrations rely on official OAuth authorization flows. MARKA CRM never asks users for their social media account passwords.',
            'Access to TikTok account data is limited strictly to the scopes explicitly consented to by the account holder and approved for our application by TikTok. Intended TikTok Business Messaging capabilities operate only after official TikTok approval, audit completion, and granted API permissions.',
            'Workspace administrators may disconnect any connected social media account at any time from within the platform settings, immediately stopping further synchronization for that account.',
          ],
        },
        {
          title: '5. Security & Data Protection',
          body: [
            'Social media OAuth tokens and messaging session credentials are encrypted at rest before persistence.',
            'Access to authenticated CRM workspaces is protected by invitation-only onboarding, signed HttpOnly sessions, role-based access permissions, and progressive throttling against repeated failed sign-in attempts.',
            'While we apply reasonable technical and organizational safeguards to protect data, no internet-connected system can guarantee absolute security.',
          ],
        },
        {
          title: '6. Sharing & Service Providers',
          body: [
            'We share data only as necessary to deliver the Service—such as with cloud hosting and database infrastructure providers, configured email/SMS delivery providers (for invitations and recovery codes), third-party platforms explicitly connected by the workspace (such as Meta, TikTok, or Google), or where required by applicable law.',
          ],
        },
        {
          title: '7. Data Retention, Deletion Requests & Your Rights',
          body: [
            'We retain workspace data for as long as the workspace remains active or as required to provide the Service, resolve disputes, maintain security audit integrity, or comply with legal obligations.',
            'Depending on your jurisdiction, you may request access to, correction of, or deletion of your personal data or connected social account data.',
            'To submit a privacy or data deletion request, email us at support@marka.it.com with the email address or account/workspace identifier associated with your request. We will verify ownership before processing deletion.',
          ],
        },
        {
          title: '8. Cookies & Policy Updates',
          body: [
            'Our platform uses essential session cookies for authenticated access and browser localStorage solely for interface preferences such as language (English/Arabic) and theme (light/dark).',
            'We may update this Privacy Policy periodically to reflect product changes or partner platform requirements. Updates will be published at https://marka.it.com/privacy with a revised effective date.',
          ],
        },
        {
          title: '9. Contact Information',
          body: [
            'For questions regarding this Privacy Policy or data protection requests, please contact us at support@marka.it.com.',
          ],
        },
      ];

  return (
    <div className="max-w-[820px] mx-auto px-5 sm:px-8 py-12 sm:py-16 space-y-10">
      <div className="space-y-4">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('/');
          }}
          className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline"
          style={{ color: 'var(--ar-text-muted)' }}
        >
          <BackIcon className="w-3.5 h-3.5" />
          <span>{isAr ? 'العودة إلى الصفحة الرئيسية' : 'Back to Home'}</span>
        </a>
        <div className="space-y-2">
          <h1
            className="font-display leading-tight"
            style={{ fontSize: 'clamp(2rem, 3.5vw, 2.75rem)' }}
          >
            {isAr ? 'سياسة الخصوصية' : 'Privacy Policy'}
          </h1>
          <span className="ar-accent-stripe" />
          <p className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? `آخر تحديث: ${effectiveDate}` : `Last updated: ${effectiveDate}`}
            <span aria-hidden="true"> · </span>
            <span>MARKA CRM (marka.it.com)</span>
          </p>
        </div>
      </div>

      <article
        className="rounded-xl border p-6 sm:p-10 space-y-8"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        {sections.map((section) => (
          <section key={section.title} className="space-y-3">
            <h2 className="font-display text-xl" style={{ color: 'var(--ar-text)' }}>
              {section.title}
            </h2>
            {section.body.map((paragraph, idx) => (
              <p
                key={idx}
                className="text-sm leading-relaxed"
                style={{ color: 'var(--ar-text-secondary)' }}
              >
                {paragraph}
              </p>
            ))}
          </section>
        ))}

        <div
          className="pt-6 border-t flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-muted)' }}
        >
          <span>
            {isAr ? 'البريد الإلكتروني الرسمي: ' : 'Contact: '}
            <a href="mailto:support@marka.it.com" className="underline" style={{ color: 'var(--ar-text)' }}>
              support@marka.it.com
            </a>
          </span>
          <a
            href="/terms"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/terms');
            }}
            className="font-medium underline"
            style={{ color: 'var(--ar-accent)' }}
          >
            {isAr ? 'الاطلاع على شروط الخدمة' : 'Read Terms of Service'}
          </a>
        </div>
      </article>
    </div>
  );
}
