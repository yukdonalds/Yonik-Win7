type Props = {
  src: string;
  title?: string;
  onStop: () => void;
  onCopyGif?: () => void;
};

/** Full-workspace animated GIF playback (not a modal). */
export function GifPlayer({ src, title, onStop, onCopyGif }: Props) {
  return (
    <div className="gif-workspace" aria-label="GIF playback">
      <div className="gif-workspace-bar">
        <span className="gif-workspace-title">{title || 'GIF preview'}</span>
        <div className="gif-workspace-actions">
          {onCopyGif && (
            <button type="button" className="btn" onClick={onCopyGif}>
              Copy for Teams
            </button>
          )}
          <button type="button" className="btn primary" onClick={onStop}>
            Stop
          </button>
        </div>
      </div>
      <div className="gif-workspace-stage">
        <img key={src} src={src} alt="Animated GIF preview" draggable={false} />
      </div>
    </div>
  );
}
