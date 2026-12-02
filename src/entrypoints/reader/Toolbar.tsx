import { useEffect, useRef, useState } from 'preact/hooks';
import { t, type MessageKey } from '../../lib/i18n';
import type { Spread, Zoom } from '../../lib/reader/view-state';
import type { ViewerStatus } from '../../lib/reader/viewer';
import { ZOOM_LEVELS, zoomPercent } from '../../lib/reader/zoom';
import type { ReaderTheme } from '../../lib/storage/settings';
import {
  AutoTheme,
  CaretDown,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  Gear,
  Layout,
  Minus,
  Moon,
  OutlineIcon,
  Plus,
  Region,
  Search,
  Sun,
} from './icons';
import { Menu, type MenuItem } from './Menu';

/** A toolbar button that switches a part of the page on and off. */
export interface ToolbarToggle {
  on: boolean;
  onToggle: () => void;
}

interface Props {
  /** File name of the open document; null when nothing is open. */
  docName: string | null;
  /** Page, zoom and layout of the open document; null when nothing is open. */
  status: ViewerStatus | null;
  theme: ReaderTheme;
  onPage: (page: number) => void;
  onPreviousPage: () => void;
  onNextPage: () => void;
  onZoomStep: (direction: 1 | -1) => void;
  onZoom: (zoom: Zoom) => void;
  onSpread: (spread: Spread) => void;
  onTheme: () => void;
  /** The crosshair mode of "Select region" is on. */
  regionMode: boolean;
  onRegion: () => void;
  /** Saved side questions are marked on the pages. */
  showMarks: boolean;
  onShowMarks: () => void;
  /** The find bar. The button is there when the page provides it (the reader always does). */
  find?: ToolbarToggle;
  /** The outline sidebar, likewise. */
  outline?: ToolbarToggle;
  /** "Keyboard shortcuts" in the layout menu, likewise. */
  onShortcuts?: () => void;
  onOpen: () => void;
  onSettings: () => void;
  /** A menu choice or page entry is finished: give the keyboard back to the document. */
  onDone: () => void;
}

const percent = (factor: number): string => t('readerZoomPercent', String(zoomPercent(factor)));

const zoomItems = (): Array<MenuItem<Zoom>> => [
  { value: 'auto', label: t('readerZoomAuto') },
  { value: 'page-width', label: t('readerZoomFitWidth') },
  { value: 'page-fit', label: t('readerZoomFitPage') },
  ...ZOOM_LEVELS.map((level, index) => ({
    value: level,
    label: percent(level),
    separated: index === 0,
  })),
];

const spreadItems = (): Array<MenuItem<Spread>> => [
  { value: 'single', label: t('readerViewSingle') },
  { value: 'double', label: t('readerViewDouble') },
  { value: 'cover', label: t('readerViewCover') },
];

const THEME_LABELS: Record<ReaderTheme, MessageKey> = {
  system: 'readerThemeSystem',
  light: 'readerThemeLight',
  dark: 'readerThemeDark',
};

/**
 * The reader's own slim toolbar. Layout: document name on the left, page and zoom controls in
 * the middle, layout, theme, open and settings on the right. The outline button stands before
 * the name; search sits at the start of the right group.
 */
