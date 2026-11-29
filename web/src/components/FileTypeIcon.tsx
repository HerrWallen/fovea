import { File, FileCode, FilePdf, FileText, Image } from '@phosphor-icons/react';
import { getFileExtension } from '../lib/file-types';

interface FileTypeIconProps {
  fileName: string;
  size?: number;
  isActive?: boolean;
  className?: string;
}

const CODE_ICON_EXTS = new Set(['.json', '.yaml', '.yml', '.csv']);
const IMAGE_ICON_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

export function FileTypeIcon({
  fileName,
  size = 14,
  isActive = false,
  className = '',
}: FileTypeIconProps) {
  const ext = getFileExtension(fileName).toLowerCase();
  const weight = isActive ? 'duotone' : 'regular';
  const isNonMd = ext !== '.md';
  const classes = [className, isNonMd ? 'is-secondary-file-icon' : '', isActive ? 'is-active-file-icon' : '']
    .filter(Boolean)
    .join(' ');

  if (ext === '.md') {
    return <FileText size={size} weight={weight} className={classes} aria-hidden="true" />;
  }
  if (IMAGE_ICON_EXTS.has(ext)) {
    return <Image size={size} weight={weight} className={classes} aria-hidden="true" />;
  }
  if (ext === '.pdf') {
    return <FilePdf size={size} weight={weight} className={classes} aria-hidden="true" />;
  }
  if (CODE_ICON_EXTS.has(ext)) {
    return <FileCode size={size} weight={weight} className={classes} aria-hidden="true" />;
  }
  return <File size={size} weight={weight} className={classes} aria-hidden="true" />;
}
