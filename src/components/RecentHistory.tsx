export type RecentYkItem = {
  filePath: string;
  name: string;
  mtimeMs: number;
  thumb: string;
  kind?: 'yk' | 'gif';
};

type Props = {
  items: RecentYkItem[];
  /** Currently open document (subtle marker) */
  activePath: string | null;
  /** Single-click selection for Ctrl+C / Delete */
  highlightedPath: string | null;
  onHighlight: (filePath: string) => void;
  onOpen: (filePath: string) => void;
  onDelete?: (filePath: string) => void;
  disabled?: boolean;
};

function shortLabel(name: string) {
  return name.replace(/^yoink-/i, '').replace(/\.(yk|png|gif)$/i, '');
}

function isGifItem(item: RecentYkItem) {
  return item.kind === 'gif' || /\.gif$/i.test(item.name) || /\.gif$/i.test(item.filePath);
}

function samePath(a: string | null, b: string) {
  if (!a) return false;
  return a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();
}

export function RecentHistory({
  items,
  activePath,
  highlightedPath,
  onHighlight,
  onOpen,
  onDelete,
  disabled,
}: Props) {
  if (!items.length) {
    return (
      <footer className="recent-history empty-history">
        <span className="recent-history-label">Recent</span>
        <span className="recent-history-hint">Captures will show up here</span>
      </footer>
    );
  }

  const deleteTarget = highlightedPath || activePath;
  const canDelete = !!deleteTarget && !!onDelete && !disabled;

  return (
    <footer className="recent-history">
      <span className="recent-history-label">Recent</span>
      <div className="recent-history-scroller" role="list">
        {items.map((item) => {
          const open = samePath(activePath, item.filePath);
          const highlighted = samePath(highlightedPath, item.filePath);
          const gif = isGifItem(item);
          return (
            <button
              key={item.filePath}
              type="button"
              role="listitem"
              className={`recent-thumb ${open ? 'active' : ''} ${
                highlighted ? 'highlighted' : ''
              } ${gif ? 'is-gif' : ''}`}
              title={
                gif
                  ? `${shortLabel(item.name)} (GIF) — click to select · double-click to open · Ctrl+C to copy`
                  : `${shortLabel(item.name)} — click to select · double-click to open · Ctrl+C to copy`
              }
              aria-label={gif ? `${item.name} animated GIF` : item.name}
              aria-current={open ? 'true' : undefined}
              aria-pressed={highlighted}
              disabled={disabled}
              onClick={() => onHighlight(item.filePath)}
              onDoubleClick={() => onOpen(item.filePath)}
            >
              <img src={item.thumb} alt="" draggable={false} />
              {gif && (
                <span className="recent-thumb-play" aria-hidden="true">
                  <svg
                    className="recent-thumb-play-icon"
                    viewBox="0 0 24 24"
                    width="26"
                    height="26"
                    focusable="false"
                  >
                    <circle cx="12" cy="12" r="11" />
                    <path d="M10 8.2v7.6L16.5 12 10 8.2z" />
                  </svg>
                </span>
              )}
            </button>
          );
        })}
      </div>
      {onDelete && (
        <button
          type="button"
          className="btn danger recent-delete"
          disabled={!canDelete}
          title={
            canDelete
              ? 'Remove this file from history (open capture stays in the editor)'
              : 'Select a capture to delete'
          }
          onClick={() => {
            if (deleteTarget && canDelete) onDelete(deleteTarget);
          }}
        >
          Delete
        </button>
      )}
    </footer>
  );
}
