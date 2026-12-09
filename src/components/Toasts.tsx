// Toast notifications: newest at the bottom, at most 3 visible, auto-dismissed by the store (click × to dismiss now).
import React from 'react';
import { useStore, type Toast } from '../store';

export const MAX_VISIBLE_TOASTS = 3;

const ICONS: Record<Toast['kind'], string> = {
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.5',
  success: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12.5l2.8 2.8L16.5 9.5',
  error: 'M12 3L2 20h20zM12 10v4.5M12 17.5v.5',
};

const dismiss = (id: string) => useStore.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));

export default function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const visible = toasts.length > MAX_VISIBLE_TOASTS ? toasts.slice(-MAX_VISIBLE_TOASTS) : toasts;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {visible.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <svg className="toast-icon" width="16" height="16" viewBox="0 0 24 24" aria-hidden>
            <path d={ICONS[t.kind] || ICONS.info} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div className="toast-text">{t.text}</div>
          <button className="toast-close" title="Dismiss" aria-label="Dismiss notification" onClick={() => dismiss(t.id)}>×</button>
          {/* matches the store's auto-dismiss timers (7 s for errors, 3.5 s otherwise) */}
          <span className="toast-life" style={{ animationDuration: t.kind === 'error' ? '7s' : '3.5s' }} />
        </div>
      ))}
    </div>
  );
}
