export type AppTheme = 'dark' | 'light' | 'cobalt-blue' | 'sepia' | 'custom';

export interface CustomThemeConfig {
  workspaceBg: string; // Fondo del lienzo y biblioteca
  toolbarBg: string;   // Barra superior y cabeceras
  cardBg: string;      // Paneles laterales, tarjetas, popovers y cápsula
  accentColor: string; // Color de realce / botón activo / foco
  isDark: boolean;     // Contraste para textos e iconos (true = textos claros, false = textos oscuros)
}

export type PaperTemplate = 'blank' | 'grid' | 'ruled' | 'cornell' | 'dotted';

export const PAPER_TEMPLATE_LABELS: Record<PaperTemplate, string> = {
  blank: 'Blanco',
  grid: 'Cuadrícula',
  ruled: 'Rayado',
  dotted: 'Punteado',
  cornell: 'Cornell',
};

export type PaperColor = 'cream' | 'white' | 'dark' | 'blueprint' | (string & {});

export interface InkPoint {
  x: number;
  y: number;
  pressure: number;
  /** Velocidad suavizada del trazo en px/ms (usada para dinamismo de grosor en Pluma Estilográfica) */
  v?: number;
  tiltX?: number;
  tiltY?: number;
  timestamp?: number;
}

export type StrokeLineStyle = 'solid' | 'dashed' | 'dotted';

export type PenVariant = 'fountain' | 'ballpoint';

export type HighlighterTipStyle = 'round' | 'chisel';

export type PageSizePreset =
  | 'a4'
  | 'a5'
  | 'a3'
  | 'letter'
  | 'legal'
  | 'widescreen'
  | 'custom';

export type PageOrientation = 'portrait' | 'landscape';

export interface PageSizeSpec {
  preset: PageSizePreset;
  orientation: PageOrientation;
  widthMm: number;
  heightMm: number;
  widthPx: number;
  heightPx: number;
}

export type ModifiableShapeKind =
  | 'line'
  | 'rectangle'
  | 'ellipse'
  | 'arc'
  | 'triangle'
  | 'diamond'
  | 'arrow'
  | 'point'
  | 'ray'
  | 'infinite-line'
  | 'polygon';

export type StrokeLayerPlacement = 'front' | 'back';

export interface InkStroke {
  id: string;
  tool: string; // 'pen' | 'highlighter' | 'shape'
  penVariant?: PenVariant;
  highlighterTip?: HighlighterTipStyle;
  lineStyle?: StrokeLineStyle;
  color: string;
  size: number; // Grosor visual en px
  sizeMm?: number; // Grosor nominal en mm
  opacity: number;
  tipSharpness?: number; // 0 - 100
  pressureSensitivity?: number; // 0 - 100
  /** Respuesta a la velocidad del trazado en Pluma Estilográfica (0 - 100): lento = más grueso, rápido = más fino */
  velocityResponse?: number; // 0 - 100
  stabilization?: number; // 0 - 100
  shapeKind?: ModifiableShapeKind;
  /** Puntos de control editables para figuras geométricas modificables */
  shapePoints?: { x: number; y: number }[];
  /** Si es true, la figura geometrica es una linea guia / auxiliar tenue discontinua */
  isConstructionGuide?: boolean;
  /** Ubicación de capa opcional ('back' = debajo de la tinta/marcador, 'front' = encima de la tinta) */
  layerPlacement?: StrokeLayerPlacement;
  /** Longitud de arco inicial (usada al dividir trazos de pluma estilográfica con borrador parcial) */
  initialArcLength?: number;
  /** Indica que el extremo final fue cortado por borrador parcial y no debe estrecharse */
  skipExitTaper?: boolean;
  /** Indica que los puntos ya fueron estabilizados por el filtro causal unificado antes de guardarse */
  preStabilized?: boolean;
  /** Indica que los puntos ya fueron regularizados (Taubin + pulido) antes de la decimacion RDP */
  preRegularized?: boolean;
  /** Indica que el grosor dinámico de este trazo usa presión física del lápiz (e.pressure) */
  useHardwarePressure?: boolean;
  /** Cinta de estudio opaca (Study Tape) revelable con un toque en Modo Lectura */
  isStudyTape?: boolean;
  points: InkPoint[];
  bbox: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  };
  createdAt: number;
}

