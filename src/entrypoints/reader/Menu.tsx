import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

export interface MenuItem<T> {
  value: T;
  label: string;
  /** Draw a separator line above this item. */
  separated?: boolean;
}

/** A switch at the end of a menu: on or off, independent of the choice above it. */
export interface MenuCheck {
  label: string;
  checked: boolean;
  onToggle: () => void;
}

/** Something to do, listed last in a menu: it is neither a choice nor a switch. */
export interface MenuAction {
  label: string;
  onSelect: () => void;
}

interface Props<T> {
  /** Tooltip and accessible name of the button. */
  label: string;
  /** What the button shows: an icon, the current value, or both. */
  children: ComponentChildren;
  items: ReadonlyArray<MenuItem<T>>;
  /** The item to mark as chosen; none when the current value is not in the list. */
  selected?: T;
  disabled?: boolean;
  /** Extra class on the button (a text button is wider than an icon button). */
  buttonClass?: string;
  onSelect: (value: T) => void;
  /** Switches listed under the choices, after a separator. */
  checks?: ReadonlyArray<MenuCheck>;
  /** Actions listed last, after a separator. */
  actions?: ReadonlyArray<MenuAction>;
}

/** A toolbar button that opens a small list of choices, one of which may be checked. */
export function Menu<T extends string | number>({
  label,
  children,
  items,
  selected,
  disabled,
  buttonClass,
  onSelect,
  checks,
  actions,
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** Whether the menu was opened from the keyboard: only then does focus move into it. */
  const byKeyboard = useRef(false);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    // A menu opened with the mouse leaves focus in the document (see Toolbar), so Escape has
    // to be heard page-wide, not only on the menu's own elements.
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      const hadFocus = rootRef.current?.contains(document.activeElement) ?? false;
      setOpen(false);
      if (hadFocus) buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('blur', close);
    if (byKeyboard.current) focusItem(selectedIndex() >= 0 ? selectedIndex() : 0);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', close);
    };
    // eslint note: reopening is the only input; items are read when the menu opens.
  }, [open]);

  function close(): void {
    setOpen(false);
  }

  function selectedIndex(): number {
    return items.findIndex((item) => item.value === selected);
  }

  function itemButtons(): HTMLButtonElement[] {
    return Array.from(listRef.current?.querySelectorAll('button') ?? []);
  }

  function focusItem(index: number): void {
    const buttons = itemButtons();
    buttons[(index + buttons.length) % buttons.length]?.focus();
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (!open) return;
    const buttons = itemButtons();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusItem(at + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusItem(at < 0 ? -1 : at - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusItem(-1);
    } else if (event.key === 'Tab') {
      close();
    }
  }

  return (
    <div class="rd-menu" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        class={`rd-button${buttonClass ? ` ${buttonClass}` : ''}`}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={(event) => {
          // A click from the keyboard (Enter, Space) reports no pointer detail.
          byKeyboard.current = event.detail === 0;
          setOpen(!open);
        }}
      >
        {children}
      </button>
      {open && (
        <div class="rd-menu-list" role="menu" aria-label={label} ref={listRef}>
          {items.map((item) => (
            <button
              key={item.value}
              type="button"
              role="menuitemradio"
              aria-checked={item.value === selected}
              class={`rd-menu-item${item.separated ? ' rd-separated' : ''}`}
              onClick={() => {
                close();
                onSelect(item.value);
              }}
            >
              <span class="rd-menu-check" aria-hidden="true">
                {item.value === selected ? '✓' : ''}
              </span>
              {item.label}
            </button>
          ))}
          {checks?.map((check, index) => (
            <button
              key={check.label}
              type="button"
              role="menuitemcheckbox"
              aria-checked={check.checked}
              class={`rd-menu-item${index === 0 ? ' rd-separated' : ''}`}
              onClick={() => {
                close();
                check.onToggle();
              }}
            >
              <span class="rd-menu-check" aria-hidden="true">
                {check.checked ? '✓' : ''}
              </span>
              {check.label}
            </button>
          ))}
          {actions?.map((action, index) => (
            <button
              key={action.label}
              type="button"
              role="menuitem"
              class={`rd-menu-item${index === 0 ? ' rd-separated' : ''}`}
              onClick={() => {
                close();
                action.onSelect();
              }}
            >
              <span class="rd-menu-check" aria-hidden="true" />
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
