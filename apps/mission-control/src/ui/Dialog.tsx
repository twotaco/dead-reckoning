import { useEffect, useRef, type ReactNode } from "react";

/**
 * A modal dialog on the native <dialog>: the browser traps focus and closes it
 * with Escape; focus goes back to whatever opened it.
 */
export function Dialog({ title, open, onClose, children, footer, keepContent = false }: Readonly<{
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Keep the content in the page while closed (it stays hidden), for something read rather than pressed. */
  keepContent?: boolean;
}>) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    const closed = () => {
      if (opener.current instanceof HTMLElement) opener.current.focus();
      onClose();
    };
    dialog.addEventListener("close", closed);
    return () => dialog.removeEventListener("close", closed);
  }, [onClose]);
  const id = `dialog-${title.replace(/\W+/gu, "-").toLowerCase()}`;
  return (
    <dialog ref={ref} className="wt-dialog" aria-labelledby={id}>
      <div className="wt-dialog-head">
        <h2 id={id}>{title}</h2>
        <button type="button" className="btn-outlined" aria-label="Close" onClick={() => ref.current?.close()}>×</button>
      </div>
      {(open || keepContent) && <div className="wt-dialog-body">{children}</div>}
      {open && footer !== undefined && <div className="wt-dialog-foot">{footer}</div>}
    </dialog>
  );
}

/**
 * Asks before something hard to undo: names what goes and what stays, and
 * does nothing until the caution button is pressed.
 */
export function ConfirmDialog({ open, title, body, confirmLabel, onConfirm, onClose }: Readonly<{
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}>) {
  return (
    <Dialog title={title} open={open} onClose={onClose} footer={(
      <>
        <button type="button" className="btn-outlined" onClick={onClose}>Keep it</button>
        <button type="button" className="btn-caution" onClick={() => { onConfirm(); onClose(); }}>{confirmLabel}</button>
      </>
    )}>
      <p>{body}</p>
    </Dialog>
  );
}
