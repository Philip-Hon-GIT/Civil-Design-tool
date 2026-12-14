/** Georeferencing of an IFC file: where its local origin sits in the projected CRS. */
export interface IfcGeoref {
  eastings: number;
  northings: number;
  height: number;
  /** Rotation of the local x axis from grid east, counter-clockwise, in radians. */
  rotation: number;
  scale: number;
}

/**
 * Read IfcMapConversion from IFC (STEP) text. Returns null when the file has none, so the
 * caller can fall back to placing the model at the project origin.
 */
export function readIfcGeoref(ifcText: string): IfcGeoref | null {
  const m = /IFCMAPCONVERSION\s*\(([^;]*)\)\s*;/i.exec(ifcText);
  if (!m) return null;
  const args = (m[1] ?? '').split(',').map((s) => s.trim());
  const num = (i: number, fallback: number) => {
    const v = Number.parseFloat(args[i] ?? '');
    return Number.isFinite(v) ? v : fallback;
  };
  const eastings = num(2, NaN);
  const northings = num(3, NaN);
  if (!Number.isFinite(eastings) || !Number.isFinite(northings)) return null;
  return {
    eastings,
    northings,
    height: num(4, 0),
    rotation: Math.atan2(num(6, 0), num(5, 1)),
    scale: num(7, 1),
  };
}
