import type {
  BoundingBox,
  GeoJsonFeatureCollection,
  LayerVisibilityState,
  PropertyParcelProperties,
} from '../types/trout';

export const MITTEN_COLDWATER_ATTRIBUTION_FOOTER =
  'Data sources: U.S. Geological Survey (USGS) & Michigan DNR / State of Michigan GIS Open Data. Independent project — not affiliated with or endorsed by the MI DNR or any third-party mapping brand. Always verify current regulations at Michigan.gov/FishingGuide.';

export const PRINTABLE_MODE_QUERY_PARAM = 'printable';
export const MAP_ONLY_QUERY_PARAM = 'mapOnly';
export const BBOX_QUERY_PARAM = 'bbox';

export interface PrintableExportConfig {
  /**
   * When true, strips all county private tax-parcel boundary lines and private landowner
   * names so commercial/printable PDF maps display only public vs. private land shading
   * derived from state/federal open data.
   */
  printableMode: boolean;
}

function isTruthyParam(val: string | null): boolean {
  const norm = val?.trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes';
}

/**
 * Resolves whether printable data-hygiene mode is active.
 * Accepts an explicit boolean override or checks `?printable=1` / `?printable=true` in the URL.
 */
export function isPrintableModeEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') {
    return override;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    return isTruthyParam(params.get(PRINTABLE_MODE_QUERY_PARAM));
  } catch {
    return false;
  }
}

/**
 * Resolves whether all floating app UI chrome should be hidden for clean map-only PDF captures.
 * Active whenever `?printable=1` OR `?mapOnly=1` is present in the URL.
 */
export function isMapOnlyModeEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') {
    return override;
  }
  if (isPrintableModeEnabled()) {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    return isTruthyParam(params.get(MAP_ONLY_QUERY_PARAM));
  } catch {
    return false;
  }
}

/**
 * Parses `?bbox=minLng,minLat,maxLng,maxLat` from the URL so printable captures can
 * zoom directly onto a specific river corridor.
 */
export function parseBboxQueryParam(search?: string): BoundingBox | null {
  const rawSearch =
    typeof search === 'string'
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';
  if (!rawSearch) return null;
  try {
    const params = new URLSearchParams(rawSearch);
    const raw = params.get(BBOX_QUERY_PARAM);
    if (!raw) return null;
    const parts = raw.split(',').map((s) => Number.parseFloat(s.trim()));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
      return null;
    }
    const [minLng, minLat, maxLng, maxLat] = parts;
    if (minLng >= maxLng || minLat >= maxLat) {
      return null;
    }
    return [minLng, minLat, maxLng, maxLat];
  } catch {
    return null;
  }
}

/**
 * Enforces Printable PDF Data-Hygiene on MapLibre layer visibility:
 * disables county private parcel outlines/labels and Regrid tax-parcel tiles while
 * preserving state/federal public land shading (State Forests, USFS, PAD-US, CFA).
 */
export function applyPrintableLayerHygiene(
  visibility: LayerVisibilityState,
  printableMode: boolean,
): LayerVisibilityState {
  if (!printableMode) {
    return visibility;
  }
  return {
    ...visibility,
    privateParcels: false,
    publicLands: true,
    commercialForest: true,
  };
}

/**
 * Enforces Printable PDF Data-Hygiene on parcel GeoJSON collections:
 * removes every county/private tax parcel polygon and scrubs individual landowner PII
 * (`ownerName`, `ownerName2`, `address`, `parcelId`) so only state/federal public
 * land boundaries remain.
 */
export function stripPrivateParcelFeatures(
  parcels: GeoJsonFeatureCollection<PropertyParcelProperties>,
  printableMode: boolean,
): GeoJsonFeatureCollection<PropertyParcelProperties> {
  if (!printableMode) {
    return parcels;
  }

  return {
    type: 'FeatureCollection',
    features: parcels.features
      .filter(
        (feat) =>
          feat.properties.source !== 'county_gis' &&
          feat.properties.ownershipClass !== 'private_or_county',
      )
      .map((feat) => ({
        ...feat,
        properties: {
          ...feat.properties,
          ownerName: null,
          address: null,
          parcelId: null,
        },
      })),
  };
}
