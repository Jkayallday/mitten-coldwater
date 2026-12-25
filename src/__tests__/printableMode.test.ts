import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYER_VISIBILITY } from '../config/michiganData';
import type { GeoJsonFeatureCollection, PropertyParcelProperties } from '../types/trout';
import {
  applyPrintableLayerHygiene,
  MITTEN_COLDWATER_ATTRIBUTION_FOOTER,
  stripPrivateParcelFeatures,
} from '../utils/printableMode';

describe('Printable PDF Data-Hygiene Mode (Mitten Coldwater)', () => {
  it('disables private county parcels and keeps public lands + CFA enabled when printableMode is true', () => {
    const clean = applyPrintableLayerHygiene(
      { ...DEFAULT_LAYER_VISIBILITY, privateParcels: true, publicLands: false },
      true,
    );
    expect(clean.privateParcels).toBe(false);
    expect(clean.publicLands).toBe(true);
    expect(clean.commercialForest).toBe(true);

    const unchanged = applyPrintableLayerHygiene(DEFAULT_LAYER_VISIBILITY, false);
    expect(unchanged.privateParcels).toBe(true);
  });

  it('strips all county private tax parcels and scrubs owner PII while preserving public DNR surface boundaries', () => {
    const sample: GeoJsonFeatureCollection<PropertyParcelProperties> = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'county-priv-1',
          geometry: {
            type: 'Polygon',
            coordinates: [[[-85.5, 42.2], [-85.49, 42.2], [-85.49, 42.21], [-85.5, 42.2]]],
          },
          properties: {
            id: 'county-priv-1',
            source: 'county_gis',
            ownershipClass: 'private_or_county',
            ownerName: 'JANE DOE TRUST',
            ownerType: 'Private',
            parcelId: '39-01-123-456',
            county: 'Kalamazoo',
            address: '123 RIVER RD',
            propertyClass: 'Residential',
            acres: 4.5,
            plss: null,
            publicAccessNote: 'Private parcel',
            sourceLabel: 'Kalamazoo County GIS',
          },
        },
        {
          type: 'Feature',
          id: 'dnr-surf-1',
          geometry: {
            type: 'Polygon',
            coordinates: [[[-85.48, 42.2], [-85.47, 42.2], [-85.47, 42.21], [-85.48, 42.2]]],
          },
          properties: {
            id: 'dnr-surf-1',
            source: 'dnr_lots',
            ownershipClass: 'public_state',
            ownerName: 'State of Michigan (DNR)',
            ownerType: 'Public State Surface',
            parcelId: 'DNR-9981',
            county: 'Calhoun',
            address: null,
            propertyClass: 'State Game Area',
            acres: 82.0,
            plss: 'T3S R6W S12',
            publicAccessNote: 'Public DNR surface ownership',
            sourceLabel: 'MI DNR LOTS',
          },
        },
      ],
    };

    const sanitized = stripPrivateParcelFeatures(sample, true);
    expect(sanitized.features).toHaveLength(1);
    expect(sanitized.features[0].properties.ownershipClass).toBe('public_state');
    expect(sanitized.features[0].properties.ownerName).toBeNull();
    expect(sanitized.features[0].properties.parcelId).toBeNull();
    expect(sanitized.features[0].properties.address).toBeNull();

    const full = stripPrivateParcelFeatures(sample, false);
    expect(full.features).toHaveLength(2);
    expect(full.features[0].properties.ownerName).toBe('JANE DOE TRUST');
  });

  it('provides the required non-affiliation & data attribution footer copy', () => {
    expect(MITTEN_COLDWATER_ATTRIBUTION_FOOTER).toContain('U.S. Geological Survey (USGS)');
    expect(MITTEN_COLDWATER_ATTRIBUTION_FOOTER).toContain('Michigan DNR / State of Michigan GIS Open Data');
    expect(MITTEN_COLDWATER_ATTRIBUTION_FOOTER).toContain('not affiliated with or endorsed by the MI DNR');
    expect(MITTEN_COLDWATER_ATTRIBUTION_FOOTER).toContain('Michigan.gov/FishingGuide');
  });
});
