import type { Ref } from 'react';
import { useI18n } from '../i18n';
import './FoveaLogo.css';

interface FoveaLogoProps {
  size?: 'large' | 'compact' | 'icon';
  onIconActivate?: () => void;
  iconButtonRef?: Ref<HTMLButtonElement>;
  iconAriaLabel?: string;
}

export function FoveaLogo({
  size = 'large',
  onIconActivate,
  iconButtonRef,
  iconAriaLabel,
}: FoveaLogoProps) {
  const { t } = useI18n();
  const name = t('app.name');
  const tagline = t('app.tagline');

  const iconSvg = (
    <svg className="fovea-logo__icon" viewBox="0 0 40 40" aria-hidden="true">
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M32.45,14.45 C33.15,13.65 34.05,12.80 35.10,12.25 C36.35,11.60 37.45,12.25 37.98,13.65 C38.65,15.55 39.00,17.68 39.00,19.90 C39.00,30.12 30.72,38.40 20.50,38.40 C10.28,38.40 2.00,30.12 2.00,19.90 C2.00,9.68 10.28,1.40 20.50,1.40 C23.80,1.40 26.90,2.28 29.55,3.82 C30.35,4.28 30.55,5.30 30.10,6.25 C29.35,7.85 27.65,9.05 24.55,10.88 L14.35,16.82 C11.15,18.78 10.12,23.02 12.10,26.25 C12.70,27.22 13.48,28.00 14.42,28.55 C14.62,26.55 15.72,24.62 17.65,23.45 L20.15,21.98 C21.25,21.35 22.10,21.70 22.58,22.62 C24.22,25.75 28.18,26.82 31.28,24.92 C34.22,23.10 35.15,19.22 33.32,16.28 C32.92,15.64 32.10,14.85 32.45,14.45 Z"
      />
    </svg>
  );

  return (
    <span
      className={`fovea-logo fovea-logo--${size}`}
      role={onIconActivate ? undefined : 'img'}
      aria-label={onIconActivate ? undefined : size === 'icon' ? name : `${name} — ${tagline}`}
    >
      {onIconActivate ? (
        <button
          ref={iconButtonRef}
          type="button"
          className="fovea-logo__icon-btn"
          onClick={onIconActivate}
          aria-label={iconAriaLabel ?? name}
        >
          {iconSvg}
        </button>
      ) : (
        iconSvg
      )}
      {size !== 'icon' && (
        <span className="fovea-logo__text" aria-hidden={onIconActivate ? undefined : 'true'}>
          <span className="fovea-logo__name">{name}</span>
          <span className="fovea-logo__tagline">
            {size === 'large'
              ? Array.from(tagline, (character, index) => <span key={index}>{character}</span>)
              : tagline}
          </span>
        </span>
      )}
    </span>
  );
}
