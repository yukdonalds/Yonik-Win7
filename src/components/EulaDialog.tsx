import { useMemo, useState } from 'react';
import eulaText from '../../legal/eula.txt?raw';

type Props = {
  onAccept: () => void | Promise<void>;
  /** When true, dialog is informational (About) with a Close button only */
  viewOnly?: boolean;
  onClose?: () => void;
};

export function EulaDialog({ onAccept, viewOnly, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [scrolledEnough, setScrolledEnough] = useState(false);
  const text = useMemo(() => eulaText.trim(), []);

  const onScroll = (e: React.UIEvent<HTMLPreElement>) => {
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 24) {
      setScrolledEnough(true);
    }
  };

  const accept = async () => {
    try {
      setBusy(true);
      await onAccept();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="eula-overlay" role="dialog" aria-modal="true" aria-labelledby="eula-title">
      <div className="eula-dialog">
        <header className="eula-header">
          <h1 id="eula-title">YOINK Licence Agreement</h1>
          {!viewOnly && (
            <p className="eula-lead">
              Please review and accept the licence terms before using YOINK.
            </p>
          )}
        </header>
        <pre className="eula-body" tabIndex={0} onScroll={onScroll}>
          {text}
        </pre>
        <footer className="eula-footer">
          {viewOnly ? (
            <button type="button" className="btn primary" onClick={onClose}>
              Close
            </button>
          ) : (
            <>
              <p className="eula-hint">
                {scrolledEnough
                  ? 'By accepting, you agree to the terms above.'
                  : 'Scroll through the agreement, then accept to continue.'}
              </p>
              <button
                type="button"
                className="btn primary"
                disabled={busy || !scrolledEnough}
                onClick={() => void accept()}
              >
                {busy ? 'Saving…' : 'I accept the Licence Agreement'}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
