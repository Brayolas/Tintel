export interface DirtyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TransientHiddenElements {
  pageId: string;
  strokeIds: Set<string>;
  imageIds: Set<string>;
  textIds: Set<string>;
}

export interface AdjacentPointerHandoff {
  pageId: string;
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
  pressure: number;
  button: number;
  buttons: number;
  shiftKey: boolean;
  timeStamp: number;
  createdAt: number;
}

let pendingDirtyRectHint: { pageId: string; rect: DirtyRect } | null = null;

/**
 * Registra un rectangulo sucio (Dirty-Rect) para que WritingToolLayer repinte
 * unicamente la zona afectada en el siguiente render de trazos (usado por el Borrador).
 */
export function setNextStaticDirtyRect(pageId: string, rect: DirtyRect): void {
  if (pendingDirtyRectHint && pendingDirtyRectHint.pageId === pageId) {
    const prev = pendingDirtyRectHint.rect;
    const minX = Math.min(prev.x, rect.x);
    const minY = Math.min(prev.y, rect.y);
    const maxX = Math.max(prev.x + prev.w, rect.x + rect.w);
    const maxY = Math.max(prev.y + prev.h, rect.y + rect.h);
    pendingDirtyRectHint = {
      pageId,
      rect: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
    };
  } else {
    pendingDirtyRectHint = { pageId, rect };
  }
}

export function consumeStaticDirtyRect(pageId: string): DirtyRect | null {
  if (!pendingDirtyRectHint || pendingDirtyRectHint.pageId !== pageId) {
    pendingDirtyRectHint = null;
    return null;
  }
  const rect = pendingDirtyRectHint.rect;
  pendingDirtyRectHint = null;
  return rect;
}

let activeTransientHidden: TransientHiddenElements | null = null;
const hiddenListeners = new Set<(state: TransientHiddenElements | null) => void>();

export function getTransientHiddenElements(): TransientHiddenElements | null {
  return activeTransientHidden;
}

export function setTransientHiddenElements(next: TransientHiddenElements | null): void {
  activeTransientHidden = next;
  hiddenListeners.forEach((fn) => fn(next));
}

export function subscribeTransientHiddenElements(
  listener: (state: TransientHiddenElements | null) => void
): () => void {
  hiddenListeners.add(listener);
  return () => {
    hiddenListeners.delete(listener);
  };
}

let pendingPointerHandoff: AdjacentPointerHandoff | null = null;

/**
 * Registra un pointerdown sobre una pagina adyacente (Scroll continuo / Doble pagina)
 * para transferirlo inmediatamente al WritingToolLayer recien montado sin perder el primer trazo.
 */
export function setAdjacentPointerHandoff(handoff: AdjacentPointerHandoff | null): void {
  pendingPointerHandoff = handoff;
}

export function consumeAdjacentPointerHandoff(pageId: string): AdjacentPointerHandoff | null {
  if (!pendingPointerHandoff || pendingPointerHandoff.pageId !== pageId) {
    return null;
  }
  const age = performance.now() - pendingPointerHandoff.createdAt;
  const h = pendingPointerHandoff;
  pendingPointerHandoff = null;
  if (age > 180) return null;
  return h;
}
