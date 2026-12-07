import 'fake-indexeddb/auto';

/**
 * Mock ligero de Path2D y localStorage para ejecutar pruebas unitarias de los motores
 * geométricos (writingEngine, eraserEngine, selectionEngine) en Node sin depender de un navegador.
 */

export interface MockPathCommand {
  op: 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'bezierCurveTo' | 'arc' | 'closePath' | 'addPath';
  args: number[];
}

export class MockPath2D {
  public readonly commands: MockPathCommand[] = [];

  moveTo(x: number, y: number): void {
    this.commands.push({ op: 'moveTo', args: [x, y] });
  }

  lineTo(x: number, y: number): void {
    this.commands.push({ op: 'lineTo', args: [x, y] });
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.commands.push({ op: 'quadraticCurveTo', args: [cpx, cpy, x, y] });
  }

  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number
  ): void {
    this.commands.push({ op: 'bezierCurveTo', args: [cp1x, cp1y, cp2x, cp2y, x, y] });
  }

  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean
  ): void {
    this.commands.push({
      op: 'arc',
      args: [x, y, radius, startAngle, endAngle, counterclockwise ? 1 : 0],
    });
  }

  closePath(): void {
    this.commands.push({ op: 'closePath', args: [] });
  }

  addPath(other: MockPath2D): void {
    this.commands.push({ op: 'addPath', args: [other?.commands?.length ?? 0] });
  }
}

if (typeof globalThis.Path2D === 'undefined') {
  (globalThis as unknown as { Path2D: typeof MockPath2D }).Path2D = MockPath2D;
}

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}
