import { beforeEach, describe, expect, it } from 'vitest';
import { loadWritingToolState, mmToPx } from './writingTypes';

describe('writingTypes', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('limita el porcentaje de estabilización cargado de localStorage entre 0 y 100', () => {
    localStorage.setItem(
      'tintel_writing_tool_state_v1',
      JSON.stringify({
        activeSubTool: 'pen',
        subTools: {
          pen: { stabilization: 250 },
        },
      })
    );
    expect(loadWritingToolState().subTools.pen.stabilization).toBe(100);

    localStorage.setItem(
      'tintel_writing_tool_state_v1',
      JSON.stringify({
        activeSubTool: 'pen',
        subTools: {
          pen: { stabilization: -40 },
        },
      })
    );
    expect(loadWritingToolState().subTools.pen.stabilization).toBe(0);
  });

  it('mmToPx mantiene mínimos positivos para pluma y marcador', () => {
    expect(mmToPx(0.01, 'pen')).toBeGreaterThanOrEqual(0.85);
    expect(mmToPx(0.1, 'highlighter')).toBeGreaterThanOrEqual(6);
  });

  it('persiste velocityResponse con valor por defecto 50 y acotado entre 0 y 100', () => {
    expect(loadWritingToolState().subTools.pen.velocityResponse).toBe(50);

    localStorage.setItem(
      'tintel_writing_tool_state_v1',
      JSON.stringify({ subTools: { pen: { velocityResponse: 85 } } })
    );
    expect(loadWritingToolState().subTools.pen.velocityResponse).toBe(85);

    localStorage.setItem(
      'tintel_writing_tool_state_v1',
      JSON.stringify({ subTools: { pen: { velocityResponse: 180 } } })
    );
    expect(loadWritingToolState().subTools.pen.velocityResponse).toBe(100);

    localStorage.setItem(
      'tintel_writing_tool_state_v1',
      JSON.stringify({ subTools: { pen: { velocityResponse: -25 } } })
    );
    expect(loadWritingToolState().subTools.pen.velocityResponse).toBe(0);
  });

  it('permite activar y desactivar Draw & Hold de forma independiente para Pluma y Marcador', () => {
    const defaults = loadWritingToolState();
    expect(defaults.subTools.pen.drawAndHoldEnabled).toBe(true);
    expect(defaults.subTools.highlighter.drawAndHoldEnabled).toBe(true);

    localStorage.setItem(
      'tintel_writing_tool_state_v1',
      JSON.stringify({
        subTools: {
          pen: { drawAndHoldEnabled: false },
          highlighter: { drawAndHoldEnabled: true },
        },
      })
    );
    const loaded1 = loadWritingToolState();
    expect(loaded1.subTools.pen.drawAndHoldEnabled).toBe(false);
    expect(loaded1.subTools.highlighter.drawAndHoldEnabled).toBe(true);

    localStorage.setItem(
      'tintel_writing_tool_state_v1',
      JSON.stringify({
        subTools: {
          pen: { drawAndHoldEnabled: true },
          highlighter: { drawAndHoldEnabled: false },
        },
      })
    );
    const loaded2 = loadWritingToolState();
    expect(loaded2.subTools.pen.drawAndHoldEnabled).toBe(true);
    expect(loaded2.subTools.highlighter.drawAndHoldEnabled).toBe(false);
  });
});
