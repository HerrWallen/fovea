import { getActiveLanguage } from '../i18n/translations';
import { ArrowSquareOut, DownloadSimple, WarningCircle } from '@phosphor-icons/react';
import { formatFileSize } from '../lib/file-types';
import { FileTypeIcon } from './FileTypeIcon';

interface FileCardProps {
  fileName: string;
  filePath?: string;
  size?: number;
  reason?: string;
  isError?: boolean;
  primaryLabel: string;
  primaryKind?: 'open' | 'download';
  primaryHref?: string;
  onPrimaryAction?: () => void;
  secondaryLabel?: string;
  secondaryHref?: string;
  onSecondaryAction?: () => void;
}

export function FileCard({
  fileName,
  filePath,
  size,
  reason,
  isError = false,
  primaryLabel,
  primaryKind = 'open',
  primaryHref,
  onPrimaryAction,
  secondaryLabel,
  secondaryHref,
  onSecondaryAction,
}: FileCardProps) {
  const sizeLabel = formatFileSize(size, getActiveLanguage());
  const PrimaryIcon = primaryKind === 'download' ? DownloadSimple : ArrowSquareOut;

  return (
    <div className="file-card-stage">
      <div className={`file-card ${isError ? 'is-error' : ''}`}>
        <div className="file-card-icon-wrap" aria-hidden="true">
          {isError ? (
            <WarningCircle size={32} weight="duotone" className="file-card-warn-icon" />
          ) : (
            <FileTypeIcon fileName={fileName} size={32} isActive />
          )}
        </div>

        <div className="file-card-info">
          <div className="file-card-name" title={filePath || fileName}>
            {fileName}
          </div>
          {sizeLabel && <div className="file-card-size">{sizeLabel}</div>}
          {reason && <div className="file-card-reason">{reason}</div>}
        </div>

        <div className="file-card-actions">
          {primaryHref ? (
            <a
              href={primaryHref}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary file-card-btn"
              download={primaryKind === 'download' ? fileName : undefined}
            >
              <PrimaryIcon size={15} weight="regular" />
              <span>{primaryLabel}</span>
            </a>
          ) : onPrimaryAction ? (
            <button
              type="button"
              className="btn btn-primary file-card-btn"
              onClick={onPrimaryAction}
            >
              <PrimaryIcon size={15} weight="regular" />
              <span>{primaryLabel}</span>
            </button>
          ) : null}

          {secondaryHref ? (
            <a
              href={secondaryHref}
              target="_blank"
              rel="noopener noreferrer"
              className="btn file-card-btn"
            >
              <span>{secondaryLabel}</span>
            </a>
          ) : onSecondaryAction && secondaryLabel ? (
            <button type="button" className="btn file-card-btn" onClick={onSecondaryAction}>
              <span>{secondaryLabel}</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
