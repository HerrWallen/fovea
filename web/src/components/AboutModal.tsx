import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowSquareOut, Check, Copy, X } from '@phosphor-icons/react';
import { useI18n } from '../i18n';
import {
  ABOUT_LINKS,
  OPEN_SOURCE_PROJECTS,
  advanceEasterEggCount,
  formatVersionInfo,
  parseChangelogForVersion,
} from '../lib/about';
import { openExternalUrl } from '../lib/desktop';
import easterEggCat from '../assets/easter-egg.webp';
import { FoveaLogo } from './FoveaLogo';
import { SidePanel } from './SidePanel';
import './AboutModal.css';

type AboutTab = 'about' | 'whats-new' | 'open-source';

interface AboutModalProps {
  open: boolean;
  skipExitAnimation?: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  isDesktopApp: boolean;
  version?: string;
  changelogMarkdown?: string;
}

export function AboutModal({
  open,
  skipExitAnimation,
  anchorRef,
  onClose,
  isDesktopApp,
  version = __APP_VERSION__,
  changelogMarkdown = __APP_CHANGELOG__,
}: AboutModalProps) {
  const titleId = useId();
  const handleEscapeRef = useRef<() => boolean>(() => false);

  const handleEscape = useCallback(() => handleEscapeRef.current(), []);

  return (
    <SidePanel
      open={open}
      skipExitAnimation={skipExitAnimation}
      anchorRef={anchorRef}
      onClose={onClose}
      onEscape={handleEscape}
      ariaLabelledBy={titleId}
      className="about-panel"
    >
      <AboutModalBody
        titleId={titleId}
        onClose={onClose}
        isDesktopApp={isDesktopApp}
        version={version}
        changelogMarkdown={changelogMarkdown}
        handleEscapeRef={handleEscapeRef}
      />
    </SidePanel>
  );
}

interface AboutModalBodyProps {
  titleId: string;
  onClose: () => void;
  isDesktopApp: boolean;
  version: string;
  changelogMarkdown: string;
  handleEscapeRef: React.MutableRefObject<() => boolean>;
}

