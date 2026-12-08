/**
 * The way into Wrapped from the garden: one chip on the picture, in season only (December: this year; January: the year
 * just ended — domain `wrappedWindowOn`). Out of season there is nothing here.
 */
import { Link } from "react-router-dom";
import { wrappedWindowOn } from "@rg/domain";

export function WrappedChip({ today }: { today: string }) {
  const w = wrappedWindowOn(today);
  if (!w) return null;
  return (
    <Link to="/wrapped" className="scene-chip wr-chip">
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
        <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" strokeWidth="1.4" />
      </svg>
      {w.year} Wrapped
    </Link>
  );
}
