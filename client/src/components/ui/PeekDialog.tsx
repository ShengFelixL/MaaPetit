/** 小卡的外框：原地弹出，不离开下面的页面。左上是图标和名字，右上角关闭，点外面或按 Esc 也关闭 */
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { ModalPortal, useModalFocusTrap } from './Modal';

interface Props {
  name: string;
  icon: ReactNode;
  /** 名字下面的一行小字，没有时不占地方 */
  note: ReactNode;
  /** 关闭按钮左边的操作；手机宽度时换到名字下面一行 */
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** 写在外框上，说这是哪种小卡、说的是哪一样 */
  [mark: `data-${string}`]: string;
}

export function PeekDialog({ name, icon, note, actions, onClose, children, ...marks }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
  useModalFocusTrap({ containerRef: dialog, onEscape: onClose });
  return (
    <ModalPortal>
      {/* z-[165]：从礼物标签的清单（160）里点开时要压在清单上面，关掉后回到清单。 */}
      <div
        className="fixed inset-x-0 bottom-0 top-[var(--mp-titlebar-height,0px)] z-[165] grid place-items-center p-4"
        style={{ backgroundColor: 'var(--color-backdrop, rgba(15, 23, 42, 0.36))' }}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={dialog}
          role="dialog"
          data-mp-expand="surface"
          aria-modal="true"
          aria-label={name}
          tabIndex={-1}
          data-mp-peek=""
          {...marks}
          className="mxu-overlay-surface max-h-[80vh] w-full max-w-md space-y-3 overflow-y-auto rounded-xl border border-border bg-bg-elevated p-4 text-text-primary shadow-[var(--mp-shadow-dialog)] outline-none"
        >
          <div className="flex flex-wrap items-start gap-x-2 gap-y-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              {icon}
              <div className="min-w-0">
                <p className="font-bold [overflow-wrap:anywhere]">{name}</p>
                {note && <p className="text-xs text-text-secondary">{note}</p>}
              </div>
            </div>
            {actions && <div className="order-last basis-full sm:order-none sm:basis-auto">{actions}</div>}
            <button
              type="button"
              onClick={onClose}
              aria-label={t('handbook.close')}
              className="shrink-0 rounded-lg border border-border bg-bg-primary p-1.5 text-text-secondary hover:border-accent/60"
            >
              <X size={16} />
            </button>
          </div>
          {children}
        </div>
      </div>
    </ModalPortal>
  );
}
