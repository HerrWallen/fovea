import { FormEvent, useState } from 'react';
import { login } from '../api';
import { SimpLogo } from './SimpLogo';

interface LoginFormProps {
  title?: string;
  subtitle?: string;
  onSuccess: (username: string) => void;
  onCancel?: () => void;
}

export function LoginForm({
  title = 'Logga in',
  subtitle = 'Logga in för att komma åt dina anteckningar.',
  onSuccess,
  onCancel,
}: LoginFormProps) {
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
      setError(err instanceof Error ? err.message : 'Inloggningen misslyckades.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-card">
      <div className="login-header">
        <SimpLogo size={36} />
        <h1 className="login-title">{title}</h1>
        {subtitle && <p className="login-subtitle">{subtitle}</p>}
      </div>

      <form className="login-form" onSubmit={(e) => void handleSubmit(e)}>
        <label className="login-field">
          <span>Användarnamn</span>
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
          <span>Lösenord</span>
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
            {error}
          </div>
        )}

        <div className="login-actions">
          <button type="submit" className="btn btn-primary login-submit" disabled={submitting}>
            {submitting ? 'Loggar in…' : 'Logga in'}
          </button>
          {onCancel && (
            <button type="button" className="btn" onClick={onCancel} disabled={submitting}>
              Avbryt
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
