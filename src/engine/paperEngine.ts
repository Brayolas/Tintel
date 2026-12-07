import type { PageTextBox, PaperColor, PaperTemplate } from '../types/tintel';

/**
 * Resuelve un identificador simbolico de color de papel ('cream', 'white', 'dark', 'blueprint')
 * o un #hex personalizado a un color CSS hexadecimal valido (#rrggbb).
 */
export function resolvePaperBackgroundHex(paperColor?: PaperColor): string {
  switch (paperColor) {
    case 'cream':
      return '#fbf8f1';
    case 'white':
      return '#ffffff';
    case 'dark':
      return '#18181b';
    case 'blueprint':
      return '#0c2340';
    default:
      if (typeof paperColor === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(paperColor.trim())) {
        return paperColor.trim();
      }
      return '#fbf8f1';
  }
}

/**
 * Renderiza el fondo de papel y su plantilla (Blanco, Cuadriculado, Rayado, Punteado, Cornell)
 * sobre un contexto 2D escalado para HiDPI.
 */
export function renderPaperTemplate(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  template: PaperTemplate,
  paperColor: PaperColor
) {
  ctx.save();

  const palettes: Record<
    string,
    { bg: string; line: string; accentLine: string; dot: string }
  > = {
    cream: {
      bg: '#fbf8f1',
      line: 'rgba(148, 163, 184, 0.28)',
      accentLine: 'rgba(239, 68, 68, 0.35)',
      dot: 'rgba(100, 116, 139, 0.38)',
    },
    white: {
      bg: '#ffffff',
      line: 'rgba(148, 163, 184, 0.25)',
      accentLine: 'rgba(244, 63, 94, 0.32)',
      dot: 'rgba(100, 116, 139, 0.35)',
    },
    dark: {
      bg: '#18181b',
      line: 'rgba(255, 255, 255, 0.08)',
      accentLine: 'rgba(56, 189, 248, 0.28)',
      dot: 'rgba(255, 255, 255, 0.18)',
    },
    blueprint: {
      bg: '#0c2340',
      line: 'rgba(56, 189, 248, 0.16)',
      accentLine: 'rgba(125, 211, 252, 0.35)',
      dot: 'rgba(125, 211, 252, 0.3)',
    },
  };

  let palette = palettes[paperColor] || palettes.cream;
  if (typeof paperColor === 'string' && paperColor.startsWith('#')) {
    const clean = paperColor.replace('#', '').trim();
    const full =
      clean.length === 3
        ? clean
            .split('')
            .map((c) => c + c)
            .join('')
        : clean;
    const r = parseInt(full.slice(0, 2), 16) || 0;
    const g = parseInt(full.slice(2, 4), 16) || 0;
    const b = parseInt(full.slice(4, 6), 16) || 0;
    const isDark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 140;

    palette = {
      bg: paperColor,
      line: isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(148, 163, 184, 0.28)',
      accentLine: isDark ? 'rgba(56, 189, 248, 0.30)' : 'rgba(239, 68, 68, 0.35)',
      dot: isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(100, 116, 139, 0.38)',
    };
  }

  // Fondo de hoja
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, width, height);

  const headerMargin = 92;

  if (template === 'grid') {
    const step = 28;
    ctx.strokeStyle = palette.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < width; x += step) {
      const rx = Math.floor(x) + 0.5;
      ctx.moveTo(rx, 0);
      ctx.lineTo(rx, height);
    }
    for (let y = step; y < height; y += step) {
      const ry = Math.floor(y) + 0.5;
      ctx.moveTo(0, ry);
      ctx.lineTo(width, ry);
    }
    ctx.stroke();
  } else if (template === 'ruled') {
    const lineSpacing = 34;
    ctx.strokeStyle = palette.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = headerMargin; y < height - 40; y += lineSpacing) {
      const ry = Math.floor(y) + 0.5;
      ctx.moveTo(0, ry);
      ctx.lineTo(width, ry);
    }
    ctx.stroke();

    // Línea de margen vertical izquierda
    ctx.strokeStyle = palette.accentLine;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const rx = Math.floor(88) + 0.5;
    ctx.moveTo(rx, 0);
    ctx.lineTo(rx, height);
    ctx.stroke();
  } else if (template === 'cornell') {
    const lineSpacing = 34;
    const cueColumnX = 215;
    const summaryRowY = height - 165;

    // Líneas horizontales en zona de notas
    ctx.strokeStyle = palette.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = headerMargin + lineSpacing; y < summaryRowY; y += lineSpacing) {
      const ry = Math.floor(y) + 0.5;
      ctx.moveTo(cueColumnX, ry);
      ctx.lineTo(width - 36, ry);
    }
    ctx.stroke();

    // Líneas divisorias Cornell principales
    ctx.strokeStyle = palette.accentLine;
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.moveTo(36, Math.floor(headerMargin) + 0.5);
    ctx.lineTo(width - 36, Math.floor(headerMargin) + 0.5);
    ctx.moveTo(Math.floor(cueColumnX) + 0.5, headerMargin);
    ctx.lineTo(Math.floor(cueColumnX) + 0.5, summaryRowY);
    ctx.moveTo(36, Math.floor(summaryRowY) + 0.5);
    ctx.lineTo(width - 36, Math.floor(summaryRowY) + 0.5);
    ctx.stroke();
  } else if (template === 'dotted') {
    const step = 28;
    const radius = 1.35;
    ctx.fillStyle = palette.dot;
    ctx.beginPath();
    for (let x = step; x < width - 16; x += step) {
      for (let y = step; y < height - 16; y += step) {
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Envuelve un párrafo en líneas que respetan el ancho máximo disponible en píxeles (word-wrap),
 * dividiendo palabras extremadamente largas por carácter para evitar desbordes fuera de la caja.
 */
function wrapParagraphLines(
  ctx: CanvasRenderingContext2D,
  paragraph: string,
  maxWidth: number
): string[] {
  if (!paragraph) return [''];
  if (ctx.measureText(paragraph).width <= maxWidth) return [paragraph];

  const words = paragraph.split(/(\s+)/);
  const lines: string[] = [];
  let currentLine = '';

  for (const token of words) {
    if (!token) continue;
    const candidate = currentLine + token;
    if (ctx.measureText(candidate).width <= maxWidth) {
      currentLine = candidate;
    } else if (currentLine.length === 0) {
      // Palabra individual más ancha que la caja: partir por caracteres
      let chunk = '';
      for (const ch of token) {
        if (chunk && ctx.measureText(chunk + ch).width > maxWidth) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      currentLine = chunk;
    } else {
      lines.push(currentLine.trimEnd());
      const trimmedToken = token.trimStart();
      if (trimmedToken && ctx.measureText(trimmedToken).width > maxWidth) {
        let chunk = '';
        for (const ch of trimmedToken) {
          if (chunk && ctx.measureText(chunk + ch).width > maxWidth) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        currentLine = chunk;
      } else {
        currentLine = trimmedToken;
      }
    }
  }

  if (currentLine.length > 0 || lines.length === 0) {
    lines.push(currentLine);
  }
  return lines;
}

/**
 * Renderiza cuadros de texto sobre un contexto 2D con ajuste de línea automático (word-wrap),
 * alineación y subrayado fiel a la vista interactiva del lienzo.
 */
export function renderTextBoxesToCanvas(
  ctx: CanvasRenderingContext2D,
  textBoxes: PageTextBox[] | undefined
) {
  if (!textBoxes || textBoxes.length === 0) return;

  for (const tb of textBoxes) {
    if (!tb.text) continue;
    ctx.save();
    const weight = tb.bold ? '700' : '400';
    const style = tb.italic ? 'italic' : 'normal';
    const fontSize = tb.fontSize || 24;
    const fontFamily = tb.fontFamily || 'Inter, system-ui, sans-serif';
    ctx.font = `${style} ${weight} ${fontSize}px ${fontFamily}`;
    ctx.fillStyle = tb.color || '#000000';
    ctx.strokeStyle = tb.color || '#000000';
    ctx.textBaseline = 'top';

    const boxW = Math.max(88, tb.width || 110);
    const boxH = Math.max(76, tb.height || 86);
    if (tb.rotation) {
      const cx = tb.x + boxW / 2;
      const cy = tb.y + boxH / 2;
      ctx.translate(cx, cy);
      ctx.rotate((tb.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }
    const pad = 8;
    const maxLineW = Math.max(24, boxW - pad * 2);
    const lineHeight = fontSize * 1.32;

    const rawParagraphs = tb.text.split('\n');
    const wrappedLines: string[] = [];
    for (const para of rawParagraphs) {
      wrappedLines.push(...wrapParagraphLines(ctx, para, maxLineW));
    }

    wrappedLines.forEach((line, idx) => {
      const yPos = tb.y + pad + idx * lineHeight;
      let xPos = tb.x + pad;
      if (tb.alignment === 'center') {
        ctx.textAlign = 'center';
        xPos = tb.x + boxW / 2;
      } else if (tb.alignment === 'right') {
        ctx.textAlign = 'right';
        xPos = tb.x + boxW - pad;
      } else {
        ctx.textAlign = 'left';
      }

      ctx.fillText(line, xPos, yPos);

      if (tb.underline && line.trim().length > 0) {
        const lineW = ctx.measureText(line).width;
        const underlineY = yPos + fontSize * 1.08;
        let uStart = xPos;
        if (tb.alignment === 'center') uStart = xPos - lineW / 2;
        else if (tb.alignment === 'right') uStart = xPos - lineW;

        ctx.lineWidth = Math.max(1, fontSize * 0.065);
        ctx.beginPath();
        ctx.moveTo(uStart, underlineY);
        ctx.lineTo(uStart + lineW, underlineY);
        ctx.stroke();
      }
    });
    ctx.restore();
  }
}