export interface PageImage {
  id: string;
  dataUrl: string;
  originalDataUrl?: string;
  assetId?: string;
  originalAssetId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  createdAt: number;
}

export interface PageTextBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height?: number;
  /** Indica si el usuario ajusto manualmente el ancho de columna */
  manualWidth?: boolean;
  /** Rotacion en grados alrededor del centro del cuadro de texto */
  rotation?: number;
  text: string;
  fontSize: number;
  fontFamily: string;
  color: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  alignment?: 'left' | 'center' | 'right';
  createdAt: number;
}

export interface NotebookPage {
  id: string;
  notebookId: string;
  index: number;
  title?: string;
  template: PaperTemplate;
  paperColor: PaperColor;
  pageWidth?: number;
  pageHeight?: number;
  pageWidthMm?: number;
  pageHeightMm?: number;
  pageSizePreset?: PageSizePreset;
  pageOrientation?: PageOrientation;
  pdfBackground?: string;
  pdfBackgroundAssetId?: string;
  pdfPageNumber?: number;
  images?: PageImage[];
  strokes: InkStroke[];
  /** Cantidad de trazos persistidos en db.pageStrokes (permite evitar lecturas innecesarias de paginas vacias) */
  strokeCount?: number;
  textBoxes?: PageTextBox[];
  bookmarked?: boolean;
  updatedAt: number;
  deletedAt?: number;
  syncVersion?: number;
  lastSyncedAt?: number;
  /** ID de la pagina original si esta pagina fue generada como copia de conflicto */
  conflictOfPageId?: string;
}

export interface PageStrokesRecord {
  pageId: string;
  notebookId: string;
  strokes: InkStroke[];
  updatedAt: number;
}

export interface PageThumbnailRecord {
  pageId: string;
  notebookId: string;
  sig: string;
  bytes: Uint8Array;
  updatedAt: number;
}

export interface AssetRecord {
  id: string;
  bytes: Uint8Array;
  mimeType: string;
  updatedAt: number;
}

export interface PdfOutlineItem {
  title: string;
  pageNumber: number;
  level: number;
}

export type CanvasViewMode = 'single' | 'continuous' | 'double';

export interface ReusableElement {
  id: string;
  name: string;
  notebookId?: string;
  groupName?: string;
  sortOrder?: number;
  width: number;
  height: number;
  strokes: InkStroke[];
  images: PageImage[];
  textBoxes: PageTextBox[];
  createdAt: number;
  updatedAt?: number;
}

export interface Notebook {
  id: string;
  folderId: string | null;
  title: string;
  coverColor: string;
  coverPattern: 'minimal' | 'geometric' | 'classic' | 'gradient' | 'ruled-band';
  defaultTemplate: PaperTemplate;
  defaultPaperColor: PaperColor;
  defaultPageSize?: PageSizeSpec;
  sourcePdfName?: string;
  /** Identificador del archivo PDF original conservado en data/assets/ */
  sourcePdfAssetId?: string;
  /** Indice de capitulos extraido automaticamente al importar un PDF */
  pdfOutline?: PdfOutlineItem[];
  favorite: boolean;
  createdAt: number;
  updatedAt: number;
  pageCount: number;
  deleted?: boolean;
  deletedAt?: number;
  syncVersion?: number;
  lastSyncedAt?: number;
}

export interface Folder {
  id: string;
  name: string;
  color: string;
  createdAt: number;
  updatedAt?: number;
  deletedAt?: number;
}

export interface SyncTombstone {
  id: string;
  entityType: 'folder' | 'notebook' | 'page' | 'element';
  notebookId?: string;
  deletedAt: number;
}

export interface SyncStateRecord {
  key: string;
  value: string;
  updatedAt: number;
}

export interface CloudUserProfile {
  email: string;
  name?: string;
  picture?: string;
}

export type CloudSyncStateKind =
  | 'disconnected'
  | 'idle'
  | 'syncing'
  | 'pending'
  | 'offline'
  | 'error';

export interface DriveAppDataUsage {
  totalBytes: number;
  manifestBytes: number;
  notebooksBytes: number;
  assetsBytes: number;
  fileCount: number;
  assetCount: number;
}

export interface CloudSyncStatus {
  state: CloudSyncStateKind;
  user: CloudUserProfile | null;
  lastSyncedAt: number | null;
  lastError: string | null;
  pendingChanges: boolean;
  conflictsCreated: number;
  usage: DriveAppDataUsage | null;
}
