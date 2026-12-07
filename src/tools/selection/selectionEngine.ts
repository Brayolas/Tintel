import type { InkPoint, InkStroke, PageImage, PageTextBox } from '../../types/tintel';
import { buildShapeOutlinePoints } from '../writing/writingEngine';
import { mmToPx } from '../writing/writingTypes';

export interface BoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function computePointsBBox(
  points: { x: number; y: number }[],
  padding = 4
): BoundingBox {
  if (points.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  return {
    minX: minX - padding,
    minY: minY - padding,
    maxX: maxX + padding,
    maxY: maxY + padding,
  };
}

/**
 * Algoritmo Ray-Casting para comprobar si un punto (x, y) está dentro de un polígono de lazo libre
 */
export function isPointInPolygon(
  pt: { x: number; y: number },
  polygon: { x: number; y: number }[]
): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-10) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Distancia de un punto a un segmento para selección por clic directo
 */
function pointToSegmentDist(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * (b.x - a.x)), p.y - (a.y + t * (b.y - a.y)));
}

function getTextBoxDimensions(tb: PageTextBox): { width: number; height: number } {
  const lines = (tb.text || '').split('\n');
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  const estW = Math.max(88, tb.width || Math.round(longest * (tb.fontSize * 0.62) + 28));
  const estH = Math.max(76, tb.height || Math.round(lines.length * (tb.fontSize * 1.38) + 24));
  return { width: estW, height: estH };
}

/**
 * Calcula las 4 esquinas y el centro de un cuadro de texto aplicando su rotacion si existe
 */
function getRotatedTextBoxSamplePoints(tb: PageTextBox): { x: number; y: number }[] {
  const { width: w, height: h } = getTextBoxDimensions(tb);
  const cx = tb.x + w / 2;
  const cy = tb.y + h / 2;
  const corners = [
    { x: tb.x, y: tb.y },
    { x: tb.x + w, y: tb.y },
    { x: tb.x + w, y: tb.y + h },
    { x: tb.x, y: tb.y + h },
  ];
  const rot = tb.rotation || 0;
  if (!rot) {
    return [...corners, { x: cx, y: cy }];
  }
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotatedCorners = corners.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    return {
      x: cx + dx * cos - dy * sin,
      y: cy + dx * sin + dy * cos,
    };
  });
  return [...rotatedCorners, { x: cx, y: cy }];
}

/**
 * Calcula las 4 esquinas y el centro de una imagen aplicando su ángulo de rotación si existe
 */
function getRotatedImageSamplePoints(img: PageImage): { x: number; y: number }[] {
  const cx = img.x + img.width / 2;
  const cy = img.y + img.height / 2;
  const corners = [
    { x: img.x, y: img.y },
    { x: img.x + img.width, y: img.y },
    { x: img.x + img.width, y: img.y + img.height },
    { x: img.x, y: img.y + img.height },
  ];
  const rot = img.rotation || 0;
  if (!rot) {
    return [...corners, { x: cx, y: cy }];
  }
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotatedCorners = corners.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    return {
      x: cx + dx * cos - dy * sin,
      y: cy + dx * sin + dy * cos,
    };
  });
  return [...rotatedCorners, { x: cx, y: cy }];
}

/**
 * Encuentra trazos, imágenes y cuadros de texto dentro de una selección rectangular o de mano alzada
 */
