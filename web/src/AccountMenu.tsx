import { useEffect, useRef, useState } from 'react';
import { CircleHelp, LogOut, Mail, Moon, Sun, UserRound } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { Lang, Translate } from './i18n';
import { LanguageMenu } from './LanguageMenu';
import { tutorialLabels } from './tutorial';

const supportEmail = 'juno980220@naver.com';

type Props = {
  user: User | null;
  lang: Lang;
  theme: string;
  t: Translate;
  busy: boolean;
  tutorialDisabled: boolean;
  serviceAdmin?: boolean;
  onLang: (lang: Lang) => void;
  onTheme: (theme: 'dark' | 'light') => void;
  onLogin: () => void;
  onLogout: () => void;
  onTutorial: () => void;
};
export function AccountMenu({
  user,
  serviceAdmin,
  lang,
  theme,
  t,
  busy,
  tutorialDisabled,
  onLang,
  onTheme,
  onLogin,
  onLogout,
  onTutorial,
}: Props) {
  const [open, setOpen] = useState(false),
    root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  return (
    <div
      className="account-menu"
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        className="account-trigger"
        type="button"
        ref={trigger}
        title={t('account')}
        aria-label={t('account')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="account-avatar">
          {user?.photoURL ? (
            <img src={user.photoURL} referrerPolicy="no-referrer" alt="" />
          ) : (
            <UserRound size={19} />
          )}
        </span>
      </button>
      {open && (
        <div className="account-popover" role="dialog" aria-label={t('account')}>
          {user && (
            <div className="account-profile">
              <strong>{user.displayName || user.email}</strong>
              <span>{user.email}</span>
              {serviceAdmin && <small className="account-admin-badge">{t('serviceAdmin')}</small>}
            </div>
          )}
          <LanguageMenu value={lang} onChange={onLang} />
          <div className="account-theme">
            <span>{t('theme')}</span>
            <div role="group" aria-label={t('theme')}>
              <button
                type="button"
                aria-label={t('lightTheme')}
                title={t('lightTheme')}
                aria-pressed={theme === 'light'}
                onClick={() => onTheme('light')}
              >
                <Sun size={16} />
              </button>
              <button
                type="button"
                aria-label={t('darkTheme')}
                title={t('darkTheme')}
                aria-pressed={theme === 'dark'}
                onClick={() => onTheme('dark')}
              >
                <Moon size={16} />
              </button>
            </div>
          </div>
          <div className="account-separator" />
          <button
            className="account-action"
            type="button"
            disabled={tutorialDisabled}
            onClick={() => {
              setOpen(false);
              trigger.current?.focus();
              onTutorial();
            }}
          >
            <CircleHelp size={16} />
            <span>{tutorialLabels[lang].name}</span>
          </button>
          <a className="account-action account-contact" href={`mailto:${supportEmail}`}>
            <Mail size={16} />
            <span>
              {t('contact')}
              <span className="account-contact-email">{supportEmail}</span>
            </span>
          </a>
          <div className="account-separator" />
          <button
            className="account-action"
            type="button"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              user ? onLogout() : onLogin();
            }}
          >
            {user ? <LogOut size={16} /> : <UserRound size={16} />}
            <span>{t(user ? 'logout' : 'login')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
