export type DocumentType = 'pdf' | 'word' | 'slides' | 'image-pdf';

export type SaveStatus =
  | 'idle'
  | 'saving'
  | 'saved'
  | 'offline_saved'
  | 'waiting_sync'
  | 'sync_complete'
  | 'storage_warning'
  | 'error';

export type ThemeMode = 'light' | 'dark';

export interface WorkspaceFolder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PdfCoverRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RichTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  /** Exact font size: PDF points in PdfStudio, stage px (960x540) in SlidesStudio. */
  fontSize?: number;
}

export interface PdfAnnotation {
  id: string;
  pageIndex: number;
  type: 'text' | 'image' | 'highlight' | 'underline' | 'draw' | 'rect' | 'ellipse' | 'arrow' | 'signature';
  // Normalized coordinates relative to visually displayed page [0..1] (top-down)
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  text?: string;
  /** Optional rich-text character runs for selection-level bold/italic/color/size formatting. */
  runs?: RichTextRun[];
  originalText?: string;
  isReplacement?: boolean;
  /** Exact tight bounding box of the original PDF text being covered (normalized [0..1]). */
  coverRect?: PdfCoverRect;
  /** Normalized baseline Y (top-down) of the first line of the original text for exact alignment. */
  baselineY?: number;
  /** Stable signature of the source text block to avoid duplicate overlays on re-click. */
  sourceBlockId?: string;
  fontSize?: number; // Legacy 600px-normalized size kept for backward compatibility
  fontSizePt?: number; // Exact PDF point size (preferred)
  fontFamily?: 'helvetica' | 'times' | 'courier';
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  lineHeight?: number;
  letterSpacing?: number;
  color?: string;
  fillColor?: string;
  strokeWidth?: number;
  opacity?: number;
  imageDataUrl?: string;
  /** Optional non-destructive crop fractions [0..0.48] relative to imageDataUrl */
  imageCrop?: { top: number; right: number; bottom: number; left: number };
  /** Optional horizontal/vertical mirror flip */
  flipX?: boolean;
  flipY?: boolean;
  /** Optional visual adjustments baked cleanly on PDF export */
  imageFilters?: {
    brightness?: number; // 0.4..1.8 (default 1)
    contrast?: number; // 0.4..1.8 (default 1)
    grayscale?: boolean;
  };
  points?: Array<{ x: number; y: number }>;
}

export interface PdfPageMeta {
  id: string;
  sourceDocKey: 'original' | 'blank' | string; // 'original' = uploaded file, 'blank' = blank page, or merged blob id
  sourcePageIndex: number; // 0-based page index inside source PDF
  rotation: number; // 0, 90, 180, 270
  crop?: { top: number; right: number; bottom: number; left: number }; // fractions [0..0.45]
  width?: number;
  height?: number;
}

export type CoverPageTemplate = 'academic' | 'editorial' | 'modern-split' | 'photo-backdrop';

export interface CoverPageData {
  enabled: boolean;
  template: CoverPageTemplate;
  kicker: string;
  title: string;
  subtitle: string;
  author: string;
  institution: string;
  date: string;
  accentColor: string;
  backgroundImageUrl?: string;
  scrimOpacity: number; // 0.15..0.8
}

export interface PdfDocState {
  pages: PdfPageMeta[];
  annotations: PdfAnnotation[];
  ocrTextByPage?: Record<string, string>;
  extraBlobIds?: string[]; // merged PDF blob IDs stored in IndexedDB/OPFS
  zoom?: number;
  currentPage?: number;
  coverPage?: CoverPageData;
}

export interface WordCollabMeta {
  enabled: boolean;
  roomId: string;
  version: number;
  expiresAt: number;
  viewToken: string;
  editToken: string;
}

export interface WordDocState {
  html: string;
  fontFamily: string;
  fontSize: number;
  lineSpacing: number;
  margins: { top: number; right: number; bottom: number; left: number }; // mm
  headerText: string;
  footerText: string;
  showPageNumbers: boolean;
  pageSize: 'A4' | 'Letter';
  coverPage?: CoverPageData;
  collab?: WordCollabMeta;
}

export interface SlideElement {
  id: string;
  type: 'text' | 'image' | 'rect' | 'ellipse' | 'line';
  x: number; // percentage of 16:9 canvas [0..100]
  y: number;
  w: number;
  h: number;
  text?: string;
  /** Optional rich-text character runs for selection-level bold/italic/color/size formatting. */
  runs?: RichTextRun[];
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  textAlign?: 'left' | 'center' | 'right';
  color?: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  imageDataUrl?: string;
  rotation?: number;
}

export interface SlideItem {
  id: string;
  background: string;
  backgroundAccent?: string;
  elements: SlideElement[];
  notes?: string;
}

export interface SlidesDocState {
  slides: SlideItem[];
  template: 'minimal' | 'executive' | 'slate' | 'academic';
  aspectRatio: '16:9';
}

export interface ImageStudioItem {
  id: string;
  name: string;
  dataUrl: string;
  width: number;
  height: number;
  rotation: number; // 0, 90, 180, 270
  cropAspect: 'original' | '1:1' | '4:3' | '3:4' | '16:9';
  scale: number; // 0.3..1.0 fraction of printable page
  fitMode: 'contain' | 'cover';
  sizeBytes: number;
}

export interface ImagePdfState {
  items: ImageStudioItem[];
  pageSize: 'A4' | 'Letter' | 'Fit';
  marginMm: number;
  quality: number; // 0.3..0.95
  perPage: 1 | 2 | 4;
}

export type DocEditorState = PdfDocState | WordDocState | SlidesDocState | ImagePdfState;

export interface DocumentRecord {
  id: string;
  title: string;
  originalFileName?: string;
  type: DocumentType;
  folderId: string | null;
  favorite: boolean;
  deletedAt: number | null;
  createdAt: number;
  updatedAt: number;
  sizeBytes: number;
  mimeType: string;
  thumbnailDataUrl?: string;
  originalBlobKey?: string; // preserved immutable original
  opfsFileName?: string; // when stored in OPFS
  storageBackend: 'idb' | 'opfs';
  state?: DocEditorState;
  versionCount?: number;
  hasLocalChanges?: boolean;
  pageCount?: number;
}

export interface VersionSnapshot {
  id: string;
  docId: string;
  label: string;
  createdAt: number;
  state: DocEditorState;
  sizeBytes: number;
  /** True for automatic snapshots (capped at max 5 per document). */
  isAuto?: boolean;
}

export type TrashRetentionKey = '24h' | '3d' | '7d' | '30d';

export interface StorageQuotaInfo {
  usage: number;
  quota: number;
  percentUsed: number;
  opfsSupported: boolean;
  persisted: boolean;
}

export interface DocStorageBreakdown {
  docId: string;
  title: string;
  type: DocumentType;
  bytes: number;
  versionCount: number;
  deleted: boolean;
}