export function findItemsInLasso(
  strokes: InkStroke[],
  images: PageImage[],
  textBoxes: PageTextBox[],
  lassoPoints: { x: number; y: number }[],
  mode: 'freehand' | 'rectangle'
): { strokeIds: string[]; imageIds: string[]; textIds: string[] } {
  if (lassoPoints.length < 2) {
    return { strokeIds: [], imageIds: [], textIds: [] };
  }

  const lassoBBox = computePointsBBox(lassoPoints, 0);
  const strokeIds: string[] = [];
  const imageIds: string[] = [];
  const textIds: string[] = [];

  for (const st of strokes) {
    const pts = st.points || [];
    if (pts.length === 0) continue;

    if (st.bbox) {
      if (
        st.bbox.maxX < lassoBBox.minX ||
        st.bbox.minX > lassoBBox.maxX ||
        st.bbox.maxY < lassoBBox.minY ||
        st.bbox.minY > lassoBBox.maxY
      ) {
        continue;
      }
    }

    if (mode === 'rectangle') {
      const hit = pts.some(
        (p) =>
          p.x >= lassoBBox.minX &&
          p.x <= lassoBBox.maxX &&
          p.y >= lassoBBox.minY &&
          p.y <= lassoBBox.maxY
      );
      if (hit) strokeIds.push(st.id);
    } else {
      const hit = pts.some((p) => isPointInPolygon(p, lassoPoints));
      if (hit) strokeIds.push(st.id);
    }
  }

  for (const img of images) {
    const samplePts = getRotatedImageSamplePoints(img);
    const imgBBox = computePointsBBox(samplePts, 0);

    // Exigir contención completa dentro del área de selección para que seleccionar
    // elementos encima de una imagen grande NO arrastre la imagen de fondo.
    if (mode === 'rectangle') {
      const isContained =
        imgBBox.minX >= lassoBBox.minX &&
        imgBBox.maxX <= lassoBBox.maxX &&
        imgBBox.minY >= lassoBBox.minY &&
        imgBBox.maxY <= lassoBBox.maxY;
      if (isContained) imageIds.push(img.id);
    } else {
      const isContained = samplePts.every((c) => isPointInPolygon(c, lassoPoints));
      if (isContained) imageIds.push(img.id);
    }
  }

  for (const tb of textBoxes) {
    const samplePts = getRotatedTextBoxSamplePoints(tb);
    const tbBBox = computePointsBBox(samplePts, 0);

    if (mode === 'rectangle') {
      const isContained =
        tbBBox.minX >= lassoBBox.minX &&
        tbBBox.maxX <= lassoBBox.maxX &&
        tbBBox.minY >= lassoBBox.minY &&
        tbBBox.maxY <= lassoBBox.maxY;
      if (isContained) textIds.push(tb.id);
    } else {
      const isContained = samplePts.every((c) => isPointInPolygon(c, lassoPoints));
      if (isContained) textIds.push(tb.id);
    }
  }

  return { strokeIds, imageIds, textIds };
}

/**
 * Encuentra un único trazo, figura, cuadro de texto o imagen bajo un clic directo en (x, y)
 */
