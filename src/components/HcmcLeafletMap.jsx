import L from 'leaflet';
import { useEffect, useRef } from 'react';
import { useLanguage } from '../i18n/LanguageContext';
import { classifyIndexValueLang } from '../i18n/indexLabels';
import {
  renderRasterToDataUrl,
  sampleRasterAtLatLng,
} from '../services/geotiffProcessor';
import {
  getRgbForIndex,
  INDEX_METADATA,
} from '../shared/indices';

function pointInRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function extractBoundaryRings(features) {
  const rings = [];
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  const pushPolygon = (polyCoords) => {
    if (!polyCoords.length || !polyCoords[0]?.length) return;
    const outer = polyCoords[0];
    let rMinLng = Infinity;
    let rMaxLng = -Infinity;
    let rMinLat = Infinity;
    let rMaxLat = -Infinity;
    for (const [lng, lat] of outer) {
      if (lng < rMinLng) rMinLng = lng;
      if (lng > rMaxLng) rMaxLng = lng;
      if (lat < rMinLat) rMinLat = lat;
      if (lat > rMaxLat) rMaxLat = lat;
    }
    if (rMinLng < minLng) minLng = rMinLng;
    if (rMaxLng > maxLng) maxLng = rMaxLng;
    if (rMinLat < minLat) minLat = rMinLat;
    if (rMaxLat > maxLat) maxLat = rMaxLat;

    rings.push({
      outer,
      holes: polyCoords.slice(1),
      minLng: rMinLng,
      maxLng: rMaxLng,
      minLat: rMinLat,
      maxLat: rMaxLat,
    });
  };

  for (const feat of features) {
    if (!feat?.geometry) continue;
    if (feat.geometry.type === 'Polygon') {
      pushPolygon(feat.geometry.coordinates);
    } else if (feat.geometry.type === 'MultiPolygon') {
      for (const poly of feat.geometry.coordinates) {
        pushPolygon(poly);
      }
    }
  }

  return { rings, minLng, maxLng, minLat, maxLat };
}

