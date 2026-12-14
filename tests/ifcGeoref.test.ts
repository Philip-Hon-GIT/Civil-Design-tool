import { describe, expect, it } from 'vitest';
import { readIfcGeoref } from '../src/core/ifcGeoref';

describe('readIfcGeoref', () => {
  it('reads eastings, northings, height and rotation', () => {
    const g = readIfcGeoref('#12=IFCMAPCONVERSION(#8,#11,569840.,7032930.,12.5,0.,1.,1.);\n');
    expect(g).toMatchObject({ eastings: 569840, northings: 7032930, height: 12.5, scale: 1 });
    expect(g?.rotation).toBeCloseTo(Math.PI / 2);
  });

  it('defaults optional values', () => {
    const g = readIfcGeoref('#5= IfcMapConversion(#1,#2,100.,200.,$,$,$,$);');
    expect(g).toEqual({ eastings: 100, northings: 200, height: 0, rotation: 0, scale: 1 });
  });

  it('returns null without a map conversion', () => {
    expect(readIfcGeoref('#1=IFCPROJECT($);')).toBeNull();
  });
});
