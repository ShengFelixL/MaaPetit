import clsx from 'clsx';

/** What the player has to know of all that a page shows */
export interface PageNotice {
  /** `wait`: it goes away by itself */
  tone: 'wait' | 'warning' | 'error';
  text: string;
}

const LINES: Record<PageNotice['tone'], string> = {
  wait: 'border-border bg-bg-elevated/60 text-text-secondary',
  warning: 'border-warning/30 bg-warning/10 text-text-primary',
  error: 'border-error/30 bg-error/10 text-text-primary',
};

/** One line each, right under the head of the page. `className` has the size and the space at the sides */
export function PageNotices({ notices, className = 'px-3 md:px-6 text-xs' }: { notices: readonly (PageNotice | null)[]; className?: string }) {
  return notices.map((notice) => notice && (
    <p
      key={notice.text}
      role={notice.tone === 'wait' ? 'status' : 'alert'}
      data-page-notice={notice.tone}
      className={clsx('shrink-0 border-b py-2 [overflow-wrap:anywhere]', LINES[notice.tone], className)}
    >
      {notice.text}
    </p>
  ));
}