export function findSingleItemAtPoint(
  strokes: InkStroke[],
  images: PageImage[],
  textBoxes: PageTextBox[],
  pt: { x: number; y: number }
): { strokeIds: string[]; imageIds: string[]; textIds: string[] } {
  // 1. Buscar primero en cuadros de texto (soportando rotacion inversa alrededor del centro)
  for (let i = textBoxes.length - 1; i >= 0; i--) {
    const tb = textBoxes[i];
    const { width: w, height: h } = getTextBoxDimensions(tb);
    let testX = pt.x;
    let testY = pt.y;
    if (tb.rotation) {
      const cx = tb.x + w / 2;
      const cy = tb.y + h / 2;
      const rad = (-tb.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const dx = pt.x - cx;
      const dy = pt.y - cy;
      testX = cx + dx * cos - dy * sin;
      testY = cy + dx * sin + dy * cos;
    }
    if (testX >= tb.x && testX <= tb.x + w && testY >= tb.y && testY <= tb.y + h) {
      return { strokeIds: [], imageIds: [], textIds: [tb.id] };
    }
  }

  // 2. Buscar en trazos/figuras respetando el orden visual de capas (frente primero, marcadores/fondo después)
  const hitStroke = (st: InkStroke): boolean => {
    const pts = st.points || [];
    if (pts.length === 0) return false;
    const tol = Math.max(12, (st.size || 2) * 0.75);
    if (st.bbox) {
      if (
        pt.x < st.bbox.minX - tol ||
        pt.x > st.bbox.maxX + tol ||
        pt.y < st.bbox.minY - tol ||
        pt.y > st.bbox.maxY + tol
      ) {
        return false;
      }
    }
    if (pts.length === 1) {
      return Math.hypot(pt.x - pts[0].x, pt.y - pts[0].y) <= tol;
    }
    for (let j = 0; j < pts.length - 1; j++) {
      if (pointToSegmentDist(pt, pts[j], pts[j + 1]) <= tol) {
        return true;
      }
    }
    return false;
  };

  const isBackLayer = (st: InkStroke) =>
    st.layerPlacement === 'back' || (st.layerPlacement !== 'front' && st.tool === 'highlighter');

  // Pasada A: trazos frontales de arriba hacia abajo
  for (let i = strokes.length - 1; i >= 0; i--) {
    const st = strokes[i];
    if (!isBackLayer(st) && hitStroke(st)) {
      return { strokeIds: [st.id], imageIds: [], textIds: [] };
    }
  }
  // Pasada B: trazos de fondo / marcadores de arriba hacia abajo
  for (let i = strokes.length - 1; i >= 0; i--) {
    const st = strokes[i];
    if (isBackLayer(st) && hitStroke(st)) {
      return { strokeIds: [st.id], imageIds: [], textIds: [] };
    }
  }

  // 3. Buscar en imágenes (considerando rotación inversa alrededor de su centro)
  for (let i = images.length - 1; i >= 0; i--) {
    const img = images[i];
    let testX = pt.x;
    let testY = pt.y;
    if (img.rotation) {
      const cx = img.x + img.width / 2;
      const cy = img.y + img.height / 2;
      const rad = (-img.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const dx = pt.x - cx;
      const dy = pt.y - cy;
      testX = cx + dx * cos - dy * sin;
      testY = cy + dx * sin + dy * cos;
    }
    if (
      testX >= img.x &&
      testX <= img.x + img.width &&
      testY >= img.y &&
      testY <= img.y + img.height
    ) {
      return { strokeIds: [], imageIds: [img.id], textIds: [] };
    }
  }

  return { strokeIds: [], imageIds: [], textIds: [] };
}

/**
 * Calcula el cuadro delimitador combinado de todos los trazos, imágenes y cuadros de texto seleccionados
 */
export function computeCombinedSelectionBBox(
  strokes: InkStroke[],
  images: PageImage[],
  textBoxes: PageTextBox[],
  selectedStrokeIds: string[],
  selectedImageIds: string[],
  selectedTextIds: string[]
): BoundingBox | null {
  const strokeSet = new Set(selectedStrokeIds);
  const imageSet = new Set(selectedImageIds);
  const textSet = new Set(selectedTextIds);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let hasAny = false;

  for (const st of strokes) {
    if (!strokeSet.has(st.id)) continue;
    const pad = (st.size || 2) * 0.6;
    for (const pt of st.points || []) {
      hasAny = true;
      if (pt.x - pad < minX) minX = pt.x - pad;
      if (pt.y - pad < minY) minY = pt.y - pad;
      if (pt.x + pad > maxX) maxX = pt.x + pad;
      if (pt.y + pad > maxY) maxY = pt.y + pad;
    }
  }

  for (const img of images) {
    if (!imageSet.has(img.id)) continue;
    hasAny = true;
    const pts = getRotatedImageSamplePoints(img);
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  for (const tb of textBoxes) {
    if (!textSet.has(tb.id)) continue;
    hasAny = true;
    const pts = getRotatedTextBoxSamplePoints(tb);
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  if (!hasAny) return null;

  const margin = 8;
  return {
    minX: minX - margin,
    minY: minY - margin,
    maxX: maxX + margin,
    maxY: maxY + margin,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Traslada los elementos seleccionados en (dx, dy)
 */
export function translateSelectedItems(
  strokes: InkStroke[],
  images: PageImage[],
  textBoxes: PageTextBox[],
  selectedStrokeIds: Set<string>,
  selectedImageIds: Set<string>,
  selectedTextIds: Set<string>,
  dx: number,
  dy: number
): { nextStrokes: InkStroke[]; nextImages: PageImage[]; nextTextBoxes: PageTextBox[] } {
  const nextStrokes = strokes.map((st) => {
    if (!selectedStrokeIds.has(st.id)) return st;
    const movedPoints: InkPoint[] = st.points.map((p) => ({
      ...p,
      x: round2(p.x + dx),
      y: round2(p.y + dy),
    }));
    const movedShapePoints = st.shapePoints?.map((p) => ({
      x: round2(p.x + dx),
      y: round2(p.y + dy),
    }));
    return {
      ...st,
      points: movedPoints,
      shapePoints: movedShapePoints,
      bbox: computePointsBBox(movedPoints, (st.size || 2) * 2),
    };
  });

  const nextImages = images.map((img) => {
    if (!selectedImageIds.has(img.id)) return img;
    return {
      ...img,
      x: img.x + dx,
      y: img.y + dy,
    };
  });

  const nextTextBoxes = textBoxes.map((tb) => {
    if (!selectedTextIds.has(tb.id)) return tb;
    return {
      ...tb,
      x: Math.round(tb.x + dx),
      y: Math.round(tb.y + dy),
    };
  });

  return { nextStrokes, nextImages, nextTextBoxes };
}

/**
 * Escala los elementos seleccionados desde una caja inicial a una nueva caja delimitadora
 */
export function scaleSelectedItems(
  strokes: InkStroke[],
  images: PageImage[],
  textBoxes: PageTextBox[],
  selectedStrokeIds: Set<string>,
  selectedImageIds: Set<string>,
  selectedTextIds: Set<string>,
  initialBBox: BoundingBox,
  targetBBox: BoundingBox
): { nextStrokes: InkStroke[]; nextImages: PageImage[]; nextTextBoxes: PageTextBox[] } {
  const initW = Math.max(10, initialBBox.maxX - initialBBox.minX);
  const initH = Math.max(10, initialBBox.maxY - initialBBox.minY);
  const targetW = Math.max(16, targetBBox.maxX - targetBBox.minX);
  const targetH = Math.max(16, targetBBox.maxY - targetBBox.minY);

  const scaleX = targetW / initW;
  const scaleY = targetH / initH;
  const avgScale = (scaleX + scaleY) / 2;

  const mapPt = <T extends { x: number; y: number }>(p: T): T => ({
    ...p,
    x: round2(targetBBox.minX + (p.x - initialBBox.minX) * scaleX),
    y: round2(targetBBox.minY + (p.y - initialBBox.minY) * scaleY),
  });

  const nextStrokes = strokes.map((st) => {
    if (!selectedStrokeIds.has(st.id)) return st;
    const scaledPoints = st.points.map(mapPt);
    const scaledShapePoints = st.shapePoints?.map(mapPt);
    const clampedScale = Math.max(0.5, Math.min(2.8, avgScale));
    const nextSize = round2(Math.max(1, (st.size || 2) * clampedScale));
    const nextSizeMm =
      typeof st.sizeMm === 'number' && st.sizeMm > 0
        ? Math.max(0.05, Number((st.sizeMm * clampedScale).toFixed(2)))
        : st.sizeMm;
    const nextInitialArcLength =
      typeof st.initialArcLength === 'number'
        ? round2(st.initialArcLength * avgScale)
        : st.initialArcLength;
    return {
      ...st,
      size: nextSize,
      sizeMm: nextSizeMm,
      initialArcLength: nextInitialArcLength,
      points: scaledPoints,
      shapePoints: scaledShapePoints,
      bbox: computePointsBBox(scaledPoints, nextSize * 2),
    };
  });

  const nextImages = images.map((img) => {
    if (!selectedImageIds.has(img.id)) return img;
    const initCx = img.x + img.width / 2;
    const initCy = img.y + img.height / 2;
    const newCx = targetBBox.minX + (initCx - initialBBox.minX) * scaleX;
    const newCy = targetBBox.minY + (initCy - initialBBox.minY) * scaleY;
    const rad = ((img.rotation || 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const localScaleW = Math.hypot(scaleX * cos, scaleY * sin);
    const localScaleH = Math.hypot(scaleX * sin, scaleY * cos);
    const newW = Math.max(24, round2(img.width * localScaleW));
    const newH = Math.max(24, round2(img.height * localScaleH));
    return {
      ...img,
      x: round2(newCx - newW / 2),
      y: round2(newCy - newH / 2),
      width: newW,
      height: newH,
    };
  });

  const nextTextBoxes = textBoxes.map((tb) => {
    if (!selectedTextIds.has(tb.id)) return tb;
    const { width: w, height: h } = getTextBoxDimensions(tb);
    const initCx = tb.x + w / 2;
    const initCy = tb.y + h / 2;
    const newCx = targetBBox.minX + (initCx - initialBBox.minX) * scaleX;
    const newCy = targetBBox.minY + (initCy - initialBBox.minY) * scaleY;
    const rad = ((tb.rotation || 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const localScaleW = Math.hypot(scaleX * cos, scaleY * sin);
    const localScaleH = Math.hypot(scaleX * sin, scaleY * cos);
    const newW = Math.max(64, Math.round(w * localScaleW));
    const newH = Math.max(44, Math.round(h * localScaleH));
    return {
      ...tb,
      x: Math.round(newCx - newW / 2),
      y: Math.round(newCy - newH / 2),
      width: newW,
      height: newH,
      manualWidth: true,
      fontSize: Math.max(10, Math.min(96, Math.round((tb.fontSize || 24) * avgScale))),
    };
  });

  return { nextStrokes, nextImages, nextTextBoxes };
}

/**
 * Rota los elementos seleccionados un ángulo `deltaAngleRad` alrededor del centro (cx, cy)
 */
export function rotateSelectedItems(
  strokes: InkStroke[],
  images: PageImage[],
  textBoxes: PageTextBox[],
  selectedStrokeIds: Set<string>,
  selectedImageIds: Set<string>,
  selectedTextIds: Set<string>,
  cx: number,
  cy: number,
  deltaAngleRad: number
): { nextStrokes: InkStroke[]; nextImages: PageImage[]; nextTextBoxes: PageTextBox[] } {
  const cos = Math.cos(deltaAngleRad);
  const sin = Math.sin(deltaAngleRad);

  const rotatePt = <T extends { x: number; y: number }>(p: T): T => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    return {
      ...p,
      x: round2(cx + dx * cos - dy * sin),
      y: round2(cy + dx * sin + dy * cos),
    };
  };

  const nextStrokes = strokes.map((st) => {
    if (!selectedStrokeIds.has(st.id)) return st;

    // Preservar rígidamente la geometría de cualquier figura (Dibujar Forma o Draw & Hold)
    if (st.shapeKind && st.shapePoints && st.shapePoints.length >= 2) {
      let baseControlPts = st.shapePoints;

      // Si un rectángulo, rombo o elipse aún está definido por 2 esquinas opuestas alineadas a los ejes,
      // expandir a sus vértices explícitos antes de aplicar la rotación.
      if (st.shapePoints.length === 2) {
        const minX = Math.min(st.shapePoints[0].x, st.shapePoints[1].x);
        const maxX = Math.max(st.shapePoints[0].x, st.shapePoints[1].x);
        const minY = Math.min(st.shapePoints[0].y, st.shapePoints[1].y);
        const maxY = Math.max(st.shapePoints[0].y, st.shapePoints[1].y);
        const midX = (minX + maxX) / 2;
        const midY = (minY + maxY) / 2;

        if (st.shapeKind === 'rectangle') {
          baseControlPts = [
            { x: minX, y: minY },
            { x: maxX, y: minY },
            { x: maxX, y: maxY },
            { x: minX, y: maxY },
          ];
        } else if (st.shapeKind === 'diamond') {
          baseControlPts = [
            { x: midX, y: minY },
            { x: maxX, y: midY },
            { x: midX, y: maxY },
            { x: minX, y: midY },
          ];
        } else if (st.shapeKind === 'ellipse') {
          const rx = (maxX - minX) / 2;
          const ry = (maxY - minY) / 2;
          const ellipsePts: { x: number; y: number }[] = [];
          for (let i = 0; i <= 48; i++) {
            const angle = (i / 48) * Math.PI * 2;
            ellipsePts.push({
              x: midX + Math.cos(angle) * rx,
              y: midY + Math.sin(angle) * ry,
            });
          }
          baseControlPts = ellipsePts;
        }
      }

      const rotatedShapePoints = baseControlPts.map(rotatePt);
      const rotatedOutline = buildShapeOutlinePoints(
        st.shapeKind,
        rotatedShapePoints,
        st.size || 3
      );
      return {
        ...st,
        shapePoints: rotatedShapePoints,
        points: rotatedOutline,
        bbox: computePointsBBox(rotatedOutline, (st.size || 2) * 2),
      };
    }

    const rotatedPoints = st.points.map(rotatePt);
    return {
      ...st,
      points: rotatedPoints,
      bbox: computePointsBBox(rotatedPoints, (st.size || 2) * 2),
    };
  });

  const deltaDeg = (deltaAngleRad * 180) / Math.PI;

  const nextImages = images.map((img) => {
    if (!selectedImageIds.has(img.id)) return img;
    const imgCx = img.x + img.width / 2;
    const imgCy = img.y + img.height / 2;
    const rotCenter = rotatePt({ x: imgCx, y: imgCy });
    const baseRot = img.rotation || 0;
    const nextRot = (((baseRot + deltaDeg) % 360) + 360) % 360;
    return {
      ...img,
      x: rotCenter.x - img.width / 2,
      y: rotCenter.y - img.height / 2,
      rotation: Number(nextRot.toFixed(2)),
    };
  });

  const nextTextBoxes = textBoxes.map((tb) => {
    if (!selectedTextIds.has(tb.id)) return tb;
    const { width: w, height: h } = getTextBoxDimensions(tb);
    const tbCx = tb.x + w / 2;
    const tbCy = tb.y + h / 2;
    const rotCenter = rotatePt({ x: tbCx, y: tbCy });
    const baseRot = tb.rotation || 0;
    const nextRot = (((baseRot + deltaDeg) % 360) + 360) % 360;
    return {
      ...tb,
      x: Math.round(rotCenter.x - w / 2),
      y: Math.round(rotCenter.y - h / 2),
      rotation: Number(nextRot.toFixed(2)),
    };
  });

  return { nextStrokes, nextImages, nextTextBoxes };
}

/**
 * Cambia el color y/o grosor de los trazos seleccionados conservando el historial Undo/Redo.
 */
export function restyleSelectedStrokes(
  strokes: InkStroke[],
  selectedStrokeIds: Set<string>,
  patch: { color?: string; sizeMm?: number; sizeMultiplier?: number }
): InkStroke[] {
  return strokes.map((st) => {
    if (!selectedStrokeIds.has(st.id)) return st;
    const subTool = st.tool === 'highlighter' ? 'highlighter' : 'pen';
    const minMm = st.tool === 'highlighter' ? 1.0 : 0.1;
    const maxMm = st.tool === 'highlighter' ? 12.0 : 2.5;
    let nextSize = st.size || 2;
    let nextSizeMm = st.sizeMm;

    if (typeof patch.sizeMm === 'number' && patch.sizeMm > 0) {
      nextSizeMm = Number(Math.max(minMm, Math.min(maxMm, patch.sizeMm)).toFixed(2));
      nextSize = round2(mmToPx(nextSizeMm, subTool));
    } else if (typeof patch.sizeMultiplier === 'number' && patch.sizeMultiplier > 0) {
      const curMm =
        typeof st.sizeMm === 'number' && st.sizeMm > 0
          ? st.sizeMm
          : st.tool === 'highlighter'
          ? nextSize / 4.5
          : nextSize / 8.6;
      nextSizeMm = Number(
        Math.max(minMm, Math.min(maxMm, curMm * patch.sizeMultiplier)).toFixed(2)
      );
      nextSize = round2(mmToPx(nextSizeMm, subTool));
    }

    const nextPoints =
      st.shapeKind === 'arrow' && st.shapePoints && st.shapePoints.length >= 2
        ? buildShapeOutlinePoints('arrow', st.shapePoints, nextSize)
        : st.points;

    return {
      ...st,
      color: patch.color ?? st.color,
      size: nextSize,
      sizeMm: nextSizeMm,
      points: nextPoints,
      bbox: computePointsBBox(nextPoints, nextSize * 2),
    };
  });
}
