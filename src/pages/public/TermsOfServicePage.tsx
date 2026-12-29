import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';

interface TermsOfServicePageProps {
  lang: Lang;
  onNavigate: (path: string, hash?: string) => void;
}

export function TermsOfServicePage({ lang, onNavigate }: TermsOfServicePageProps) {
  const isAr = lang === 'ar';
  const BackIcon = isAr ? ArrowRight : ArrowLeft;
  const effectiveDate = isAr ? '29 ديسمبر 2026' : 'December 29, 2026';

  const sections = isAr
    ? [
        {
          title: '1. قبول الشروط',
          body: [
            'تحكم شروط الخدمة هذه ("الشروط") استخدامك للموقع العام (https://marka.it.com) ولمنصة MARKA CRM ("الخدمة"). بالوصول إلى الموقع أو استخدام حساب مصرح به في المنصة، فإنك توافق على الالتزام بهذه الشروط وبسياسة الخصوصية الخاصة بنا.',
          ],
        },
        {
          title: '2. وصف الخدمة',
          body: [
            'MARKA CRM هي منصة برمجيات كخدمة (SaaS) لإدارة علاقات العملاء، تتيح للشركات تنظيم المحادثات في صندوق موحد، وإدارة جلسات واتساب وتكاملات التواصل الاجتماعي المصرح بها، وحفظ سجلات جهات الاتصال، وتنسيق عمل الفريق عبر الصلاحيات، وأتمتة مسارات العمل، والاستعانة بأدوات الدعم المساعد بالذكاء الاصطناعي.',
          ],
        },
        {
          title: '3. الحسابات والوصول بالدعوة فقط',
          body: [
            'تعمل MARKA CRM بسياسة الوصول بالدعوة فقط، ولا توفر تسجيلاً عاماً مفتوحاً. تُنشأ الحسابات وتُعيّن الأدوار والصلاحيات ومساحات العمل من قِبل مسؤولي النظام المصرح لهم.',
            'يتحمل كل مستخدم وكل شركة مسؤولية الحفاظ على سرية بيانات الدخول، وتحديث قائمة أعضاء الفريق، وإيقاف حسابات الأعضاء الذين لم يعودوا مخولين بالوصول.',
          ],
        },
        {
          title: '4. التكاملات الخارجية ومنصات التواصل الاجتماعي',
          body: [
            'قد تتكامل الخدمة مع منصات خارجية مثل WhatsApp وFacebook وInstagram وTikTok وGoogle بناءً على تفويض المستخدم الصريح (OAuth).',
            'تظل جميع ميزات المنصات الخارجية خاضعة لشروط الخدمة وسياسات المطورين والأذونات والمراجعات المعتمدة لدى كل منصة. على وجه الخصوص، تعتمد ميزات TikTok Business Messaging أو أي صلاحيات إضافية على موافقة TikTok الرسمية وتوفير API Permissions اللازمة، ولا نضمن توافر ميزات غير معتمدة من المنصة الخارجية.',
            'يتحمل العميل مسؤولية التأكد من امتلاكه الصلاحية القانونية لربط كل حساب اجتماعي والتواصل مع عملائه عبره.',
          ],
        },
        {
          title: '5. الاستخدام المقبول',
          body: [
            'يوافق المستخدمون على عدم استخدام MARKA CRM لإرسال رسائل مزعجة (Spam) أو محتوى غير قانوني أو ضار أو ينتهك حقوق الملكية الفكرية أو خصوصية الآخرين.',
            'يُحظر محاولة تجاوز عزل مساحات العمل (Tenant Isolation)، أو الوصول غير المصرح به إلى بيانات شركات أخرى، أو إساءة استخدام واجهات برمجة التطبيقات، أو استخدام المنصة بشكل يخالف سياسات WhatsApp أو Meta أو TikTok.',
          ],
        },
        {
          title: '6. ملكية البيانات والسرية',
          body: [
            'تحتفظ كل شركة بملكية بيانات عملائها ومحادثاتها ومحتواها المُدخل في مساحة عملها داخل MARKA CRM.',
            'نمنح الشركة حق استخدام المنصة وفق نطاق حسابها المصرح به، وتحتفظ MARKA CRM بجميع حقوق الملكية الفكرية المتعلقة ببرمجيات المنصة وتصميمها وعلامتها التجارية.',
          ],
        },
        {
          title: '7. توفر الخدمة والتعديلات',
          body: [
            'نعمل على تشغيل الخدمة باستقرار وأمان، لكن قد تتطلب المنصة فترات صيانة دورية أو تحديثات تقنية أو تتأثر بانقطاعات مزودي البنية التحتية أو واجهات المنصات الخارجية الخارجة عن سيطرتنا.',
            'نحتفظ بالحق في تعديل أو تحديث ميزات الخدمة أو هذه الشروط عند الحاجة، وسيتم نشر أي تحديثات على هذه الصفحة مع تعديل تاريخ آخر تحديث.',
          ],
        },
        {
          title: '8. تحديد المسؤولية',
          body: [
            'تُقدَّم الخدمة "كما هي" و"حسب التوفر". وفي حدود ما يسمح به القانون المعمول به، لا تتحمل MARKA CRM مسؤولية الأضرار غير المباشرة أو خسائر الأرباح أو البيانات الناتجة عن تعطل منصات الطرف الثالث أو سوء استخدام بيانات الدخول من قِبل المستخدمين.',
          ],
        },
        {
          title: '9. الإنهاء والتعليق',
          body: [
            'يحق لمسؤول الشركة طلب إغلاق مساحة العمل أو فصل الحسابات المتصلة في أي وقت. كما نحتفظ بالحق في تعليق أو إنهاء الوصول في حال وجود مخالفة جوهرية لهذه الشروط أو تهديد أمني للخدمة.',
          ],
        },
        {
          title: '10. التواصل',
          body: [
            'للاستفسارات المتعلقة بشروط الخدمة أو التزامات الاستخدام، يرجى مراسلتنا عبر البريد الإلكتروني الرسمي: support@marka.it.com.',
          ],
        },
      ]
    : [
        {
          title: '1. Acceptance of Terms',
          body: [
            'These Terms of Service ("Terms") govern your access to and use of the MARKA CRM public website (https://marka.it.com) and the MARKA CRM software-as-a-service platform ("the Service"). By accessing the website or using an authorized workspace account, you agree to these Terms and our Privacy Policy.',
          ],
        },
        {
          title: '2. Description of the Service',
          body: [
            'MARKA CRM is a multi-tenant SaaS customer relationship management platform enabling businesses to manage customer conversations in a unified inbox, connect WhatsApp sessions and authorized social media accounts, maintain customer contact records, assign conversations across team members, configure workflow automation, and use configurable AI-assisted support tools.',
          ],
        },
        {
          title: '3. Invitation-Only Accounts & Responsibilities',
          body: [
            'MARKA CRM operates on an invitation-only access model and does not offer public self-registration. Workspace accounts, roles, and access permissions are provisioned and managed by authorized administrators.',
            'Customers and authorized users are responsible for maintaining the confidentiality of their credentials, keeping team rosters current, and promptly disabling accounts for departing personnel.',
          ],
        },
        {
          title: '4. Third-Party Platform Integrations',
          body: [
            'The Service supports optional integrations with third-party platforms including WhatsApp, Facebook, Instagram, TikTok, and Google through official authorization flows (such as OAuth).',
            'Integration availability and specific capabilities remain subject to each third-party platform’s terms, developer policies, app review processes, and granted API permissions. In particular, intended TikTok Business Messaging capabilities depend strictly on official TikTok approval, audit completion, and granted permissions; unapproved API features are not guaranteed or implied.',
            'You represent that you have proper authority to connect each third-party account and to process customer communications through that account.',
          ],
        },
        {
          title: '5. Acceptable Use',
          body: [
            'You agree not to use MARKA CRM to send unsolicited spam, unlawful communications, deceptive content, or material that infringes the intellectual property or privacy rights of others.',
            'You may not attempt to bypass tenant isolation boundaries, access data belonging to another organization, interfere with platform security, or violate the terms of connected platforms such as WhatsApp, Meta, or TikTok.',
          ],
        },
        {
          title: '6. Data Ownership & Platform Rights',
          body: [
            'Each customer organization retains ownership of its CRM data, contact records, messages, and internal notes processed within its workspace.',
            'MARKA CRM retains all intellectual property rights in the platform software, interface, brand identity, and underlying technology.',
          ],
        },
        {
          title: '7. Service Availability & Updates',
          body: [
            'We strive to maintain reliable platform operation; however, availability may be affected by scheduled maintenance, security updates, hosting infrastructure interruptions, or changes/outages in third-party platform APIs beyond our control.',
            'We may update these Terms or modify platform features as the Service evolves. Revised Terms will be posted at https://marka.it.com/terms with an updated effective date.',
          ],
        },
        {
          title: '8. Disclaimers & Limitation of Liability',
          body: [
            'The Service is provided on an "as is" and "as available" basis. To the maximum extent permitted by applicable law, MARKA CRM disclaims liability for indirect, incidental, or consequential damages, or losses arising from third-party API disruptions or unauthorized use of account credentials.',
          ],
        },
        {
          title: '9. Suspension & Termination',
          body: [
            'Workspace administrators may disconnect third-party integrations or request closure of their workspace at any time. We may suspend or terminate access where necessary to address material violations of these Terms or security threats.',
          ],
        },
        {
          title: '10. Contact',
          body: [
            'For questions regarding these Terms of Service, please contact us at support@marka.it.com.',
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
            {isAr ? 'شروط الخدمة' : 'Terms of Service'}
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
            href="/privacy"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/privacy');
            }}
            className="font-medium underline"
            style={{ color: 'var(--ar-accent)' }}
          >
            {isAr ? 'الاطلاع على سياسة الخصوصية' : 'Read Privacy Policy'}
          </a>
        </div>
      </article>
    </div>
  );
}
