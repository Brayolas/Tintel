import type { NotebookPage } from '../types/tintel';

/**
 * Identificador unico de herramienta activa.
 * Es null cuando ninguna herramienta esta seleccionada (modo lectura/navegacion pura).
 */
export type ActiveToolId = string | null;

/**
 * Propiedades base para el Menu Independiente de cualquier herramienta en la barra superior.
 */
export interface IndependentToolMenuProps {
  /** Indica si esta herramienta es actualmente la herramienta activa */
  isActive: boolean;
  /** Activa o desactiva esta herramienta */
  onToggle: () => void;
}

export interface CommitPageUpdateOptions {
  /** Si es true, actualiza RAM e historial pero difiere el volcado a IndexedDB/disco hasta pointerup */
  deferPersist?: boolean;
}

/**
 * Propiedades base para la Capa de Lienzo (Canvas Layer) independiente de una herramienta.
 * Se monta dentro de PageSheet y solo intercepta eventos cuando `isActive` es true.
 */
export interface IndependentToolLayerProps {
  /** Datos de la pagina actual */
  page: NotebookPage;
  /** Indica si esta herramienta esta activa para capturar eventos de puntero */
  isActive: boolean;
  /** Nivel de zoom actual del visor (para calibrar coordenadas y cursores HiDPI) */
  zoom: number;
  /** Cuando esta activo, solo el stylus dibuja/borra y los dedos desplazan/zoomean la hoja */
  stylusOnlyMode?: boolean;
  /** Callback para persistir cambios sobre una pagina especifica e insertar en el historial Undo/Redo */
  onCommitPageUpdate: (
    patch: Partial<NotebookPage>,
    actionLabel?: string,
    skipHistory?: boolean,
    targetPageId?: string,
    options?: CommitPageUpdateOptions
  ) => void;
}
