import { translate, translateError } from '../i18n/translations';
import { KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CaretRight,
  Folder,
  FolderPlus,
  MagnifyingGlass,
  X,
} from '@phosphor-icons/react';
import {
  getBreadcrumbSegments,
  getDirectChildDirs,
  isVirtualInboxDir,
  searchFolders,
} from '../lib/folder-picker';
import { getParentDir } from '../lib/storage';

interface FolderPickerProps {
  dirs: string[];
  currentDir: string;
  rootLabel: string;
  inboxDir?: string;
  allowCreateSubfolder?: boolean;
  autoFocusFilter?: boolean;
  busy?: boolean;
  onChangeDir: (nextDir: string) => void;
  onCreateSubfolder?: (parentDir: string, folderName: string) => Promise<string>;
  onInlineCreateOpenChange?: (open: boolean) => void;
  onConfirmShortcut?: () => void;
  onEscape?: () => void;
}

export function FolderPicker({
  dirs,
  currentDir,
  rootLabel,
  inboxDir = '',
  allowCreateSubfolder = true,
  autoFocusFilter = false,
  busy = false,
  onChangeDir,
  onCreateSubfolder,
  onInlineCreateOpenChange,
  onConfirmShortcut,
  onEscape,
}: FolderPickerProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Inline "+ Ny mapp här" state
  const [inlineOpen, setInlineOpen] = useState(false);
  const [inlineName, setInlineName] = useState('');
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [inlineBusy, setInlineBusy] = useState(false);

  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  const isSearching = query.trim().length > 0;

  const breadcrumbs = useMemo(
    () => getBreadcrumbSegments(currentDir, rootLabel),
    [currentDir, rootLabel],
  );

  const childDirs = useMemo(
    () => getDirectChildDirs(dirs, currentDir),
    [dirs, currentDir],
  );

  const searchHits = useMemo(
    () => (isSearching ? searchFolders(dirs, query, rootLabel, inboxDir) : []),
    [isSearching, dirs, query, rootLabel, inboxDir],
  );

  const currentIsVirtualInbox = useMemo(
    () => isVirtualInboxDir(currentDir, inboxDir, dirs),
    [currentDir, inboxDir, dirs],
  );

  const listLength = isSearching ? searchHits.length : childDirs.length;

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, currentDir]);

  useEffect(() => {
    if (autoFocusFilter) {
      filterInputRef.current?.focus();
    }
  }, [autoFocusFilter]);

  useEffect(() => {
    if (!allowCreateSubfolder && inlineOpen) {
      setInlineOpen(false);
      setInlineName('');
      setInlineError(null);
    }
  }, [allowCreateSubfolder, inlineOpen]);

  useEffect(() => {
    onInlineCreateOpenChange?.(inlineOpen);
  }, [inlineOpen, onInlineCreateOpenChange]);

  useEffect(() => {
    if (inlineOpen) {
      inlineInputRef.current?.focus();
    }
  }, [inlineOpen]);

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, currentDir, query]);

  const navigateTo = (nextDir: string) => {
    onChangeDir(nextDir);
    if (isSearching) {
      setQuery('');
    }
    setSelectedIndex(0);
  };

  const handleBack = () => {
    if (!currentDir || busy || inlineBusy) return;
    onChangeDir(getParentDir(currentDir));
  };

  const handleFilterKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      onConfirmShortcut?.();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (query) {
        setQuery('');
      } else {
        onEscape?.();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (listLength > 0) {
        setSelectedIndex((i) => Math.min(i + 1, listLength - 1));
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (listLength > 0) {
        setSelectedIndex((i) => Math.max(0, i - 1));
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (isSearching) {
        const hit = searchHits[selectedIndex];
        if (hit) {
          navigateTo(hit.path);
        }
      } else {
        const child = childDirs[selectedIndex];
        if (child) {
          navigateTo(child.path);
        }
      }
    }
  };

  const handleCloseInline = () => {
    if (inlineBusy) return;
    setInlineOpen(false);
    setInlineName('');
    setInlineError(null);
  };

  const handleInlineCreate = async () => {
    if (!onCreateSubfolder || inlineBusy || busy) return;
    const trimmed = inlineName.trim();
    if (!trimmed) {
      setInlineError(translate('folderPicker.enterAFolderName'));
      return;
    }
    setInlineBusy(true);
    setInlineError(null);
    try {
      const createdPath = await onCreateSubfolder(currentDir, trimmed);
      setInlineOpen(false);
      setInlineName('');
      setInlineError(null);
      setQuery('');
      onChangeDir(createdPath);
    } catch (err) {
      setInlineError(translateError(err, translate('folderPicker.couldNotCreateTheFolder')));
    } finally {
      setInlineBusy(false);
    }
  };

  const handleInlineKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      handleCloseInline();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      void handleInlineCreate();
    }
  };

  const disabled = busy || inlineBusy;

  return (
    <div className="folder-picker">
      <div className="folder-picker-search-box">
        <MagnifyingGlass size={14} weight="regular" className="folder-picker-search-icon" aria-hidden="true" />
        <input
          ref={filterInputRef}
          type="text"
          className="folder-picker-search-input"
          placeholder={translate('folderPicker.filterFolders')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleFilterKeyDown}
          disabled={disabled}
          aria-label={translate('folderPicker.filterFolders2')}
        />
        {query && !disabled && (
          <button
            type="button"
            className="folder-picker-clear-btn"
            onClick={() => {
              setQuery('');
              filterInputRef.current?.focus();
            }}
            aria-label={translate('folderPicker.clearFilters')}
            title={translate('folderPicker.clearFilters')}
          >
            <X size={12} weight="bold" />
          </button>
        )}
      </div>

      {!isSearching && (
        <div className="folder-picker-nav">
          {currentDir !== '' && (
            <button
              type="button"
              className="folder-picker-back-btn"
              onClick={handleBack}
              disabled={disabled}
              aria-label={translate('folderPicker.goUpOneLevel')}
              title={translate('folderPicker.goUpOneLevel')}
            >
              <ArrowLeft size={14} weight="regular" />
            </button>
          )}
          <nav className="folder-picker-breadcrumbs" aria-label={translate('folderPicker.currentFolder')}>
            {breadcrumbs.map((seg, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <span key={seg.path || '__root__'} className="folder-picker-crumb-wrap">
                  {idx > 0 && (
                    <span className="folder-picker-crumb-sep" aria-hidden="true">
                      /
                    </span>
                  )}
                  <button
                    type="button"
                    className={`folder-picker-crumb-btn ${isLast ? 'is-current' : ''}`}
                    disabled={disabled || isLast}
                    onClick={() => onChangeDir(seg.path)}
                    title={seg.path || rootLabel}
                  >
                    {seg.label}
                  </button>
                  {isLast && currentIsVirtualInbox && (
                    <span className="folder-picker-virtual-hint">{translate('folderPicker.createdAsNeeded')}</span>
                  )}
                </span>
              );
            })}
          </nav>
        </div>
      )}

      <div className="folder-picker-list-wrap">
        {isSearching ? (
          searchHits.length === 0 ? (
            <div className="folder-picker-empty">{translate('folderPicker.noFoldersMatch')}{query.trim()}”.</div>
          ) : (
            <ul className="folder-picker-list" role="listbox" aria-label={translate('folderPicker.matchingFolders')}>
              {searchHits.map((hit, idx) => {
                const isSelected = idx === selectedIndex;
                return (
                  <li key={hit.path || '__root__'}>
                    <button
                      ref={isSelected ? activeItemRef : null}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`folder-picker-row ${isSelected ? 'is-selected' : ''}`}
                      disabled={disabled}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => navigateTo(hit.path)}
                    >
                      <Folder
                        size={15}
                        weight={isSelected ? 'duotone' : 'regular'}
                        className="folder-picker-row-icon"
                        aria-hidden="true"
                      />
                      <span className="folder-picker-row-text">
                        <span className="folder-picker-row-name">
                          {hit.name}
                          {hit.isVirtual && (
                            <span className="folder-picker-virtual-hint"> {translate('folderPicker.createdAsNeeded')}</span>
                          )}
                        </span>
                        {!hit.isRoot && (
                          <span className="folder-picker-row-parent">
                            {hit.parent ? `${rootLabel} / ${hit.parent.split('/').join(' / ')}` : rootLabel}
                          </span>
                        )}
                      </span>
                      <CaretRight
                        size={12}
                        weight="bold"
                        className="folder-picker-row-caret"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        ) : childDirs.length === 0 ? (
          <div className="folder-picker-empty">{translate('folderPicker.noSubfolders')}</div>
        ) : (
          <ul className="folder-picker-list" role="listbox" aria-label={translate('folderPicker.subfolders')}>
            {childDirs.map((child, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <li key={child.path}>
                  <button
                    ref={isSelected ? activeItemRef : null}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`folder-picker-row ${isSelected ? 'is-selected' : ''}`}
                    disabled={disabled}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => navigateTo(child.path)}
                  >
                    <Folder
                      size={15}
                      weight={isSelected ? 'duotone' : 'regular'}
                      className="folder-picker-row-icon"
                      aria-hidden="true"
                    />
                    <span className="folder-picker-row-name">{child.name}</span>
                    <CaretRight
                      size={12}
                      weight="bold"
                      className="folder-picker-row-caret"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {allowCreateSubfolder && onCreateSubfolder && (
        <div className="folder-picker-create-bar">
          {inlineOpen ? (
            <div className="folder-picker-inline-form">
              <div className="folder-picker-inline-row">
                <input
                  ref={inlineInputRef}
                  type="text"
                  className="text-input folder-picker-inline-input"
                  placeholder={translate('folderPicker.newSubfolder')}
                  value={inlineName}
                  onChange={(e) => {
                    setInlineName(e.target.value);
                    if (inlineError) setInlineError(null);
                  }}
                  onKeyDown={handleInlineKeyDown}
                  disabled={inlineBusy || busy}
                  aria-label={translate('folderPicker.newSubfolderName')}
                />
                <button
                  type="button"
                  className="btn btn-primary folder-picker-inline-btn"
                  disabled={inlineBusy || busy || !inlineName.trim()}
                  onClick={() => void handleInlineCreate()}
                >
                  {inlineBusy ? translate('createItemModal.creating') : translate('folderPicker.create')}
                </button>
                <button
                  type="button"
                  className="btn folder-picker-inline-btn"
                  disabled={inlineBusy}
                  onClick={handleCloseInline}
                >
                  {translate('workspace.cancel')}
                </button>
              </div>
              {inlineError && (
                <div className="folder-picker-inline-error" role="alert">
                  {inlineError}
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="folder-picker-new-btn"
              disabled={disabled}
              onClick={() => {
                setInlineOpen(true);
                setInlineName('');
                setInlineError(null);
              }}
            >
              <FolderPlus size={14} weight="regular" />
              <span>{translate('folderPicker.newFolderHere')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
