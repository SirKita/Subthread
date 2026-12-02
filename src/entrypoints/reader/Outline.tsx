import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../../lib/i18n';
import { initiallyCollapsed, isUnder, type OutlineNode } from '../../lib/reader/outline';
import { CaretDown, CaretRight } from './icons';

interface Props {
  /** The outline of the open document; null while it is being read, empty when it has none. */
  nodes: OutlineNode[] | null;
  /** The entry for the section being read; null when that is not known. */
  currentId: string | null;
  /** An entry was chosen: go where it leads. */
  onGo: (node: OutlineNode) => void;
}

/**
 * The outline sidebar: the document's bookmarks as a tree whose branches open and close. A
 * branch starts closed when the document asks for that.
 */
export function Outline({ nodes, currentId, onGo }: Props) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const rootRef = useRef<HTMLElement>(null);

  // Another outline: its branches start as its document wants them.
  useEffect(() => {
    setCollapsed(initiallyCollapsed(nodes ?? []));
  }, [nodes]);

  // The marked entry follows the reading: keep it in sight in a long outline.
  useEffect(() => {
    rootRef.current
      ?.querySelector('.rd-outline-row.rd-current')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [currentId]);

  const toggle = (id: string): void =>
    setCollapsed((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const branch = (items: OutlineNode[], depth: number) =>
    items.map((node) => {
      const hasChildren = node.children.length > 0;
      const closed = hasChildren && collapsed.has(node.id);
      // A closed branch stands in for the entry inside it that is being read.
      const current =
        currentId !== null && (node.id === currentId || (closed && isUnder(currentId, node.id)));
      return (
        <li
          key={node.id}
          role="treeitem"
          aria-expanded={hasChildren ? !closed : undefined}
          aria-current={current ? 'true' : undefined}
        >
          <div
            class={`rd-outline-row${current ? ' rd-current' : ''}`}
            style={{ paddingLeft: `${6 + (depth - 1) * 14}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                class="rd-outline-toggle"
                title={closed ? t('readerOutlineExpand') : t('readerOutlineCollapse')}
                aria-label={closed ? t('readerOutlineExpand') : t('readerOutlineCollapse')}
                onClick={() => toggle(node.id)}
              >
                {closed ? <CaretRight /> : <CaretDown />}
              </button>
            ) : (
              <span class="rd-outline-toggle" aria-hidden="true" />
            )}
            {node.url !== null ? (
              // An entry that leaves the document: a new tab that learns nothing about us.
              <a
                class="rd-outline-entry"
                href={node.url}
                target="_blank"
                rel="noopener noreferrer"
                title={node.title}
              >
                {node.title}
              </a>
            ) : (
              <button
                type="button"
                class="rd-outline-entry"
                title={node.title}
                disabled={node.dest === null}
                onClick={() => onGo(node)}
              >
                {node.title}
              </button>
            )}
          </div>
          {hasChildren && !closed && <ul role="group">{branch(node.children, depth + 1)}</ul>}
        </li>
      );
    });

  return (
    <aside class="rd-outline" ref={rootRef} aria-label={t('readerOutline')}>
      <div class="rd-outline-title">{t('readerOutline')}</div>
      {nodes !== null &&
        (nodes.length === 0 ? (
          <p class="rd-outline-empty">{t('readerOutlineEmpty')}</p>
        ) : (
          <ul class="rd-outline-tree" role="tree" aria-label={t('readerOutline')}>
            {branch(nodes, 1)}
          </ul>
        ))}
    </aside>
  );
}