function pointInBoundaryRings(lng, lat, rings) {
  for (let i = 0; i < rings.length; i++) {
    const r = rings[i];
    if (lng < r.minLng || lng > r.maxLng || lat < r.minLat || lat > r.maxLat) continue;
    if (!pointInRing(lng, lat, r.outer)) continue;
    let inHole = false;
    for (let h = 0; h < r.holes.length; h++) {
      if (pointInRing(lng, lat, r.holes[h])) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function getFeatureOuterRings(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates
      .map((poly) => poly[0])
      .filter((r) => Array.isArray(r) && r.length > 0);
  }
  return geometry.coordinates?.[0] && geometry.coordinates[0].length > 0
    ? [geometry.coordinates[0]]
    : [];
}

function rgbToHex(rgb) {
  return `#${((1 << 24) + (rgb[0] << 16) + (rgb[1] << 8) + rgb[2]).toString(16).slice(1)}`;
}

function renderGeoJsonGeeRaster(geojson, activeIndex, customBoundary, visRange) {
  if (!geojson.features.length) return null;

  const samples = geojson.features
    .map((f) => ({
      lng: f.properties.centroidLng,
      lat: f.properties.centroidLat,
      val: f.properties[activeIndex],
      rings: getFeatureOuterRings(f.geometry),
    }))
    .filter((s) => Number.isFinite(s.val));

  if (samples.length === 0) return null;
  const customMaskCheck = Boolean(customBoundary && customBoundary.geojson.features.length > 0);
  if (!customMaskCheck && !samples.some((s) => s.rings.length > 0)) return null;

  let stretchLo = visRange?.min;
  let stretchHi = visRange?.max;
  if (
    (stretchLo === undefined || stretchHi === undefined) &&
    visRange?.mode !== 'fixed' &&
    samples.length > 1
  ) {
    const vals = samples.map((s) => s.val);
    const sMin = Math.min(...vals);
    const sMax = Math.max(...vals);
    if (sMax - sMin > 1e-6) {
      stretchLo = sMin;
      stretchHi = sMax;
    }
  }

  const customMask =
    customBoundary && customBoundary.geojson.features.length > 0
      ? extractBoundaryRings(customBoundary.geojson.features)
      : null;

  let minLng = customMask ? customMask.minLng : 106.35;
  let maxLng = customMask ? customMask.maxLng : 107.02;
  let minLat = customMask ? customMask.minLat : 10.36;
  let maxLat = customMask ? customMask.maxLat : 11.16;

  if (!customMask) {
    for (const s of samples) {
      for (const ring of s.rings) {
        for (const [lng, lat] of ring) {
          if (lng < minLng) minLng = lng;
          if (lng > maxLng) maxLng = lng;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
      }
    }
  }

  const width = 200;
  const height = 230;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const imgData = ctx.createImageData(width, height);
  const pixels = imgData.data;

  for (let r = 0; r < height; r++) {
    const lat = maxLat - ((r + 0.5) / height) * (maxLat - minLat);
    for (let c = 0; c < width; c++) {
      const lng = minLng + ((c + 0.5) / width) * (maxLng - minLng);
      const offset = (r * width + c) * 4;

      let inside = false;
      if (customMask) {
        inside = pointInBoundaryRings(lng, lat, customMask.rings);
      } else {
        for (let k = 0; k < samples.length; k++) {
          if (samples[k].rings.some((ring) => pointInRing(lng, lat, ring))) {
            inside = true;
            break;
          }
        }
      }

      if (!inside) {
        pixels[offset + 3] = 0;
        continue;
      }

      let num = 0;
      let den = 0;
      let exactVal = null;
      for (let k = 0; k < samples.length; k++) {
        const dLng = lng - samples[k].lng;
        const dLat = lat - samples[k].lat;
        const d2 = dLng * dLng + dLat * dLat;
        if (d2 < 1e-9) {
          exactVal = samples[k].val;
          break;
        }
        const w = 1 / Math.pow(d2, 1.35);
        num += w * samples[k].val;
        den += w;
      }

      const val = exactVal !== null ? exactVal : den > 0 ? num / den : samples[0].val;
      const [red, green, blue] = getRgbForIndex(activeIndex, val, stretchLo, stretchHi);
      pixels[offset] = red;
      pixels[offset + 1] = green;
      pixels[offset + 2] = blue;
      pixels[offset + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return {
    dataUrl: canvas.toDataURL('image/png'),
    bounds: [
      [minLat, minLng],
      [maxLat, maxLng],
    ],
  };
}

function shouldUseVectorChoropleth(geojson, activeRaster, swipeCompare, customBoundary, activeIndex) {
  if (activeRaster || swipeCompare || !geojson || geojson.features.length === 0) {
    return false;
  }
  const hasAnyValue = geojson.features.some((f) => Number.isFinite(f?.properties?.[activeIndex]));
  if (!hasAnyValue) return false;
  const hasCustom = Boolean(customBoundary && customBoundary.geojson.features.length > 0);
  return hasCustom || geojson.features.length > 25;
}

const BASEMAPS = {
  light: {
    url: 'https://mt{s}.google.com/vt/lyrs=m&hl=vi&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    attribution: '&copy; Google Maps',
  },
  satellite: {
    url: 'https://mt{s}.google.com/vt/lyrs=y&hl=vi&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    attribution: '&copy; Google Satellite',
  },
  osm: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri',
  },
};

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isReadableTextName(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (/^[\d\s.,_-]+$/.test(trimmed)) return false;
  return /\p{L}/u.test(trimmed);
}

function extractFeatureTitle(props) {
  const priorityKeys = [
    'districtName',
    'Ten_Xa',
    'TEN_XA',
    'Ten_Phuong',
    'TEN_PHUONG',
    'NAME_3',
    'VARNAME_3',
    'ADM3_VI',
    'ADM3_EN',
    'Xa',
    'XA',
    'Phuong',
    'PHUONG',
    'TenXa',
    'TENXA',
    'TenPhuong',
    'Ten_DVHC',
    'TEN_DVHC',
    'TENDVHC',
    'Ten_Huyen',
    'TEN_HUYEN',
    'NAME_2',
    'ADM2_VI',
    'ADM2_EN',
    'Ten',
    'TEN',
    'Name',
    'NAME',
  ];

  for (const k of priorityKeys) {
    const v = props[k];
    if (isReadableTextName(v)) return v.trim();
  }
  for (const [k, v] of Object.entries(props)) {
    if (/^(id|fid|gid|objectid|ma_|code)/i.test(k)) continue;
    if (isReadableTextName(v)) return v.trim();
  }
  for (const v of Object.values(props)) {
    if (isReadableTextName(v)) return v.trim();
  }
  return 'Đơn vị hành chính';
}

function buildHoverTooltipHtml(title) {
  return `<div class="gee-tooltip-inner">${escapeHtml(title)}</div>`;
}

function findNearestDistrictProps(geojson, lat, lng, fallbackName) {
  if (!geojson || geojson.features.length === 0) {
    return {
      districtId: 'custom-feature',
      districtName: fallbackName,
      districtType: 'Đơn vị hành chính',
      areaKm2: 0,
      centroidLat: lat,
      centroidLng: lng,
      period: '',
      lst: null,
      ndvi: null,
      tvdi: null,
      vci: null,
      tci: null,
      vhi: null,
      classification: 'Chưa có dữ liệu',
    };
  }

  let best = geojson.features[0].properties;
  let bestD2 = Infinity;
  for (const f of geojson.features) {
    const p = f.properties;
    const d2 = Math.pow(p.centroidLat - lat, 2) + Math.pow(p.centroidLng - lng, 2);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = p;
    }
  }

  return {
    ...best,
    districtName: fallbackName,
  };
}

export function HcmcLeafletMap({
  geojson,
  activeIndex,
  basemap,
  showBoundary,
  showChoropleth,
  showLabels,
  opacity = 1,
  heightClass = 'h-[560px]',
  interactive = true,
  frameless = false,
  activeRaster = null,
  customBoundary = null,
  visRange = { mode: 'auto' },
  swipeCompare = null,
  mapId = 'primary',
  syncView = null,
  onViewChange,
  onSelectDistrict,
}) {
  const { isEn } = useLanguage();
  const isEnRef = useRef(isEn);
  isEnRef.current = isEn;
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const tileLayerRef = useRef(null);
  const rasterOverlayRef = useRef(null);
  const swipeLeftOverlayRef = useRef(null);
  const swipeRightOverlayRef = useRef(null);
  const geoLayerRef = useRef(null);
  const labelGroupRef = useRef(null);
  const activeRasterRef = useRef(activeRaster);
  activeRasterRef.current = activeRaster;
  const geojsonRef = useRef(geojson);
  geojsonRef.current = geojson;
  const swipePercentRef = useRef(swipeCompare?.swipePercent ?? 50);
  swipePercentRef.current = swipeCompare?.swipePercent ?? 50;
  const hasSwipeRef = useRef(Boolean(swipeCompare));
  hasSwipeRef.current = Boolean(swipeCompare);
  const onViewChangeRef = useRef(onViewChange);
  onViewChangeRef.current = onViewChange;
  const mapIdRef = useRef(mapId);
  mapIdRef.current = mapId;
  const suppressSyncRef = useRef(false);
  const fittedBoundaryKeyRef = useRef(null);

  const updateSwipeClip = () => {
    const map = mapRef.current;
    if (!map || !map._mapPane) return;
    const leftPane = map.getPane('compareLeftPane');
    const rightPane = map.getPane('compareRightPane');
    if (!leftPane || !rightPane) return;

    if (!hasSwipeRef.current) {
      leftPane.style.clip = '';
      rightPane.style.clip = '';
      return;
    }

    const size = map.getSize();
    const nw = map.containerPointToLayerPoint([0, 0]);
    const se = map.containerPointToLayerPoint([size.x, size.y]);
    const pct = Math.min(100, Math.max(0, swipePercentRef.current));
    const clipX = Math.round(nw.x + ((se.x - nw.x) * pct) / 100);

    leftPane.style.clip = `rect(${nw.y}px, ${clipX}px, ${se.y}px, ${nw.x}px)`;
    rightPane.style.clip = `rect(${nw.y}px, ${se.x}px, ${se.y}px, ${clipX}px)`;
  };

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [10.74, 106.68],
      zoom: 10,
      minZoom: 7,
      maxZoom: 18,
      zoomControl: interactive,
      scrollWheelZoom: interactive,
      dragging: interactive,
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
    });

    const leftPane = map.createPane('compareLeftPane');
    leftPane.style.zIndex = '350';
    leftPane.style.pointerEvents = 'none';

    const rightPane = map.createPane('compareRightPane');
    rightPane.style.zIndex = '351';
    rightPane.style.pointerEvents = 'none';

    const baseCfg = BASEMAPS[basemap];
    tileLayerRef.current = L.tileLayer(baseCfg.url, {
      attribution: baseCfg.attribution,
      ...(baseCfg.subdomains ? { subdomains: baseCfg.subdomains } : {}),
    }).addTo(map);

    labelGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    map.on('move zoom viewreset resize', updateSwipeClip);

    map.on('moveend', () => {
      if (suppressSyncRef.current || !onViewChangeRef.current || !mapRef.current) return;
      const c = map.getCenter();
      onViewChangeRef.current([c.lat, c.lng], map.getZoom(), mapIdRef.current);
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!mapRef.current || !map._mapPane || !containerRef.current) return;
      map.invalidateSize({ animate: false });
      updateSwipeClip();
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
      mapRef.current = null;
      map.off();
      map.stop();
      map.remove();
      tileLayerRef.current = null;
      rasterOverlayRef.current = null;
      swipeLeftOverlayRef.current = null;
      swipeRightOverlayRef.current = null;
      geoLayerRef.current = null;
      labelGroupRef.current = null;
    };
  }, [interactive]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !syncView || syncView.sourceId === mapId) return;
    suppressSyncRef.current = true;
    map.setView(syncView.center, syncView.zoom, { animate: false });
    setTimeout(() => {
      suppressSyncRef.current = false;
    }, 0);
  }, [syncView, mapId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }
    const cfg = BASEMAPS[basemap];
    tileLayerRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      ...(cfg.subdomains ? { subdomains: cfg.subdomains } : {}),
    }).addTo(map);
    tileLayerRef.current.bringToBack();
  }, [basemap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (rasterOverlayRef.current) {
      map.removeLayer(rasterOverlayRef.current);
      rasterOverlayRef.current = null;
    }
    if (swipeLeftOverlayRef.current) {
      map.removeLayer(swipeLeftOverlayRef.current);
      swipeLeftOverlayRef.current = null;
    }
    if (swipeRightOverlayRef.current) {
      map.removeLayer(swipeRightOverlayRef.current);
      swipeRightOverlayRef.current = null;
    }

    if (!showChoropleth) return;

    const explicitRange =
      visRange.min !== undefined &&
      visRange.max !== undefined &&
      Number.isFinite(visRange.min) &&
      Number.isFinite(visRange.max) &&
      visRange.max > visRange.min
        ? { min: visRange.min, max: visRange.max }
        : null;
    const autoStretch = visRange.mode !== 'fixed';

    if (swipeCompare) {
      const addSideOverlay = (raster, gj, pane) => {
        if (raster) {
          const dataUrl = renderRasterToDataUrl(raster, explicitRange, autoStretch);
          if (dataUrl) {
            const bounds = L.latLngBounds(raster.wgs84Bounds[0], raster.wgs84Bounds[1]);
            return L.imageOverlay(dataUrl, bounds, {
              opacity,
              interactive: false,
              pane,
            }).addTo(map);
          }
        }
        if (gj) {
          const rendered = renderGeoJsonGeeRaster(gj, activeIndex, customBoundary, visRange);
          if (rendered) {
            const bounds = L.latLngBounds(rendered.bounds[0], rendered.bounds[1]);
            return L.imageOverlay(rendered.dataUrl, bounds, {
              opacity,
              interactive: false,
              pane,
            }).addTo(map);
          }
        }
        return null;
      };

      swipeLeftOverlayRef.current = addSideOverlay(
        swipeCompare.leftRaster,
        swipeCompare.leftGeojson,
        'compareLeftPane'
      );
      swipeRightOverlayRef.current = addSideOverlay(
        swipeCompare.rightRaster,
        swipeCompare.rightGeojson,
        'compareRightPane'
      );
      updateSwipeClip();
      return;
    }

    if (activeRaster) {
      const dataUrl = renderRasterToDataUrl(activeRaster, explicitRange, autoStretch);
      if (dataUrl) {
        const bounds = L.latLngBounds(
          activeRaster.wgs84Bounds[0],
          activeRaster.wgs84Bounds[1]
        );
        rasterOverlayRef.current = L.imageOverlay(dataUrl, bounds, {
          opacity,
          interactive: false,
        }).addTo(map);
        if (!customBoundary && bounds.isValid()) {
          const rasterKey = `raster_${activeRaster.wgs84Bounds.flat().join(',')}`;
          if (fittedBoundaryKeyRef.current !== rasterKey) {
            fittedBoundaryKeyRef.current = rasterKey;
            map.fitBounds(bounds, { padding: [20, 20], animate: false });
          }
        }
      }
      return;
    }

    if (geojson) {
      if (shouldUseVectorChoropleth(geojson, activeRaster, swipeCompare, customBoundary, activeIndex)) {
        return;
      }
      const rendered = renderGeoJsonGeeRaster(geojson, activeIndex, customBoundary, visRange);
      if (rendered) {
        const bounds = L.latLngBounds(rendered.bounds[0], rendered.bounds[1]);
        rasterOverlayRef.current = L.imageOverlay(rendered.dataUrl, bounds, {
          opacity,
          interactive: false,
        }).addTo(map);
      }
    }
  }, [
    activeRaster,
    geojson,
    customBoundary,
    activeIndex,
    showChoropleth,
    opacity,
    visRange.mode,
    visRange.min,
    visRange.max,
    swipeCompare?.leftGeojson,
    swipeCompare?.rightGeojson,
    swipeCompare?.leftRaster,
    swipeCompare?.rightRaster,
  ]);

  useEffect(() => {
    updateSwipeClip();
  }, [swipeCompare?.swipePercent, showChoropleth]);

  useEffect(() => {
    const map = mapRef.current;
    const labelGroup = labelGroupRef.current;
    if (!map || !labelGroup) return;

    if (geoLayerRef.current) {
      map.removeLayer(geoLayerRef.current);
      geoLayerRef.current = null;
    }
    labelGroup.clearLayers();

    const activeGeoJson = geojson ?? swipeCompare?.rightGeojson ?? swipeCompare?.leftGeojson ?? null;
    const isCustom = Boolean(customBoundary && customBoundary.geojson.features.length > 0);
    const useVectorChoropleth = Boolean(
      showChoropleth &&
        shouldUseVectorChoropleth(activeGeoJson, activeRaster, swipeCompare, customBoundary, activeIndex)
    );
    const activeCollection =
      useVectorChoropleth && activeGeoJson
        ? activeGeoJson
        : isCustom
        ? customBoundary.geojson
        : activeGeoJson;

    if (!activeCollection) return;
    const featuresWithGeom = (activeCollection.features || []).filter((f) => Boolean(f?.geometry));
    if (featuresWithGeom.length === 0) return;

    const meta = INDEX_METADATA[activeIndex];
    const hasRasterOverlay = Boolean(
      showChoropleth && (activeRaster || activeGeoJson || swipeCompare)
    );

    let vecLo = visRange.min;
    let vecHi = visRange.max;
    if (
      useVectorChoropleth &&
      activeGeoJson &&
      (vecLo === undefined || vecHi === undefined) &&
      visRange.mode !== 'fixed'
    ) {
      const vals = activeGeoJson.features
        .map((f) => f.properties[activeIndex])
        .filter((v) => Number.isFinite(v));
      if (vals.length > 1) {
        const sMin = Math.min(...vals);
        const sMax = Math.max(...vals);
        if (sMax - sMin > 1e-6) {
          vecLo = sMin;
          vecHi = sMax;
        }
      }
    }

    const layer = L.geoJSON(
      featuresWithGeom.length === activeCollection.features.length
        ? activeCollection
        : { ...activeCollection, features: featuresWithGeom },
      {
      style: (feature) => {
        if (useVectorChoropleth && feature?.properties) {
          const rawVal = Number(feature.properties[activeIndex]);
          const fillColor = Number.isFinite(rawVal)
            ? rgbToHex(getRgbForIndex(activeIndex, rawVal, vecLo, vecHi))
            : '#cbd5e1';
          return {
            color: showBoundary ? '#ef4444' : '#ffffff',
            weight: showBoundary ? 0.95 : 0.35,
            opacity: showBoundary ? 0.85 : 0.35,
            fillColor,
            fillOpacity: opacity,
          };
        }
        return {
          color: showBoundary ? '#ef4444' : 'transparent',
          weight: showBoundary ? (isCustom ? 1.0 : 1.15) : 0,
          opacity: showBoundary ? 0.88 : 0,
          fillColor: 'transparent',
          fillOpacity: 0,
        };
      },
      onEachFeature: (feature, featureLayer) => {
        const rawProps = feature.properties ?? {};
        const title = extractFeatureTitle(rawProps);
        const tooltipHtml = buildHoverTooltipHtml(title);

        featureLayer.bindTooltip(tooltipHtml, {
          sticky: true,
          direction: 'auto',
          opacity: 0.98,
          className: 'gee-feature-tooltip',
        });

        featureLayer.on('mouseover', (e) => {
          const target = e.target;
          target.setStyle({
            weight: 2.4,
            color: '#dc2626',
            opacity: 1,
            ...(useVectorChoropleth
              ? { fillOpacity: Math.min(1, opacity + 0.1) }
              : { fillColor: '#ffffff', fillOpacity: hasRasterOverlay ? 0.12 : 0.08 }),
          });
          if ('bringToFront' in target && typeof target.bringToFront === 'function') {
            target.bringToFront();
          }
        });

        featureLayer.on('mouseout', () => {
          layer.resetStyle(featureLayer);
        });

        featureLayer.on('click', (e) => {
          const lat = Number(e.latlng.lat.toFixed(5));
          const lng = Number(e.latlng.lng.toFixed(5));
          const raster = activeRasterRef.current;
          const pixelVal = raster ? sampleRasterAtLatLng(raster, lat, lng) : null;

          const hasAttachedMetrics =
            typeof rawProps.districtId === 'string' && typeof rawProps[activeIndex] === 'number';
          const baseProps = hasAttachedMetrics
            ? rawProps
            : isCustom
            ? findNearestDistrictProps(geojsonRef.current, lat, lng, title)
            : rawProps;

          const effectiveVal = pixelVal !== null ? pixelVal : baseProps[activeIndex];
          const formattedVal = Number.isFinite(effectiveVal)
            ? effectiveVal.toFixed(meta.decimals)
            : '—';
          const langEn = isEnRef.current;
          const classification = Number.isFinite(effectiveVal)
            ? classifyIndexValueLang(activeIndex, effectiveVal, langEn)
            : '—';

          if (onSelectDistrict) {
            onSelectDistrict(baseProps, lat, lng, pixelVal, rawProps);
          }

          const valueSourceLabel =
            pixelVal !== null
              ? langEn
                ? `Point value (${meta.code})`
                : `Giá trị tại điểm (${meta.code})`
              : langEn
              ? `Area index (${meta.code})`
              : `Chỉ số khu vực (${meta.code})`;

          const unitTypeRaw = String(baseProps.districtType || '').trim();
          const unitTypeLabel =
            !unitTypeRaw || unitTypeRaw === 'Đơn vị hành chính'
              ? langEn
                ? 'Administrative unit'
                : 'Đơn vị hành chính'
              : unitTypeRaw;

          const popupHtml = `
            <div class="gee-popup-card">
              <div class="gee-popup-muted" style="font-size:11px;margin-bottom:2px;">${escapeHtml(
                unitTypeLabel
              )}</div>
              <div style="font-size:14px;font-weight:700;margin-bottom:8px;">${escapeHtml(title)}</div>
              <div class="gee-popup-divider" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;padding-top:8px;">
                <div>
                  <div class="gee-popup-muted" style="font-size:11px;">${escapeHtml(valueSourceLabel)}</div>
                  <div style="font-family:'IBM Plex Mono',monospace;font-weight:600;font-size:14px;">${formattedVal}${meta.unit ? ' ' + escapeHtml(meta.unit) : ''}</div>
                </div>
                <div>
                  <div class="gee-popup-muted" style="font-size:11px;">${langEn ? 'Period' : 'Thời gian'}</div>
                  <div style="font-family:'IBM Plex Mono',monospace;font-size:12px;">${escapeHtml(raster ? String(raster.year) : baseProps.period || '—')}</div>
                </div>
              </div>
              <div class="gee-popup-divider-subtle" style="margin-top:8px;padding-top:6px;font-size:12px;">
                <span class="gee-popup-muted">${langEn ? 'Class:' : 'Phân loại:'}</span>
                <strong class="gee-popup-class"> ${escapeHtml(classification)}</strong>
              </div>
              <div class="gee-popup-muted" style="margin-top:4px;font-family:'IBM Plex Mono',monospace;font-size:11px;">
                ${langEn ? 'Coords:' : 'Tọa độ:'} ${lat.toFixed(4)}°N, ${lng.toFixed(4)}°E
              </div>
            </div>
          `;
          featureLayer.bindPopup(popupHtml).openPopup(e.latlng);
        });

        if (showLabels && featureLayer instanceof L.Polygon) {
          const center = featureLayer.getBounds().getCenter();
          const shortName = title
            .replace(/^Phường\s+/i, 'P.')
            .replace(/^Xã\s+/i, 'X.')
            .replace(/^Thị trấn\s+/i, 'TT.')
            .replace(/^Quận\s+/i, 'Q.')
            .replace(/^Huyện\s+/i, 'H.')
            .replace(/^TP\.\s+/i, '');
          const labelIcon = L.divIcon({
            className: 'hcmc-district-label',
            html: `<div style="font-size:10px;font-weight:600;color:#0f172a;text-shadow:0 0 3px #fff,0 0 3px #fff;white-space:nowrap;pointer-events:none;transform:translate(-50%,-50%);">${escapeHtml(shortName)}</div>`,
            iconSize: [0, 0],
          });
          L.marker(center, {
            icon: labelIcon,
            interactive: false,
          }).addTo(labelGroup);
        }
      },
    }).addTo(map);

    geoLayerRef.current = layer;

    if (isCustom && customBoundary) {
      const boundaryKey = `${customBoundary.fileName}_${customBoundary.uploadedAt}`;
      if (fittedBoundaryKeyRef.current !== boundaryKey) {
        fittedBoundaryKeyRef.current = boundaryKey;
        const b = layer.getBounds();
        if (b.isValid()) {
          map.fitBounds(b, { padding: [24, 24], animate: false });
        }
      }
    } else if (activeGeoJson && activeGeoJson.features.length > 25) {
      const gjKey = `gj_${activeGeoJson.features.length}`;
      if (fittedBoundaryKeyRef.current !== gjKey) {
        fittedBoundaryKeyRef.current = gjKey;
        const b = layer.getBounds();
        if (b.isValid()) {
          map.fitBounds(b, { padding: [24, 24], animate: false });
        }
      }
    } else {
      fittedBoundaryKeyRef.current = null;
    }
  }, [
    geojson,
    customBoundary,
    activeIndex,
    showBoundary,
    showChoropleth,
    showLabels,
    opacity,
    activeRaster,
    swipeCompare?.leftGeojson,
    swipeCompare?.rightGeojson,
    visRange.mode,
    visRange.min,
    visRange.max,
    onSelectDistrict,
  ]);

  return (
    <div
      ref={containerRef}
      className={`w-full ${heightClass} overflow-hidden ${
        frameless ? '' : 'rounded-lg border border-slate-200'
      }`}
    />
  );
}