function AboutModalBody({
  titleId,
  onClose,
  isDesktopApp,
  version,
  changelogMarkdown,
  handleEscapeRef,
}: AboutModalBodyProps) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<AboutTab>('about');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const [easterEggCount, setEasterEggCount] = useState(0);
  const [showEasterEgg, setShowEasterEgg] = useState(false);

  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const eyeButtonRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const changelogItems = useMemo(
    () => parseChangelogForVersion(changelogMarkdown, version),
    [changelogMarkdown, version],
  );

  useEffect(() => {
    closeButtonRef.current?.focus();
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const closeEasterEgg = useCallback(() => {
    setShowEasterEgg(false);
    requestAnimationFrame(() => {
      eyeButtonRef.current?.focus();
    });
  }, []);

  useEffect(() => {
    handleEscapeRef.current = () => {
      if (showEasterEgg) {
        closeEasterEgg();
        return true;
      }
      return false;
    };
    return () => {
      handleEscapeRef.current = () => false;
    };
  }, [showEasterEgg, closeEasterEgg, handleEscapeRef]);

  const handleEyeActivate = () => {
    const { nextCount, triggered } = advanceEasterEggCount(easterEggCount);
    setEasterEggCount(nextCount);
    if (triggered) {
      setShowEasterEgg(true);
    }
  };

  const handleCopyVersionInfo = async () => {
    const info = formatVersionInfo(version, isDesktopApp);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(info);
      setCopyState('copied');
      copyTimerRef.current = window.setTimeout(() => {
        setCopyState('idle');
        copyTimerRef.current = null;
      }, 2200);
    } catch {
      setCopyState('error');
    }
  };

  const handleExternalLinkClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    url: string,
  ) => {
    if (isDesktopApp) {
      event.preventDefault();
      void openExternalUrl(url);
    }
  };

  return (
    <>
      <div className="about-modal__top">
          <h2 id={titleId} className="about-modal__sr-only">
            {t('about.title')}
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            className="about-modal__close"
            onClick={onClose}
            aria-label={t('about.close')}
          >
            <X size={18} weight="bold" aria-hidden="true" />
          </button>
        </div>

        <div className="about-modal__hero">
          <FoveaLogo
            size="large"
            onIconActivate={handleEyeActivate}
            iconButtonRef={eyeButtonRef}
            iconAriaLabel={t('about.eyeIconLabel')}
          />
          <p className="about-modal__version">
            {t('toolbar.version')} {version}
          </p>
        </div>

        <div
          className="about-modal__tabs"
          role="tablist"
          aria-label={t('about.tabsLabel')}
        >
          <button
            type="button"
            role="tab"
            id="about-tab-about"
            aria-selected={activeTab === 'about'}
            aria-controls="about-panel-about"
            className={`about-modal__tab${activeTab === 'about' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('about')}
          >
            {t('about.tabAbout')}
          </button>
          <button
            type="button"
            role="tab"
            id="about-tab-whats-new"
            aria-selected={activeTab === 'whats-new'}
            aria-controls="about-panel-whats-new"
            className={`about-modal__tab${activeTab === 'whats-new' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('whats-new')}
          >
            {t('about.tabWhatsNew')}
          </button>
          <button
            type="button"
            role="tab"
            id="about-tab-open-source"
            aria-selected={activeTab === 'open-source'}
            aria-controls="about-panel-open-source"
            className={`about-modal__tab${activeTab === 'open-source' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('open-source')}
          >
            {t('about.tabOpenSource')}
          </button>
        </div>

        <div className="about-modal__body">
          {activeTab === 'about' && (
            <div
              id="about-panel-about"
              role="tabpanel"
              aria-labelledby="about-tab-about"
              className="about-modal__panel"
            >
              <p className="about-modal__description">{t('about.description')}</p>

              <dl className="about-modal__meta">
                <div className="about-modal__meta-row">
                  <dt>{t('about.licenseLabel')}</dt>
                  <dd>{t('about.licenseValue')}</dd>
                </div>
              </dl>

              <div className="about-modal__actions">
                <button
                  type="button"
                  className="btn about-modal__copy-btn"
                  onClick={handleCopyVersionInfo}
                >
                  {copyState === 'copied' ? (
                    <Check size={15} weight="bold" aria-hidden="true" />
                  ) : (
                    <Copy size={15} aria-hidden="true" />
                  )}
                  <span>
                    {copyState === 'copied'
                      ? t('about.copiedVersionInfo')
                      : t('about.copyVersionInfo')}
                  </span>
                </button>
              </div>

              {copyState === 'error' && (
                <p className="about-modal__copy-error" role="alert">
                  {t('about.copyFailed')}
                </p>
              )}

              <div className="about-modal__links">
                <a
                  href={ABOUT_LINKS.repository}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="about-modal__link"
                  onClick={(event) => handleExternalLinkClick(event, ABOUT_LINKS.repository)}
                >
                  <span>{t('about.githubRepo')}</span>
                  <ArrowSquareOut size={14} aria-hidden="true" />
                </a>
                <a
                  href={ABOUT_LINKS.issues}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="about-modal__link"
                  onClick={(event) => handleExternalLinkClick(event, ABOUT_LINKS.issues)}
                >
                  <span>{t('about.reportIssue')}</span>
                  <ArrowSquareOut size={14} aria-hidden="true" />
                </a>
              </div>
            </div>
          )}

          {activeTab === 'whats-new' && (
            <div
              id="about-panel-whats-new"
              role="tabpanel"
              aria-labelledby="about-tab-whats-new"
              className="about-modal__panel"
            >
              <h3 className="about-modal__subheading">
                {t('about.whatsNewHeading', { version })}
              </h3>
              {changelogItems.length > 0 ? (
                <ul className="about-modal__changelog-list">
                  {changelogItems.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              ) : (
                <p className="about-modal__empty">
                  {t('about.whatsNewEmpty', { version })}
                </p>
              )}
            </div>
          )}

          {activeTab === 'open-source' && (
            <div
              id="about-panel-open-source"
              role="tabpanel"
              aria-labelledby="about-tab-open-source"
              className="about-modal__panel"
            >
              <p className="about-modal__foss-intro">{t('about.fossIntro')}</p>
              <ul className="about-modal__foss-list">
                {OPEN_SOURCE_PROJECTS.map((project) => (
                  <li key={project.name} className="about-modal__foss-item">
                    <div className="about-modal__foss-main">
                      <a
                        href={project.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="about-modal__foss-link"
                        onClick={(event) => handleExternalLinkClick(event, project.url)}
                      >
                        <span>{project.name}</span>
                        <ArrowSquareOut size={13} aria-hidden="true" />
                      </a>
                      <span className="about-modal__foss-role">{t(project.roleKey)}</span>
                    </div>
                    <span className="about-modal__foss-license">{project.license}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {showEasterEgg && (
          <div
            className="about-modal__easter-egg"
            role="button"
            tabIndex={0}
            aria-label={t('about.easterEggClose')}
            onClick={closeEasterEgg}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                closeEasterEgg();
              }
            }}
          >
            <div className="about-modal__easter-egg-card">
              <img
                src={easterEggCat}
                alt={t('about.easterEggAlt')}
                className="about-modal__easter-egg-img"
              />
            </div>
          </div>
        )}
    </>
  );
}
