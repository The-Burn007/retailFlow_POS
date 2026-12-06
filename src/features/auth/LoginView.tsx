import { useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  KeyRound,
  LogIn,
  ShieldCheck,
  Store,
  UserPlus,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { Button } from '../../components/ui/Button.tsx';
import { SelectField, TextField } from '../../components/ui/Input.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

interface LoginViewProps {
  onContinuePreview: () => void;
  canReturnToWorkspace: boolean;
}

type AuthTab = 'signin' | 'reset';

export function LoginView({ onContinuePreview, canReturnToWorkspace }: LoginViewProps) {
  const { locale, setLocale, t } = useI18n();
  const {
    requiresOwnerSetup,
    signingIn,
    authError,
    sessionNotice,
    setupFirstOwner,
    loginWithPassword,
    signInWithGoogle,
    clearAuthNotices,
  } = useAuth();

  const [activeTab, setActiveTab] = useState<AuthTab>('signin');
  const [selectedTerminal, setSelectedTerminal] = useState('TERM-01');

  // Password sign-in state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // First-owner setup state
  const [ownerName, setOwnerName] = useState('');
  const [shopName, setShopName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerConfirmPassword, setOwnerConfirmPassword] = useState('');

  // Password reset state
  const [resetEmail, setResetEmail] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [submittingReset, setSubmittingReset] = useState(false);

  const [localNotice, setLocalNotice] = useState<{ tone: NoticeTone; message: string } | null>(
    null
  );

  const sessionBannerMessage =
    sessionNotice === 'expired'
      ? t.login.sessionExpiredBanner
      : sessionNotice === 'revoked'
        ? t.login.sessionRevokedBanner
        : sessionNotice === 'deactivated'
          ? t.login.accountDeactivatedBanner
          : null;

  const handleOwnerSetupSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setLocalNotice(null);
    clearAuthNotices();

    if (ownerPassword !== ownerConfirmPassword) {
      setLocalNotice({ tone: 'error', message: t.login.passwordMismatch });
      return;
    }

    try {
      await setupFirstOwner({
        displayName: ownerName.trim(),
        shopName: shopName.trim(),
        email: ownerEmail.trim(),
        password: ownerPassword,
        preferredLocale: locale,
      });
    } catch (error) {
      setLocalNotice({
        tone: 'error',
        message: formatUserError(error, locale, {
          es: t.auth.authError,
          en: t.auth.authError,
        }),
      });
    }
  };

  const handlePasswordSignIn = async (event: FormEvent) => {
    event.preventDefault();
    setLocalNotice(null);
    clearAuthNotices();

    try {
      await loginWithPassword({
        email: email.trim(),
        password,
        terminalCode: selectedTerminal,
      });
    } catch (error) {
      setLocalNotice({
        tone: 'error',
        message: formatUserError(error, locale, {
          es: t.auth.authError,
          en: t.auth.authError,
        }),
      });
    }
  };

  const handleGoogleSignIn = async () => {
    setLocalNotice(null);
    clearAuthNotices();
    await signInWithGoogle();
  };

  const handleResetRequest = async (event: FormEvent) => {
    event.preventDefault();
    setLocalNotice(null);
    setSubmittingReset(true);
    try {
      await apiClient.requestPasswordReset(resetEmail.trim());
      setLocalNotice({ tone: 'info', message: t.login.resetRequestAccepted });
    } catch (error) {
      setLocalNotice({
        tone: 'error',
        message: formatUserError(error, locale),
      });
    } finally {
      setSubmittingReset(false);
    }
  };

  const handleResetConfirm = async (event: FormEvent) => {
    event.preventDefault();
    setLocalNotice(null);
    if (resetNewPassword !== resetConfirmPassword) {
      setLocalNotice({ tone: 'error', message: t.login.passwordMismatch });
      return;
    }
    setSubmittingReset(true);
    try {
      await apiClient.confirmPasswordReset({
        token: resetToken.trim(),
        newPassword: resetNewPassword,
      });
      setResetToken('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setLocalNotice({ tone: 'success', message: t.login.resetSuccess });
      setActiveTab('signin');
    } catch (error) {
      setLocalNotice({
        tone: 'error',
        message: formatUserError(error, locale),
      });
    } finally {
      setSubmittingReset(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas flex flex-col lg:flex-row">
      {/* Left Brand Panel — Dominant Clay Brown (#6B352A) with Soft Butter (#FFF1A6) */}
      <div className="bg-brand text-highlight border-b lg:border-b-0 lg:border-r border-brand-deep lg:w-[440px] xl:w-[480px] p-6 sm:p-10 flex flex-col justify-between shrink-0 relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -bottom-16 w-72 h-72 rounded-full bg-highlight/15 blur-3xl"
        />

        <div className="relative flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-[10px] bg-highlight flex items-center justify-center text-brand shadow-[0_3px_12px_rgba(35,16,12,0.28)]">
              <Store className="w-5 h-5" aria-hidden="true" />
            </div>
            <span className="font-heading text-lg font-bold tracking-tight text-highlight">
              {t.brand}
            </span>
          </div>

          <div
            role="group"
            aria-label="Language"
            className="inline-flex items-center p-0.5 rounded-[10px] bg-brand-hover border border-highlight/20"
          >
            <button
              type="button"
              onClick={() => setLocale('es')}
              aria-pressed={locale === 'es'}
              className={`min-h-10 min-w-10 px-2.5 text-xs font-semibold rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-highlight ${
                locale === 'es'
                  ? 'bg-highlight text-brand font-bold'
                  : 'text-highlight/80 hover:text-highlight'
              }`}
            >
              ES
            </button>
            <button
              type="button"
              onClick={() => setLocale('en')}
              aria-pressed={locale === 'en'}
              className={`min-h-10 min-w-10 px-2.5 text-xs font-semibold rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-highlight ${
                locale === 'en'
                  ? 'bg-highlight text-brand font-bold'
                  : 'text-highlight/80 hover:text-highlight'
              }`}
            >
              EN
            </button>
          </div>
        </div>

        <div className="relative my-10 lg:my-0 space-y-4">
          <h1 className="font-heading text-2xl sm:text-[32px] font-bold text-highlight tracking-tight leading-tight">
            {requiresOwnerSetup ? t.login.ownerSetupTitle : t.login.title}
          </h1>
          <p className="text-sm sm:text-[15px] text-highlight/85 leading-relaxed">
            {requiresOwnerSetup ? t.login.ownerSetupSubtitle : t.login.subtitle}
          </p>
        </div>

        <div className="relative rounded-[12px] bg-brand-hover border border-highlight/25 p-4 text-xs text-highlight">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-highlight shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed font-medium text-highlight/90">{t.login.securityNote}</p>
          </div>
        </div>
      </div>

      {/* Right Authentication Workspace over Warm Ivory Canvas */}
      <main className="flex-1 flex items-center justify-center p-6 sm:p-10 bg-canvas">
        <div className="w-full max-w-md bg-surface border border-line rounded-[14px] rf-card-shadow overflow-hidden">
          <div className="h-1 bg-brand w-full" aria-hidden="true" />
          <div className="p-6 sm:p-8 space-y-5">
          {sessionBannerMessage ? (
            <ToastNotice
              tone="error"
              message={sessionBannerMessage}
              onDismiss={clearAuthNotices}
            />
          ) : null}

          {localNotice ? (
            <ToastNotice
              tone={localNotice.tone}
              message={localNotice.message}
              onDismiss={() => setLocalNotice(null)}
            />
          ) : authError ? (
            <ToastNotice
              tone="error"
              message={
                authError === 'auth_failed'
                  ? t.auth.authError
                  : formatUserError(new Error(authError), locale, {
                      es: t.auth.authError,
                      en: t.auth.authError,
                    })
              }
              onDismiss={clearAuthNotices}
            />
          ) : null}

          {requiresOwnerSetup ? (
            <div className="space-y-5">
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-brand">{t.login.ownerSetupBadge}</p>
                <h2 className="font-heading text-xl font-bold text-ink tracking-tight">
                  {t.login.ownerSetupTitle}
                </h2>
                <p className="text-sm text-ink-muted leading-relaxed">
                  {t.login.ownerSetupSubtitle}
                </p>
              </div>

              <form onSubmit={(e) => void handleOwnerSetupSubmit(e)} className="space-y-4">
                <TextField
                  id="rf-owner-name"
                  label={t.login.ownerNameLabel}
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  autoComplete="name"
                  required
                />
                <TextField
                  id="rf-owner-shop"
                  label={t.login.shopNameLabel}
                  value={shopName}
                  onChange={(e) => setShopName(e.target.value)}
                  required
                />
                <TextField
                  id="rf-owner-email"
                  label={t.login.emailLabel}
                  type="email"
                  value={ownerEmail}
                  onChange={(e) => setOwnerEmail(e.target.value)}
                  autoComplete="email"
                  required
                />
                <TextField
                  id="rf-owner-password"
                  label={t.login.passwordLabel}
                  type="password"
                  value={ownerPassword}
                  onChange={(e) => setOwnerPassword(e.target.value)}
                  hint={t.login.passwordHint}
                  autoComplete="new-password"
                  required
                />
                <TextField
                  id="rf-owner-confirm-password"
                  label={t.login.confirmPasswordLabel}
                  type="password"
                  value={ownerConfirmPassword}
                  onChange={(e) => setOwnerConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  required
                />

                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  className="w-full"
                  disabled={signingIn}
                  icon={<UserPlus className="w-4 h-4" />}
                >
                  {signingIn ? t.topbar.signingIn : t.login.completeOwnerSetup}
                </Button>
              </form>
            </div>
          ) : (
            <>
              {/* Sign In / Password Reset Tabs */}
              <div
                role="tablist"
                aria-label={t.login.title}
                className="grid grid-cols-2 p-1 rounded-[10px] bg-surface-subtle border border-line"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'signin'}
                  onClick={() => {
                    setActiveTab('signin');
                    setLocalNotice(null);
                  }}
                  className={`min-h-11 px-3 rounded-[8px] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    activeTab === 'signin'
                      ? 'bg-brand text-highlight font-bold shadow-sm'
                      : 'text-ink-muted hover:text-brand border border-transparent'
                  }`}
                >
                  <LogIn className="w-4 h-4" aria-hidden="true" />
                  <span>{t.login.tabSignIn}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'reset'}
                  onClick={() => {
                    setActiveTab('reset');
                    setLocalNotice(null);
                  }}
                  className={`min-h-11 px-3 rounded-[8px] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    activeTab === 'reset'
                      ? 'bg-brand text-highlight font-bold shadow-sm'
                      : 'text-ink-muted hover:text-brand border border-transparent'
                  }`}
                >
                  <KeyRound className="w-4 h-4" aria-hidden="true" />
                  <span>{t.login.tabReset}</span>
                </button>
              </div>

              {activeTab === 'signin' ? (
                <div className="space-y-4">
                  <form onSubmit={(e) => void handlePasswordSignIn(e)} className="space-y-3.5">
                    <TextField
                      id="rf-login-email"
                      label={t.login.emailLabel}
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      autoComplete="username"
                      required
                    />
                    <TextField
                      id="rf-login-password"
                      label={t.login.passwordLabel}
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="current-password"
                      required
                    />
                    <SelectField
                      id="rf-login-terminal"
                      label={t.login.terminalLabel}
                      value={selectedTerminal}
                      onChange={(e) => setSelectedTerminal(e.target.value)}
                      options={[{ value: 'TERM-01', label: 'TERM-01 · Checkout 01' }]}
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      size="lg"
                      className="w-full"
                      disabled={signingIn}
                      icon={<LogIn className="w-4 h-4" />}
                    >
                      {signingIn ? t.topbar.signingIn : t.login.signInPassword}
                    </Button>
                  </form>

                  <div className="relative flex items-center py-1">
                    <div className="flex-grow border-t border-line" />
                    <span className="px-3 text-xs text-ink-muted">{t.login.orDivider}</span>
                    <div className="flex-grow border-t border-line" />
                  </div>

                  <Button
                    variant="secondary"
                    size="lg"
                    className="w-full"
                    disabled={signingIn}
                    onClick={() => void handleGoogleSignIn()}
                    icon={<LogIn className="w-4 h-4" />}
                  >
                    {signingIn ? t.topbar.signingIn : t.login.signInGoogle}
                  </Button>
                </div>
              ) : (
                <div className="space-y-5">
                  {/* Step 1: Request reset code */}
                  <form
                    onSubmit={(e) => void handleResetRequest(e)}
                    className="space-y-3 pb-4 border-b border-line"
                  >
                    <div>
                      <h2 className="font-heading text-sm font-semibold text-ink">
                        {t.login.resetRequestTitle}
                      </h2>
                      <p className="mt-1 text-xs text-ink-muted leading-relaxed">
                        {t.login.resetRequestBody}
                      </p>
                    </div>
                    <TextField
                      id="rf-reset-email"
                      label={t.login.emailLabel}
                      type="email"
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      required
                    />
                    <Button
                      type="submit"
                      variant="secondary"
                      size="md"
                      className="w-full"
                      disabled={submittingReset}
                    >
                      {t.login.resetRequestButton}
                    </Button>
                  </form>

                  {/* Step 2: Redeem one-time code issued by shop Owner */}
                  <form onSubmit={(e) => void handleResetConfirm(e)} className="space-y-3">
                    <h2 className="font-heading text-sm font-semibold text-ink">
                      {t.login.resetConfirmTitle}
                    </h2>
                    <TextField
                      id="rf-reset-token"
                      label={t.login.resetTokenLabel}
                      placeholder="RF-RST-..."
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      className="font-mono"
                      required
                    />
                    <TextField
                      id="rf-reset-new-password"
                      label={t.login.resetNewPasswordLabel}
                      type="password"
                      value={resetNewPassword}
                      onChange={(e) => setResetNewPassword(e.target.value)}
                      hint={t.login.passwordHint}
                      autoComplete="new-password"
                      required
                    />
                    <TextField
                      id="rf-reset-confirm-password"
                      label={t.login.confirmPasswordLabel}
                      type="password"
                      value={resetConfirmPassword}
                      onChange={(e) => setResetConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      required
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      size="lg"
                      className="w-full"
                      disabled={submittingReset}
                      icon={<KeyRound className="w-4 h-4" />}
                    >
                      {t.login.resetConfirmButton}
                    </Button>
                  </form>
                </div>
              )}
            </>
          )}

          <div className="pt-1 border-t border-line space-y-3">
            <Button
              variant="ghost"
              size="md"
              className="w-full"
              onClick={onContinuePreview}
              icon={canReturnToWorkspace ? <ArrowLeft className="w-4 h-4" /> : undefined}
            >
              {canReturnToWorkspace ? t.login.backToWorkspace : t.login.continuePreview}
            </Button>

            <div className="rounded-[10px] bg-highlight-soft border border-highlight-border px-4 py-3 text-xs text-highlight-ink font-medium leading-relaxed">
              {t.common.noTaxNote}
            </div>
          </div>
          </div>
        </div>
      </main>
    </div>
  );
}
