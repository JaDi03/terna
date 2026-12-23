/** Says how much of a long list is on screen, and brings more. */
export function Older({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  if (total <= shown) return null;
  return (
    <p>
      Showing the latest {shown} of {total}.{" "}
      <button type="button" className="link" onClick={onMore}>
        Show older
      </button>
    </p>
  );
}
