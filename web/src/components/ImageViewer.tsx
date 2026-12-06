import { translate } from '../i18n/translations';
import { useEffect, useRef, useState } from 'react';
import { ArrowsIn, MagnifyingGlassMinus, MagnifyingGlassPlus } from '@phosphor-icons/react';
import { buildAssetUrl } from '../api';
import { FileCard } from './FileCard';

interface ImageViewerProps {
  filePath: string;
  fileName: string;
  size?: number;
  cacheKey?: string;
  isDesktopApp: boolean;
  onDimensionsChange?: (dims: { width: number; height: number } | null) => void;
  onOpenInDefaultApp?: () => void;
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

function getTouchDistance(touches: React.TouchList): number {
  const dx = touches[0].clientX - touches[1].clientX;
  const dy = touches[0].clientY - touches[1].clientY;
  return Math.hypot(dx, dy);
}

export function ImageViewer({
  filePath,
  fileName,
  size,
  cacheKey,
  isDesktopApp,
  onDimensionsChange,
  onOpenInDefaultApp,
}: ImageViewerProps) {
  const [zoomMode, setZoomMode] = useState<'fit' | 'scale'>('fit');
  const [scale, setScale] = useState(1);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading');

  const stageRef = useRef<HTMLDivElement | null>(null);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartScaleRef = useRef<number>(1);
  const onDimensionsRef = useRef(onDimensionsChange);
  onDimensionsRef.current = onDimensionsChange;

  const src = buildAssetUrl(filePath, '', { version: cacheKey });

  // Reset viewer state cleanly whenever active image path or cache version changes
  useEffect(() => {
    setZoomMode('fit');
    setScale(1);
    setNaturalSize(null);
    setLoadState('loading');
    onDimensionsRef.current?.(null);
  }, [src]);

  const computeEffectiveFitScale = (): number => {
    const stage = stageRef.current;
    if (!stage || !naturalSize || naturalSize.width <= 0 || naturalSize.height <= 0) {
      return 1;
    }
    const availW = Math.max(100, stage.clientWidth - 48);
    const availH = Math.max(100, stage.clientHeight - 48);
    return Math.min(1, availW / naturalSize.width, availH / naturalSize.height);
  };

  const stepZoom = (direction: 1 | -1) => {
    const current = zoomMode === 'fit' ? computeEffectiveFitScale() : scale;
    if (direction > 0) {
      const next = ZOOM_STEPS.find((s) => s > current + 0.02) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      setZoomMode('scale');
      setScale(next);
    } else {
      const prev =
        [...ZOOM_STEPS].reverse().find((s) => s < current - 0.02) ?? ZOOM_STEPS[0];
      setZoomMode('scale');
      setScale(prev);
    }
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      pinchStartDistRef.current = getTouchDistance(e.touches);
      pinchStartScaleRef.current = zoomMode === 'fit' ? computeEffectiveFitScale() : scale;
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchStartDistRef.current !== null) {
      e.preventDefault();
      const dist = getTouchDistance(e.touches);
      const ratio = dist / Math.max(1, pinchStartDistRef.current);
      const nextScale = Math.max(0.25, Math.min(4, pinchStartScaleRef.current * ratio));
      setZoomMode('scale');
      setScale(Number(nextScale.toFixed(2)));
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) {
      pinchStartDistRef.current = null;
    }
  };

  if (loadState === 'error') {
    return (
      <FileCard
        fileName={fileName}
        filePath={filePath}
        size={size}
        reason={translate('imageViewer.theImageCouldNotBeRead')}
        isError
        primaryLabel={isDesktopApp ? translate('workspace.openInDefaultApp') : translate('workspace.download')}
        primaryKind={isDesktopApp ? 'open' : 'download'}
        primaryHref={isDesktopApp ? undefined : buildAssetUrl(filePath, '', { download: true })}
        onPrimaryAction={isDesktopApp ? onOpenInDefaultApp : undefined}
      />
    );
  }

  const zoomPercentLabel =
    zoomMode === 'fit' ? translate('imageViewer.fit') : `${Math.round(scale * 100)} %`;

  const imgStyle: React.CSSProperties | undefined =
    zoomMode === 'scale' && naturalSize && naturalSize.width > 0
      ? {
          width: `${Math.round(naturalSize.width * scale)}px`,
          height: `${Math.round(naturalSize.height * scale)}px`,
          maxWidth: 'none',
          maxHeight: 'none',
        }
      : zoomMode === 'scale'
        ? {
            transform: `scale(${scale})`,
            transformOrigin: 'center center',
          }
        : undefined;

  return (
    <div className="image-viewer-root">
      <div className="image-viewer-controls" role="toolbar" aria-label={translate('imageViewer.imageZoom')}>
        <button
          type="button"
          className="sm-icon-btn"
          title={translate('imageViewer.zoomOut')}
          aria-label={translate('imageViewer.zoomOut')}
          onClick={() => stepZoom(-1)}
        >
          <MagnifyingGlassMinus size={15} weight="regular" />
        </button>
        <button
          type="button"
          className={`image-zoom-btn ${zoomMode === 'fit' ? 'is-active' : ''}`}
          aria-pressed={zoomMode === 'fit'}
          title={translate('imageViewer.fitToWindow')}
          onClick={() => {
            setZoomMode('fit');
            setScale(1);
          }}
        >
          <ArrowsIn size={13} weight="regular" />
          <span>{translate('imageViewer.fit')}</span>
        </button>
        <button
          type="button"
          className={`image-zoom-btn ${zoomMode === 'scale' && Math.abs(scale - 1) < 0.01 ? 'is-active' : ''}`}
          aria-pressed={zoomMode === 'scale' && Math.abs(scale - 1) < 0.01}
          title={translate('imageViewer.actualSize')}
          onClick={() => {
            setZoomMode('scale');
            setScale(1);
          }}
        >
          100 %
        </button>
        <button
          type="button"
          className="sm-icon-btn"
          title={translate('desktopSidebar.zoomIntoFolder')}
          aria-label={translate('desktopSidebar.zoomIntoFolder')}
          onClick={() => stepZoom(1)}
        >
          <MagnifyingGlassPlus size={15} weight="regular" />
        </button>
        <span className="image-zoom-status" aria-live="polite">
          {zoomPercentLabel}
        </span>
      </div>

      <div
        ref={stageRef}
        className={`image-viewer-stage ${zoomMode === 'fit' ? 'is-fit' : 'is-scaled'}`}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        <img
          key={src}
          src={src}
          alt={fileName}
          className={`image-viewer-img ${zoomMode === 'fit' ? 'is-fit' : 'is-scaled'}`}
          style={imgStyle}
          draggable={false}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.getAttribute('src') !== src) return;
            const dims = {
              width: img.naturalWidth,
              height: img.naturalHeight,
            };
            setNaturalSize(dims);
            setLoadState('loaded');
            onDimensionsRef.current?.(dims);
          }}
          onError={(e) => {
            if (e.currentTarget.getAttribute('src') !== src) return;
            setLoadState('error');
            onDimensionsRef.current?.(null);
          }}
        />
      </div>
    </div>
  );
}
