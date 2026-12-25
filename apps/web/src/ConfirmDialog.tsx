import { type ReactNode, useEffect, useRef } from "react";

/**
 * The confirm before an action that cannot be taken back. Native modal:
 * showModal traps focus and handles Esc, and closedby="any" adds backdrop
 * light-dismiss where supported. Esc, the backdrop and やめる close with an
 * empty returnValue; only the action's own submit carries "confirm". やめる
 * comes first, so the initial focus lands on the safe choice. The caller
 * mounts it only while asking: a closed dialog would keep a hidden copy of
 * what it names in the DOM, and a fresh element has no stale returnValue.
 */
export function ConfirmDialog(props: {
  labelId: string;
  message: ReactNode;
  /** The action button's label — 削除する, 失効する, … */
  action: string;
  /** Extra content under the message, such as a preview of what dies. */
  children?: ReactNode;
  onClose: (confirmed: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  // Imperative on purpose: the `open` attribute would show it non-modal,
  // without backdrop or focus trap. StrictMode runs this twice in dev.
  useEffect(() => {
    const dialog = ref.current;
    if (dialog !== null && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="confirm"
      closedby="any"
      aria-labelledby={props.labelId}
      onClose={() => props.onClose(ref.current?.returnValue === "confirm")}
    >
      <p id={props.labelId}>{props.message}</p>
      {props.children}
      <form method="dialog" className="confirm-actions">
        <button type="submit" value="cancel">
          やめる
        </button>
        <button type="submit" value="confirm" className="danger">
          {props.action}
        </button>
      </form>
    </dialog>
  );
}
