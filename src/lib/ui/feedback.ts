/**
 * 应用内确认弹窗与轻提示的状态（替代浏览器原生弹窗）。
 * 任何客户端代码直接调用 confirmDialog / showToast，由根布局里的 FeedbackHost 负责显示。
 */
export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmText?: string;
  cancelText?: string;
  /** 删除等不可恢复的操作：确认按钮用红色，默认焦点放在「取消」上 */
  danger?: boolean;
}

export type ToastKind = 'success' | 'error';

/** 提示里的一个操作，例如「撤回」 */
export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface FeedbackState {
  confirm: (ConfirmOptions & { id: number }) | null;
  toast: { id: number; text: string; kind: ToastKind; action?: ToastAction } | null;
}

export const TOAST_DURATION_MS = 2600;
/** 带操作的提示多留一会儿，来得及点 */
export const TOAST_ACTION_DURATION_MS = 10_000;
export const EMPTY_FEEDBACK: FeedbackState = { confirm: null, toast: null };

let state: FeedbackState = EMPTY_FEEDBACK;
let nextId = 1;
let resolveConfirm: ((ok: boolean) => void) | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function setState(patch: Partial<FeedbackState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

export function subscribeFeedback(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getFeedbackState(): FeedbackState {
  return state;
}

/** 弹出确认框；点确认返回 true，取消、按 Esc、点空白处返回 false */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  // 同一时间只显示一个：上一个没答完就算取消
  resolveConfirm?.(false);
  return new Promise((resolve) => {
    resolveConfirm = resolve;
    setState({ confirm: { ...options, id: nextId++ } });
  });
}

export function settleConfirm(ok: boolean): void {
  const resolve = resolveConfirm;
  resolveConfirm = null;
  setState({ confirm: null });
  resolve?.(ok);
}

export function dismissToast(): void {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  setState({ toast: null });
}

export function showToast(text: string, kind: ToastKind = 'success', action?: ToastAction): void {
  if (toastTimer) clearTimeout(toastTimer);
  setState({ toast: { id: nextId++, text, kind, action } });
  toastTimer = setTimeout(dismissToast, action ? TOAST_ACTION_DURATION_MS : TOAST_DURATION_MS);
}
