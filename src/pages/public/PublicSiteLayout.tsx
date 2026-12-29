import { useState, type ReactNode } from 'react';
import { Menu, Moon, Sun, X } from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import { MarkaLogo } from '../../components/MarkaLogo.tsx';
import type { PublicRouteKey } from './publicRoutes.ts';

interface PublicSiteLayoutProps {
  lang: Lang;
  theme: 'light' | 'dark';
  activeRoute: PublicRouteKey;
  onNavigate: (path: string, hash?: string) => void;
  onEnterApp: () => void;
  onToggleLang: () => void;
  onToggleTheme: () => void;
  children: ReactNode;
}

export function PublicSiteLayout({
  lang,
  theme,
  activeRoute,
  onNavigate,
  onEnterApp,
  onToggleLang,
  onToggleTheme,
  children,
}: PublicSiteLayoutProps) {
  const isAr = lang === 'ar';
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems: Array<{ label: string; path: string; hash?: string }> = [
    { label: isAr ? 'المميزات' : 'Features', path: '/', hash: 'features' },
    { label: isAr ? 'التكاملات' : 'Integrations', path: '/', hash: 'integrations' },
    { label: isAr ? 'كيف يعمل' : 'How It Works', path: '/', hash: 'how-it-works' },
    { label: isAr ? 'عن المنصة' : 'About', path: '/', hash: 'about' },
    { label: isAr ? 'تواصل معنا' : 'Contact', path: '/', hash: 'contact' },
  ];

  function handleNavClick(path: string, hash?: string) {
    setMobileMenuOpen(false);
    onNavigate(path, hash);
  }

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text)' }}
    >
      {/* Top Bar Contract: exactly 3 zones (wordmark — 5 nav links — 1 primary CTA) */}
      <header
        className="sticky top-0 z-40 border-b backdrop-blur-md"
        style={{
          backgroundColor: theme === 'dark' ? 'rgba(19, 18, 35, 0.92)' : 'rgba(243, 234, 217, 0.94)',
          borderColor: 'var(--ar-border)',
        }}
      >
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single brand wordmark */}
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              handleNavClick('/');
            }}
            className="inline-flex items-center whitespace-nowrap shrink-0 focus-visible:outline-2 rounded"
            aria-label="MARKA CRM Home"
          >
            <MarkaLogo lang={lang} height={32} />
          </a>

          {/* Zone 2: 5 clean single-line text nav links */}
          <nav
            aria-label={isAr ? 'التنقل الرئيسي' : 'Primary navigation'}
            className="hidden md:flex items-center gap-6 lg:gap-7 text-sm font-medium"
          >
            {navItems.map((item) => (
              <a
                key={item.label}
                href={item.hash ? `/#${item.hash}` : item.path}
                onClick={(e) => {
                  e.preventDefault();
                  handleNavClick(item.path, item.hash);
                }}
                className="whitespace-nowrap shrink-0 py-1 hover:underline underline-offset-4 transition-colors"
                style={{ color: 'var(--ar-text-secondary)' }}
              >
                {item.label}
              </a>
            ))}
          </nav>

          {/* Zone 3: 1 primary action on desktop + menu button on mobile */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onEnterApp}
              className="hidden md:inline-flex items-center justify-center ar-btn-primary px-5 py-2 rounded-lg text-sm whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isAr ? 'تسجيل الدخول' : 'Sign In'}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="md:hidden inline-flex items-center justify-center w-10 h-10 rounded-lg border cursor-pointer"
              style={{
                backgroundColor: 'var(--ar-surface)',
                borderColor: 'var(--ar-border)',
                color: 'var(--ar-text)',
              }}
              aria-label={mobileMenuOpen ? (isAr ? 'إغلاق القائمة' : 'Close menu') : isAr ? 'فتح القائمة' : 'Open menu'}
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile navigation drawer */}
        {mobileMenuOpen && (
          <div
            className="md:hidden border-t px-5 py-4 space-y-2"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            {navItems.map((item) => (
              <a
                key={item.label}
                href={item.hash ? `/#${item.hash}` : item.path}
                onClick={(e) => {
                  e.preventDefault();
                  handleNavClick(item.path, item.hash);
                }}
                className="block py-2.5 text-sm font-medium border-b"
                style={{ color: 'var(--ar-text)', borderColor: 'var(--ar-border-subtle)' }}
              >
                {item.label}
              </a>
            ))}
            <div className="pt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={onToggleLang}
                className="ar-btn-secondary flex-1 min-h-[44px] rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'English' : 'العربية'}
              </button>
              <button
                type="button"
                onClick={onToggleTheme}
                className="ar-btn-secondary flex-1 min-h-[44px] rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                <span>{theme === 'light' ? (isAr ? 'داكن' : 'Dark') : isAr ? 'فاتح' : 'Light'}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                onEnterApp();
              }}
              className="ar-btn-primary w-full min-h-[44px] rounded-lg text-sm cursor-pointer mt-2"
            >
              {isAr ? 'تسجيل الدخول إلى المنصة' : 'Sign In to Workspace'}
            </button>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="flex-1">{children}</main>

      {/* Quiet, transparent Footer */}
      <footer
        className="border-t"
        style={{ backgroundColor: '#1C1B2E', color: '#ECE5D2', borderColor: '#2F2E46' }}
      >
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-14">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-10 pb-10 border-b" style={{ borderColor: 'rgba(243, 234, 217, 0.14)' }}>
            <div className="md:col-span-5 space-y-4">
              <div
                className="inline-flex bg-[#F3EAD9] px-3 py-1.5 rounded-lg border"
                style={{ borderColor: '#F4B731' }}
              >
                <MarkaLogo lang={lang} height={28} />
              </div>
              <p className="text-sm leading-relaxed max-w-sm" style={{ color: '#C9C2AE' }}>
                {isAr
                  ? 'منصة SaaS لإدارة علاقات العملاء ومحادثاتهم عبر واتساب وقنوات التواصل الاجتماعي المصرح بها ضمن مساحات عمل معزولة للفرق.'
                  : 'A multi-tenant SaaS customer relationship management platform for unified customer conversations, authorized social media integrations, contact records, and team workflows.'}
              </p>
              <div className="text-xs space-y-1" style={{ color: '#9D99B0' }}>
                <div>
                  <a
                    href="mailto:support@marka.it.com"
                    className="hover:underline"
                    style={{ color: '#F4B731' }}
                  >
                    support@marka.it.com
                  </a>
                </div>
                <div>marka.it.com</div>
              </div>
            </div>

            <div className="md:col-span-2 space-y-3">
              <h3 className="text-xs font-semibold tracking-wide" style={{ color: '#FFFCF4' }}>
                {isAr ? 'المنتج' : 'Product'}
              </h3>
              <ul className="space-y-2 text-sm" style={{ color: '#C9C2AE' }}>
                <li>
                  <a
                    href="/#features"
                    onClick={(e) => {
                      e.preventDefault();
                      handleNavClick('/', 'features');
                    }}
                    className="hover:underline"
                  >
                    {isAr ? 'المميزات' : 'Features'}
                  </a>
                </li>
                <li>
                  <a
                    href="/#integrations"
                    onClick={(e) => {
                      e.preventDefault();
                      handleNavClick('/', 'integrations');
                    }}
                    className="hover:underline"
                  >
                    {isAr ? 'التكاملات الاجتماعية' : 'Social Integrations'}
                  </a>
                </li>
                <li>
                  <a
                    href="/#how-it-works"
                    onClick={(e) => {
                      e.preventDefault();
                      handleNavClick('/', 'how-it-works');
                    }}
                    className="hover:underline"
                  >
                    {isAr ? 'كيف يعمل' : 'How It Works'}
                  </a>
                </li>
              </ul>
            </div>

            <div className="md:col-span-2 space-y-3">
              <h3 className="text-xs font-semibold tracking-wide" style={{ color: '#FFFCF4' }}>
                {isAr ? 'الشركة' : 'Company'}
              </h3>
              <ul className="space-y-2 text-sm" style={{ color: '#C9C2AE' }}>
                <li>
                  <a
                    href="/#about"
                    onClick={(e) => {
                      e.preventDefault();
                      handleNavClick('/', 'about');
                    }}
                    className="hover:underline"
                  >
                    {isAr ? 'عن MARKA' : 'About Us'}
                  </a>
                </li>
                <li>
                  <a
                    href="/#contact"
                    onClick={(e) => {
                      e.preventDefault();
                      handleNavClick('/', 'contact');
                    }}
                    className="hover:underline"
                  >
                    {isAr ? 'تواصل معنا' : 'Contact Us'}
                  </a>
                </li>
                <li>
                  <a
                    href="/login"
                    onClick={(e) => {
                      e.preventDefault();
                      onEnterApp();
                    }}
                    className="hover:underline"
                  >
                    {isAr ? 'دخول العملاء' : 'Workspace Sign In'}
                  </a>
                </li>
              </ul>
            </div>

            <div className="md:col-span-3 space-y-3">
              <h3 className="text-xs font-semibold tracking-wide" style={{ color: '#FFFCF4' }}>
                {isAr ? 'السياسات والقانون' : 'Legal'}
              </h3>
              <ul className="space-y-2 text-sm" style={{ color: '#C9C2AE' }}>
                <li>
                  <a
                    href="/privacy"
                    onClick={(e) => {
                      e.preventDefault();
                      handleNavClick('/privacy');
                    }}
                    className={`hover:underline ${activeRoute === 'privacy' ? 'font-semibold' : ''}`}
                    style={activeRoute === 'privacy' ? { color: '#F4B731' } : undefined}
                  >
                    {isAr ? 'سياسة الخصوصية' : 'Privacy Policy'}
                  </a>
                </li>
                <li>
                  <a
                    href="/terms"
                    onClick={(e) => {
                      e.preventDefault();
                      handleNavClick('/terms');
                    }}
                    className={`hover:underline ${activeRoute === 'terms' ? 'font-semibold' : ''}`}
                    style={activeRoute === 'terms' ? { color: '#F4B731' } : undefined}
                  >
                    {isAr ? 'شروط الخدمة' : 'Terms of Service'}
                  </a>
                </li>
              </ul>
              <div className="pt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={onToggleLang}
                  className="px-3 py-1.5 rounded-md text-xs border transition-colors cursor-pointer hover:bg-white/10"
                  style={{ borderColor: 'rgba(243, 234, 217, 0.25)', color: '#ECE5D2' }}
                >
                  {isAr ? 'English' : 'العربية'}
                </button>
                <button
                  type="button"
                  onClick={onToggleTheme}
                  className="px-3 py-1.5 rounded-md text-xs border inline-flex items-center gap-1.5 transition-colors cursor-pointer hover:bg-white/10"
                  style={{ borderColor: 'rgba(243, 234, 217, 0.25)', color: '#ECE5D2' }}
                  aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
                >
                  {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
                  <span>{theme === 'light' ? (isAr ? 'داكن' : 'Dark') : isAr ? 'فاتح' : 'Light'}</span>
                </button>
              </div>
            </div>
          </div>

          <div
            className="pt-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs"
            style={{ color: '#9D99B0' }}
          >
            <span>© {new Date().getFullYear()} MARKA CRM. {isAr ? 'جميع الحقوق محفوظة.' : 'All rights reserved.'}</span>
            <div className="flex items-center gap-4">
              <a
                href="/privacy"
                onClick={(e) => {
                  e.preventDefault();
                  handleNavClick('/privacy');
                }}
                className="hover:underline"
              >
                {isAr ? 'الخصوصية' : 'Privacy'}
              </a>
              <span aria-hidden="true">·</span>
              <a
                href="/terms"
                onClick={(e) => {
                  e.preventDefault();
                  handleNavClick('/terms');
                }}
                className="hover:underline"
              >
                {isAr ? 'الشروط' : 'Terms'}
              </a>
              <span aria-hidden="true">·</span>
              <a href="mailto:support@marka.it.com" className="hover:underline">
                support@marka.it.com
              </a>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