export function Toolbar(props: Props) {
  const { docName, status, theme } = props;
  const none = status === null;

  return (
    <header
      class="rd-toolbar"
      role="toolbar"
      // A mouse click on the toolbar must not take focus (or the text selection) away from the
      // document: scrolling keys keep working right after a click. Keyboard users still reach
      // every control with Tab. The page field is the exception, it has to take focus.
      onMouseDown={(event) => {
        if (!(event.target as Element).closest('input')) event.preventDefault();
      }}
    >
      <div class="rd-group rd-start">
        {props.outline && (
          <IconButton
            label={t('readerOutline')}
            disabled={none}
            pressed={props.outline.on}
            onClick={props.outline.onToggle}
          >
            <OutlineIcon />
          </IconButton>
        )}
        <span class="rd-name" title={docName ?? undefined} aria-label={t('readerDocumentName')}>
          {docName ?? ''}
        </span>
      </div>

      <div class="rd-group rd-center">
        <IconButton
          label={t('readerPreviousPage')}
          disabled={none || status.page <= 1}
          onClick={props.onPreviousPage}
        >
          <ChevronUp />
        </IconButton>
        <IconButton
          label={t('readerNextPage')}
          disabled={none || status.page >= status.pageCount}
          onClick={props.onNextPage}
        >
          <ChevronDown />
        </IconButton>
        <PageField
          page={status?.page ?? null}
          pageCount={status?.pageCount ?? null}
          onCommit={(page) => {
            props.onPage(page);
            props.onDone();
          }}
          onCancel={props.onDone}
        />

        <span class="rd-divider" aria-hidden="true" />

        <IconButton label={t('readerZoomOut')} disabled={none} onClick={() => props.onZoomStep(-1)}>
          <Minus />
        </IconButton>
        <Menu<Zoom>
          label={t('readerZoomMenu')}
          buttonClass="rd-zoom-button"
          items={zoomItems()}
          selected={status?.zoom}
          disabled={none}
          onSelect={(zoom) => {
            props.onZoom(zoom);
            props.onDone();
          }}
        >
          <span class="rd-zoom-value">{status ? percent(status.zoomFactor) : ''}</span>
          <CaretDown />
        </Menu>
        <IconButton label={t('readerZoomIn')} disabled={none} onClick={() => props.onZoomStep(1)}>
          <Plus />
        </IconButton>
      </div>

      <div class="rd-group rd-end">
        {props.find && (
          <IconButton
            label={t('readerFind')}
            disabled={none}
            pressed={props.find.on}
            onClick={props.find.onToggle}
          >
            <Search />
          </IconButton>
        )}
        <IconButton
          label={t('readerSelectRegion')}
          disabled={none}
          pressed={props.regionMode}
          onClick={props.onRegion}
        >
          <Region />
        </IconButton>
        <Menu<Spread>
          label={t('readerViewMenu')}
          items={spreadItems()}
          selected={status?.spread}
          disabled={none}
          onSelect={(spread) => {
            props.onSpread(spread);
            props.onDone();
          }}
          checks={[
            {
              label: t('readerShowMarks'),
              checked: props.showMarks,
              onToggle: () => {
                props.onShowMarks();
                props.onDone();
              },
            },
          ]}
          actions={
            props.onShortcuts
              ? [{ label: t('readerShortcuts'), onSelect: props.onShortcuts }]
              : undefined
          }
        >
          <Layout double={!!status && status.spread !== 'single'} />
          <CaretDown />
        </Menu>
        <IconButton label={t(THEME_LABELS[theme])} onClick={props.onTheme}>
          {theme === 'system' ? <AutoTheme /> : theme === 'dark' ? <Moon /> : <Sun />}
        </IconButton>
        <IconButton label={t('readerOpenPdf')} onClick={props.onOpen}>
          <FolderOpen />
        </IconButton>
        <IconButton label={t('readerSettings')} onClick={props.onSettings}>
          <Gear />
        </IconButton>
      </div>
    </header>
  );
}

function IconButton(props: {
  label: string;
  disabled?: boolean;
  /** For a button that switches a mode on and off: whether it is on. */
  pressed?: boolean;
  onClick: () => void;
  children: preact.ComponentChildren;
}) {
  return (
    <button
      type="button"
      class={`rd-button${props.pressed ? ' rd-pressed' : ''}`}
      title={props.label}
      aria-label={props.label}
      aria-pressed={props.pressed}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** "12 / 68": type a page number and press Enter. Escape puts the current page back. */
function PageField(props: {
  page: number | null;
  pageCount: number | null;
  onCommit: (page: number) => void;
  onCancel: () => void;
}) {
  const { page, pageCount } = props;
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Scrolling changes the page under the field; an edit in progress is not overwritten.
  useEffect(() => {
    if (document.activeElement !== inputRef.current) setDraft(null);
  }, [page]);

  const shown = draft ?? (page === null ? '' : String(page));

  function commit(): void {
    const wanted = Number.parseInt(draft ?? '', 10);
    setDraft(null);
    if (Number.isFinite(wanted) && pageCount !== null) {
      props.onCommit(Math.min(pageCount, Math.max(1, wanted)));
    } else {
      props.onCancel();
    }
  }

  return (
    <span class="rd-page">
      <input
        ref={inputRef}
        class="rd-page-input"
        type="text"
        inputMode="numeric"
        autocomplete="off"
        spellcheck={false}
        title={t('readerPageField')}
        aria-label={t('readerPageField')}
        disabled={page === null}
        value={shown}
        // Wide enough for the longest page number of this document.
        style={{ width: `${Math.max(2, String(pageCount ?? 0).length) + 1.5}ch` }}
        onFocus={(event) => event.currentTarget.select()}
        onInput={(event) => setDraft(event.currentTarget.value.replace(/[^0-9]/g, ''))}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            setDraft(null);
            props.onCancel();
          }
        }}
      />
      <span class="rd-page-total">
        {pageCount === null ? '' : t('readerPageTotal', String(pageCount))}
      </span>
    </span>
  );
}
