import type Instance from '@giro3d/giro3d/core/Instance.js';
import type { FragmentsModel, FragmentsModels } from '@thatopen/fragments';
import { Color, Group, PerspectiveCamera, Vector2 } from 'three';
import { readIfcGeoref } from '../core/ifcGeoref';
import type { Point2 } from '../core/projects';
import workerUrl from '@thatopen/fragments/worker?url';

export interface LoadedIfc {
  name: string;
  setVisible(visible: boolean): void;
  remove(): void;
}

/** One property row for the selection panel. */
export interface IfcProperty {
  group: string;
  name: string;
  value: string;
}

const HIGHLIGHT = {
  color: new Color('#ffd400'),
  renderedFaces: 1, // RenderedFaces.TWO
  opacity: 1,
  transparent: false,
};

/**
 * IFC models shown in the Giro3D scene, using That Open Engine (fragments + web-ifc).
 * The library and its WASM load on first use, so the app starts as fast as before.
 * IFC files are converted to fragments in the browser and placed in UTM with their
 * IfcMapConversion (or at the project origin when they have none).
 */
export class IfcModels {
  private fragments: Promise<FragmentsModels> | null = null;
  private readonly models = new Map<
    string,
    { model: FragmentsModel; root: Group; view: PerspectiveCamera }
  >();
  private selected: { model: FragmentsModel; localId: number } | null = null;
  private count = 0;

  constructor(
    private readonly instance: Instance,
    private readonly origin: Point2,
  ) {}

  private get camera() {
    return this.instance.view.camera as PerspectiveCamera;
  }

  private init(): Promise<FragmentsModels> {
    this.fragments ??= (async () => {
      const { FragmentsModels } = await import('@thatopen/fragments');
      const fragments = new FragmentsModels(workerUrl);
      // Models are placed by their own georeferencing, not relative to each other.
      fragments.settings.autoCoordinate = false;
      // Fragments streams geometry for the current view; refresh it as the camera moves.
      this.instance.addEventListener('after-camera-update', () => void this.refresh());
      return fragments;
    })();
    return this.fragments;
  }

  /**
   * Fragments culls with its camera's frustum, but Giro3D sets near/far only at render
   * time (the camera's far plane is not usable between frames). Give fragments a copy of
   * the view camera with a fixed, wide near/far range.
   */
  private syncView(view: PerspectiveCamera) {
    view.copy(this.camera, false);
    view.near = 0.5;
    view.far = 100_000;
    view.updateProjectionMatrix();
    view.updateMatrixWorld(true);
  }

  private async refresh() {
    if (!this.fragments || this.models.size === 0) return;
    for (const { view } of this.models.values()) this.syncView(view);
    await (await this.fragments).update(true);
    // Giro3D does not update world matrices every frame; fragments adds and moves meshes.
    for (const { root } of this.models.values()) root.updateMatrixWorld(true);
    this.instance.notifyChange();
  }

  async add(file: File): Promise<LoadedIfc> {
    const fragments = await this.init();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const georef = readIfcGeoref(new TextDecoder().decode(bytes.subarray(0, 200_000)));

    const { IfcImporter } = await import('@thatopen/fragments');
    const importer = new IfcImporter();
    importer.wasm = { path: `${import.meta.env.BASE_URL}wasm/`, absolute: true };
    const frag = await importer.process({ bytes });

    const id = `ifc-${++this.count}`;
    const view = new PerspectiveCamera();
    const model = await fragments.load(frag, { modelId: id, camera: view });

    // web-ifc delivers Y-up geometry; Giro3D is Z-up in UTM metres.
    const root = new Group();
    root.name = file.name;
    root.rotation.set(Math.PI / 2, 0, 0);
    const placement = new Group();
    placement.position.set(
      georef?.eastings ?? this.origin.x,
      georef?.northings ?? this.origin.y,
      georef?.height ?? 0,
    );
    placement.rotation.z = georef?.rotation ?? 0;
    placement.add(root);
    // The importer moves geometry near the origin and reports the shift as coordinates.
    const [cx = 0, cy = 0, cz = 0] = await model.getCoordinates();
    model.object.position.set(-cx, -cy, -cz);
    root.add(model.object);
    this.instance.add(placement);
    placement.updateMatrixWorld(true);
    this.models.set(id, { model, root, view });
    await this.refresh();

    return {
      name: file.name,
      setVisible: (visible) => {
        placement.visible = visible;
        this.instance.notifyChange();
      },
      remove: () => {
        if (this.selected?.model === model) this.selected = null;
        this.instance.remove(placement);
        this.models.delete(id);
        void fragments.disposeModel(id).then(() => this.instance.notifyChange());
      },
    };
  }

  /**
   * Select the IFC object under a screen position (client pixels) and return its
   * properties, or null when nothing was hit.
   */
  async pick(clientX: number, clientY: number): Promise<IfcProperty[] | null> {
    if (!this.fragments || this.models.size === 0) return null;
    const mouse = new Vector2(clientX, clientY);
    const dom = this.instance.renderer.domElement;
    let best: { model: FragmentsModel; localId: number; distance: number } | null = null;
    for (const { model, root } of this.models.values()) {
      if (!root.parent?.visible) continue;
      const hit = await model.raycast({ camera: this.camera, mouse, dom });
      if (hit && (!best || hit.distance < best.distance))
        best = { model, localId: hit.localId, distance: hit.distance };
    }
    if (this.selected) await this.selected.model.resetHighlight([this.selected.localId]);
    this.selected = best && { model: best.model, localId: best.localId };
    if (best) await best.model.highlight([best.localId], HIGHLIGHT);
    await this.refresh();
    if (!best) return null;

    const [data] = await best.model.getItemsData([best.localId], {
      attributesDefault: true,
      relations: { IsDefinedBy: { attributes: true, relations: true } },
    });
    return data ? flattenItem(data) : [];
  }
}

type ItemValue = { value?: unknown } | ItemRecord[] | undefined;
type ItemRecord = Record<string, ItemValue>;

/** Turn That Open's item data (attributes + property sets) into flat rows. */
export function flattenItem(item: ItemRecord): IfcProperty[] {
  const rows: IfcProperty[] = [];
  const valueOf = (v: ItemValue) =>
    v && !Array.isArray(v) && v.value !== undefined && v.value !== null ? String(v.value) : null;
  for (const [name, v] of Object.entries(item)) {
    const value = valueOf(v);
    if (value !== null) rows.push({ group: 'Attributes', name: name.replace(/^_/, ''), value });
  }
  const psets = item.IsDefinedBy;
  if (Array.isArray(psets)) {
    for (const pset of psets) {
      const group = valueOf(pset.Name) ?? 'Properties';
      const props = pset.HasProperties;
      if (!Array.isArray(props)) continue;
      for (const p of props) {
        const value = valueOf(p.NominalValue);
        if (value !== null) rows.push({ group, name: valueOf(p.Name) ?? '?', value });
      }
    }
  }
  return rows;
}
