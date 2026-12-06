import { translate } from '../i18n/translations';
import { useEffect, useState } from 'react';
import { X } from '@phosphor-icons/react';

interface ImageLightboxProps {
  src: string;
  alt: string;
  onClose: () => void;
}

export function ImageLightbox({ src, alt, onClose }: ImageLightboxProps) {
  const [zoomed100, setZoomed100] = useState(false);

  // Lock background page scroll while lightbox is open
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  // Close on Escape without propagating to focusMode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return (
    <div
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={alt ? `Bildvisning: ${alt}` : translate('imageLightbox.imageViewer')}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <button
        type="button"
        className="lightbox-close-btn"
        aria-label={translate('imageLightbox.closeImageViewer')}
        title={translate('aiPromptBar.closeEsc')}
        onClick={onClose}
      >
        <X size={19} weight="regular" />
      </button>

      <div
        className={`lightbox-stage ${zoomed100 ? 'is-zoomed' : ''}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            onClose();
          }
        }}
      >
        <img
          src={src}
          alt={alt}
          className={`lightbox-image ${zoomed100 ? 'is-zoomed' : 'is-fit'}`}
          title={zoomed100 ? translate('imageLightbox.clickToFitTheWindow') : translate('imageLightbox.clickFor100Size')}
          onClick={(e) => {
            e.stopPropagation();
            setZoomed100((z) => !z);
          }}
        />
      </div>

      {alt && (
        <div className="lightbox-caption" title={alt}>
          {alt}
        </div>
      )}
    </div>
  );
}
