import { useI18n } from '../i18n';
import { FormEvent, useState } from 'react';
import { ApiError, login } from '../api';
import { FoveaLogo } from './FoveaLogo';

interface LoginFormProps {
  title?: string;
  subtitle?: string;
  onSuccess: (username: string) => void;
  onCancel?: () => void;
}

export function LoginForm({
  title,
  subtitle,
  onSuccess,
  onCancel,
}: LoginFormProps) {
  const { t, translateErrorCode } = useI18n();
  const description = subtitle ?? t('loginForm.signInToAccessYourNotes');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await login(username, password);
      setPassword('');
      onSuccess(res.username);
    } catch (err) {
      setError(err instanceof ApiError ? err.code : 'request_failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-card">
      <div className="login-header">
        <FoveaLogo />
        <h1 className="login-title">{title ?? t('login.title', { appName: t('app.name') })}</h1>
        {description && <p className="login-subtitle">{description}</p>}
      </div>

      <form className="login-form" onSubmit={(e) => void handleSubmit(e)}>
        <label className="login-field">
          <span>{t('login.username')}</span>
          <input
            type="text"
            name="username"
            autoComplete="username"
            className="text-input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            autoFocus
            disabled={submitting}
          />
        </label>

        <label className="login-field">
          <span>{t('login.password')}</span>
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            className="text-input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            disabled={submitting}
          />
        </label>

        {error && (
          <div className="login-error" role="alert">
            {translateErrorCode(error)}
          </div>
        )}

        <div className="login-actions">
          <button type="submit" className="btn btn-primary login-submit" disabled={submitting}>
            {submitting ? t('login.submitting') : t('login.submit')}
          </button>
          {onCancel && (
            <button type="button" className="btn" onClick={onCancel} disabled={submitting}>
              {t('workspace.cancel')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
