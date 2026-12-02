// Toolbar icons: 16px line drawings in the current text colour. Decorative only; every button
// that uses one carries its own title and aria-label.
import type { ComponentChildren } from 'preact';

function Icon({ children }: { children: ComponentChildren }) {
  return (
    <svg
      class="rd-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const ChevronUp = () => (
  <Icon>
    <path d="M3.5 10 8 5.5l4.5 4.5" />
  </Icon>
);

export const ChevronDown = () => (
  <Icon>
    <path d="M3.5 6 8 10.5 12.5 6" />
  </Icon>
);

export const CaretDown = () => (
  <Icon>
    <path d="M5 6.5 8 9.5l3-3" />
  </Icon>
);

export const Minus = () => (
  <Icon>
    <path d="M3.5 8h9" />
  </Icon>
);

export const Plus = () => (
  <Icon>
    <path d="M3.5 8h9M8 3.5v9" />
  </Icon>
);

/** One page, or two side by side. */
export const Layout = ({ double }: { double: boolean }) => (
  <Icon>
    {double ? (
      <>
        <rect x="2" y="3" width="5" height="10" rx="1" />
        <rect x="9" y="3" width="5" height="10" rx="1" />
      </>
    ) : (
      <rect x="4.5" y="2.5" width="7" height="11" rx="1" />
    )}
  </Icon>
);

export const Sun = () => (
  <Icon>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" />
  </Icon>
);

export const Moon = () => (
  <Icon>
    <path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5Z" />
  </Icon>
);

/** Half light, half dark: the theme follows the operating system. */
export const AutoTheme = () => (
  <Icon>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 2.5v11a5.5 5.5 0 0 0 0-11Z" fill="currentColor" stroke="none" />
  </Icon>
);

export const FolderOpen = () => (
  <Icon>
    <path d="M2 12.5V4a1 1 0 0 1 1-1h3l1.5 1.5H12a1 1 0 0 1 1 1V7" />
    <path d="M2 12.5 3.6 7.7a1 1 0 0 1 .95-.7h9.1a.7.7 0 0 1 .66.92L13 12.5a1 1 0 0 1-.95.7H2.7a.7.7 0 0 1-.7-.7Z" />
  </Icon>
);

/** Eight square teeth (a dashed ring) around a hub. */
export const Gear = () => (
  <Icon>
    <circle
      cx="8"
      cy="8"
      r="5.6"
      stroke-width="2"
      stroke-linecap="butt"
      stroke-dasharray="2.2 2.2"
      transform="rotate(-14 8 8)"
    />
    <circle cx="8" cy="8" r="4" />
    <circle cx="8" cy="8" r="1.4" />
  </Icon>
);

export const Close = () => (
  <Icon>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Icon>
);

export const FileIcon = () => (
  <Icon>
    <path d="M4 2.5h5l3 3V13a.5.5 0 0 1-.5.5h-7A.5.5 0 0 1 4 13V2.5Z" />
    <path d="M9 2.5V5.5h3" />
  </Icon>
);

/** A dashed frame with a crosshair: drag a rectangle on the page. */
export const Region = () => (
  <Icon>
    <path d="M2.5 5V3.5a1 1 0 0 1 1-1H5M8 2.5h1.5M12.5 2.5a1 1 0 0 1 1 1V5M13.5 8v1M2.5 8v1.5M2.5 12.5a1 1 0 0 0 1 1H5M8 13.5h1" />
    <path d="M12.5 10.5v4M10.5 12.5h4" />
  </Icon>
);

/** A magnifying glass: find in the document. */
export const Search = () => (
  <Icon>
    <circle cx="7" cy="7" r="4.25" />
    <path d="m10.2 10.2 3.3 3.3" />
  </Icon>
);

export const CaretRight = () => (
  <Icon>
    <path d="M6.5 5 9.5 8l-3 3" />
  </Icon>
);

/** A panel on the left with lines in it: the outline sidebar. */
export const OutlineIcon = () => (
  <Icon>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M6.5 2.5v11M8.75 6h3M8.75 8.5h3" />
  </Icon>
);
