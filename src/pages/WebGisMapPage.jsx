import {
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Columns2,
  GripHorizontal,
  Layers,
  MapPin,
  SlidersHorizontal,
  Table2,
  Upload,
  X,
} from 'lucide-react';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HcmcLeafletMap } from '../components/HcmcLeafletMap';
import { hydrateBoundaryGeoJson } from '../shared/hydrateGeoJson';
import { lazyWithRetry } from '../utils/lazyWithRetry';

const MapYearChartModal = lazyWithRetry(() =>
  import('../components/MapYearChartModal').then((m) => ({ default: m.MapYearChartModal }))
);
import {
  computeRasterStretchRange,
  parseGeoTiffFile,
  sampleRasterAtLatLng,
  upgradeAllLayersWithStandardTvdi,
} from '../services/geotiffProcessor';
import {
  ingestParsedLayersToServerCache,
  uploadRawGeoTiffToFolder,
} from '../services/geotiffFolderSync';
import { saveRasterLayersToDb } from '../services/rasterStore';
import { useLanguage } from '../i18n/LanguageContext';
import { classifyIndexValueLang } from '../i18n/indexLabels';
import { INDEX_METADATA } from '../shared/indices';

const ALL_INDICES = ['lst', 'ndvi', 'tvdi', 'vci', 'tci', 'vhi'];
const STUDY_YEARS = [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];

function useDraggablePanel(containerRef) {
  const panelRef = useRef(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const offsetRef = useRef(offset);
  offsetRef.current = offset;

  const onDragStart = useCallback(
    (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (
        e.target instanceof Element &&
        e.target.closest('button, a, input, select, textarea')
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const baseOffset = offsetRef.current;

      const containerEl = containerRef.current;
      const panelEl = panelRef.current;
      let minX = -Infinity;
      let maxX = Infinity;
      let minY = -Infinity;
      let maxY = Infinity;

      if (containerEl && panelEl) {
        const cRect = containerEl.getBoundingClientRect();
        const pRect = panelEl.getBoundingClientRect();
        const origLeft = pRect.left - baseOffset.x;
        const origTop = pRect.top - baseOffset.y;
        const pad = 8;
        minX = cRect.left + pad - origLeft;
        maxX = cRect.right - pad - pRect.width - origLeft;
        minY = cRect.top + pad - origTop;
        maxY = cRect.bottom - pad - pRect.height - origTop;
        if (maxX < minX) {
          minX = baseOffset.x;
          maxX = baseOffset.x;
        }
        if (maxY < minY) {
          minY = baseOffset.y;
          maxY = baseOffset.y;
        }
      }

      const handleMove = (ev) => {
        const rawX = baseOffset.x + (ev.clientX - startClientX);
        const rawY = baseOffset.y + (ev.clientY - startClientY);
        setOffset({
          x: Math.min(maxX, Math.max(minX, rawX)),
          y: Math.min(maxY, Math.max(minY, rawY)),
        });
      };

      const handleUp = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUp);
        window.removeEventListener('pointercancel', handleUp);
      };

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUp);
      window.addEventListener('pointercancel', handleUp);
    },
    [containerRef]
  );

  const resetOffset = useCallback(() => setOffset({ x: 0, y: 0 }), []);

  return { panelRef, offset, onDragStart, resetOffset };
}

function resolveRasterForYear(rasters, layerMeta, year, index) {
  const localTif = rasters.find((r) => r.year === year && r.indexKey === index);
  if (localTif) return localTif;

  const serverGrid = layerMeta?.rasterGrid;
  if (serverGrid && serverGrid.year === year && serverGrid.indexKey === index) {
    return {
      id: `server-cache-${serverGrid.year}-${serverGrid.indexKey}`,
      fileName: serverGrid.fileName,
      year: serverGrid.year,
      indexKey: serverGrid.indexKey,
      bandIndex: 0,
      totalBands: 1,
      width: serverGrid.width,
      height: serverGrid.height,
      epsg: serverGrid.epsg,
      wgs84Bounds: serverGrid.wgs84Bounds,
      nativeBbox: serverGrid.nativeBbox,
      noData: null,
      minVal: serverGrid.minVal,
      maxVal: serverGrid.maxVal,
      meanVal: serverGrid.meanVal,
      data:
        serverGrid.data instanceof Float32Array
          ? serverGrid.data
          : Float32Array.from(
              serverGrid.data.map((v) => (v === null ? NaN : Number(v)))
            ),
      uploadedAt: layerMeta.cachedAt,
    };
  }
  return null;
}

export function WebGisMapPage({
  geojson,
  activeIndex,
  onChangeIndex,
  selectedYear,
  onChangeYear,
  viewMode,
  onChangeViewMode,
  forecastModel,
  onChangeForecastModel,
  forecastError,
  onGoToForecast,
  rasters,
  mapLayerMeta,
  cacheEntries,
  onCacheUpdated,
  customBoundary,
  dataset = null,
  layersLoaded = true,
  onRastersUpdated,
  readOnlyViewer = false,
  records = [],
  showYearChart = false,
  onCloseYearChart,
}) {
  const { isEn } = useLanguage();
  const [basemap, setBasemap] = useState('light');
  const [showBoundary, setShowBoundary] = useState(Boolean(customBoundary));
  const [showChoropleth, setShowChoropleth] = useState(true);
  const [showLabels, setShowLabels] = useState(false);
  const [opacity, setOpacity] = useState(1);
  const [stretchMode, setStretchMode] = useState('auto');
  const [customMinInput, setCustomMinInput] = useState('');
  const [customMaxInput, setCustomMaxInput] = useState('');
  const [showLayerMenu, setShowLayerMenu] = useState(false);
  const [showDataTable, setShowDataTable] = useState(false);
  const [dropBusy, setDropBusy] = useState(false);
  const [dropError, setDropError] = useState(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  useEffect(() => {
    setCustomMinInput('');
    setCustomMaxInput('');
  }, [activeIndex]);

  useEffect(() => {
    if (customBoundary) {
      setShowBoundary(true);
    }
  }, [customBoundary?.uploadedAt]);

  const [compareYearA, setCompareYearA] = useState(2017);
  const [compareYearB, setCompareYearB] = useState(2026);
  const [compareLayout, setCompareLayout] = useState('swipe');
  const [swipePercent, setSwipePercent] = useState(50);
  const swipeContainerRef = useRef(null);
  const [rawCompareLayerA, setRawCompareLayerA] = useState(null);
  const [rawCompareLayerB, setRawCompareLayerB] = useState(null);
  const [loadingCompare, setLoadingCompare] = useState(false);
  const [syncPanZoom, setSyncPanZoom] = useState(true);
  const [syncView, setSyncView] = useState(null);
  const [inspected, setInspected] = useState(null);
  const mapStageRef = useRef(null);
  const legendDrag = useDraggablePanel(mapStageRef);
  const inspectorDrag = useDraggablePanel(mapStageRef);

  const meta = INDEX_METADATA[activeIndex];
  const isHigherBetter =
    activeIndex === 'ndvi' ||
    activeIndex === 'vci' ||
    activeIndex === 'tci' ||
    activeIndex === 'vhi';

  const getDeltaColorClass = (delta) => {
    const eps = meta.decimals >= 3 ? 0.001 : 0.01;
    if (Math.abs(delta) < eps) return 'text-slate-700';
    const beneficial = delta > 0 ? isHigherBetter : !isHigherBetter;
    return beneficial ? 'text-emerald-700' : 'text-rose-700';
  };

  const fetchCompareLayers = useCallback(async () => {
    if (viewMode !== 'compare') return;
    setLoadingCompare(true);
    try {
      const [resA, resB] = await Promise.all([
        fetch(`/api/map-layer?year=${compareYearA}&index=${activeIndex}&compact=1`),
        fetch(`/api/map-layer?year=${compareYearB}&index=${activeIndex}&compact=1`),
      ]);
      const [jsonA, jsonB] = await Promise.all([
        resA.ok ? resA.json() : null,
        resB.ok ? resB.json() : null,
      ]);
      setRawCompareLayerA(jsonA);
      setRawCompareLayerB(jsonB);
      if (onCacheUpdated) await onCacheUpdated();
    } catch {} finally {
      setLoadingCompare(false);
    }
  }, [viewMode, compareYearA, compareYearB, activeIndex, onCacheUpdated]);

  const compareLayerA = useMemo(() => {
    if (!rawCompareLayerA) return null;
    return {
      ...rawCompareLayerA,
      geojson: hydrateBoundaryGeoJson(rawCompareLayerA.geojson, customBoundary),
    };
  }, [rawCompareLayerA, customBoundary]);

  const compareLayerB = useMemo(() => {
    if (!rawCompareLayerB) return null;
    return {
      ...rawCompareLayerB,
      geojson: hydrateBoundaryGeoJson(rawCompareLayerB.geojson, customBoundary),
    };
  }, [rawCompareLayerB, customBoundary]);

  useEffect(() => {
    fetchCompareLayers();
  }, [fetchCompareLayers]);

  const activeRaster = useMemo(() => {
    if (viewMode === 'forecast' || viewMode === 'compare') return null;
    return resolveRasterForYear(rasters, mapLayerMeta, selectedYear, activeIndex);
  }, [rasters, selectedYear, activeIndex, viewMode, mapLayerMeta]);

  const compareRasterA = useMemo(() => {
    if (viewMode !== 'compare') return null;
    return resolveRasterForYear(rasters, compareLayerA, compareYearA, activeIndex);
  }, [rasters, compareLayerA, compareYearA, activeIndex, viewMode]);

  const compareRasterB = useMemo(() => {
    if (viewMode !== 'compare') return null;
    return resolveRasterForYear(rasters, compareLayerB, compareYearB, activeIndex);
  }, [rasters, compareLayerB, compareYearB, activeIndex, viewMode]);

  const visRange = useMemo(() => {
    const parsedMin = customMinInput.trim() !== '' ? Number(customMinInput) : NaN;
    const parsedMax = customMaxInput.trim() !== '' ? Number(customMaxInput) : NaN;
    if (
      Number.isFinite(parsedMin) &&
      Number.isFinite(parsedMax) &&
      parsedMax > parsedMin
    ) {
      return { mode: stretchMode, min: parsedMin, max: parsedMax };
    }
    return { mode: stretchMode };
  }, [stretchMode, customMinInput, customMaxInput]);

  const colorbarRange = useMemo(() => {
    if (visRange.min !== undefined && visRange.max !== undefined) {
      return { min: visRange.min, max: visRange.max };
    }
    if (visRange.mode === 'auto') {
      const targetRaster =
        viewMode === 'compare' ? compareRasterB ?? compareRasterA : activeRaster;
      if (targetRaster) {
        return computeRasterStretchRange(targetRaster);
      }
      const targetGj =
        viewMode === 'compare' ? compareLayerB?.geojson ?? compareLayerA?.geojson : geojson;
      if (targetGj && targetGj.features.length > 1) {
        const vals = targetGj.features
          .map((f) => f.properties[activeIndex])
          .filter((v) => Number.isFinite(v));
        if (vals.length > 1) {
          const lo = Math.min(...vals);
          const hi = Math.max(...vals);
          if (hi - lo > 1e-6) return { min: lo, max: hi };
        }
      }
    }
    return { min: meta.visMin, max: meta.visMax };
  }, [
    visRange,
    viewMode,
    activeRaster,
    compareRasterA,
    compareRasterB,
    geojson,
    compareLayerA,
    compareLayerB,
    activeIndex,
    meta.visMin,
    meta.visMax,
  ]);

  const cachedMap = useMemo(() => {
    return new Map(cacheEntries.map((e) => [`${e.year}_${e.index}`, e]));
  }, [cacheEntries]);

  const sortedDistricts = useMemo(() => {
    if (!geojson) return [];
    return [...geojson.features]
      .map((f) => f.properties)
      .sort((a, b) => {
        const va = Number.isFinite(a[activeIndex]) ? a[activeIndex] : -Infinity;
        const vb = Number.isFinite(b[activeIndex]) ? b[activeIndex] : -Infinity;
        return vb - va;
      });
  }, [geojson, activeIndex]);

  const compareRows = useMemo(() => {
    if (viewMode !== 'compare' || !compareLayerA || !compareLayerB) return [];
    const mapB = new Map(
      compareLayerB.geojson.features.map((f) => [f.properties.districtId, f.properties])
    );
    return compareLayerA.geojson.features
      .map((fA) => {
        const pA = fA.properties;
        const pB = mapB.get(pA.districtId);
        const rawA = pA[activeIndex];
        const rawB = pB ? pB[activeIndex] : rawA;
        const valA = Number.isFinite(rawA) ? rawA : null;
        const valB = Number.isFinite(rawB) ? rawB : null;
        const delta =
          valA !== null && valB !== null
            ? Number((valB - valA).toFixed(meta.decimals + 1))
            : null;
        const pct =
          valA !== null && valB !== null && valA !== 0
            ? ((valB - valA) / Math.abs(valA)) * 100
            : null;
        return {
          districtId: pA.districtId,
          districtName: pA.districtName,
          districtType: pA.districtType,
          valA,
          valB,
          delta,
          pct,
        };
      })
      .sort((a, b) => Math.abs(b.delta ?? -1) - Math.abs(a.delta ?? -1));
  }, [viewMode, compareLayerA, compareLayerB, activeIndex, meta.decimals]);

  const compareSummary = useMemo(() => {
    const finiteRows = compareRows.filter(
      (r) => r.valA !== null && r.valB !== null && r.delta !== null
    );
    if (finiteRows.length === 0) return null;
    const meanA = finiteRows.reduce((s, r) => s + r.valA, 0) / finiteRows.length;
    const meanB = finiteRows.reduce((s, r) => s + r.valB, 0) / finiteRows.length;
    const meanDelta = meanB - meanA;
    const byDeltaAsc = [...finiteRows].sort((a, b) => a.delta - b.delta);
    return {
      meanA,
      meanB,
      meanDelta,
      strongestIncrease: byDeltaAsc[byDeltaAsc.length - 1],
      strongestDecrease: byDeltaAsc[0],
    };
  }, [compareRows]);

  const updateSwipeFromClientX = useCallback((clientX) => {
    const el = swipeContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSwipePercent(Math.min(98, Math.max(2, Number(pct.toFixed(2)))));
  }, []);

  const handleStartSwipeDrag = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      updateSwipeFromClientX(e.clientX);

      const onMove = (ev) => {
        updateSwipeFromClientX(ev.clientX);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [updateSwipeFromClientX]
  );

  function handleSyncView(center, zoom, sourceId) {
    if (!syncPanZoom) return;
    setSyncView({ center, zoom, sourceId });
  }

  function handleCompareInspect(props, lat, lng, rawProperties) {
    const featA = compareLayerA?.geojson.features.find(
      (f) => f.properties.districtId === props.districtId
    );
    const featB = compareLayerB?.geojson.features.find(
      (f) => f.properties.districtId === props.districtId
    );
    const pxA = compareRasterA ? sampleRasterAtLatLng(compareRasterA, lat, lng) : null;
    const pxB = compareRasterB ? sampleRasterAtLatLng(compareRasterB, lat, lng) : null;

    setInspected({
      props,
      lat,
      lng,
      compareValA: pxA ?? featA?.properties[activeIndex] ?? props[activeIndex],
      compareValB: pxB ?? featB?.properties[activeIndex] ?? props[activeIndex],
      rawProperties,
    });
  }

  async function handleDroppedOrSelectedFiles(fileList) {
    if (readOnlyViewer) return;
    if (!fileList) return;
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setDropBusy(true);
    setDropError(null);
    try {
      const tifFiles = files.filter((f) => /\.(tif|tiff)$/i.test(f.name));

      if (tifFiles.length > 0 && onRastersUpdated) {
        const parsedLayers = [];
        for (const tf of tifFiles) {
          const parsed = await parseGeoTiffFile(tf);
          parsedLayers.push(...parsed.layers);
          await uploadRawGeoTiffToFolder(tf).catch(() => {});
        }
        const orderedParsed = [...parsedLayers].sort(
          (a, b) => (a.totalBands > 1 ? 0 : 1) - (b.totalBands > 1 ? 0 : 1)
        );
        const mergedMap = new Map();
        for (const ex of rasters) {
          mergedMap.set(`${ex.year}_${ex.indexKey}`, ex);
        }
        for (const nl of orderedParsed) {
          mergedMap.set(`${nl.year}_${nl.indexKey}`, nl);
        }
        const upgraded = upgradeAllLayersWithStandardTvdi(Array.from(mergedMap.values()));
        const allLayers = upgraded.layers;
        await saveRasterLayersToDb(allLayers);

        const cacheMap = new Map();
        for (const nl of orderedParsed) {
          cacheMap.set(`${nl.year}_${nl.indexKey}`, nl);
        }
        for (const ul of upgraded.upgradedLayers) {
          cacheMap.set(`${ul.year}_${ul.indexKey}`, ul);
        }

        const feats = geojson?.features ?? [];
        await ingestParsedLayersToServerCache(Array.from(cacheMap.values()), feats);

        const focus =
          orderedParsed.find((l) => l.indexKey === activeIndex) ?? orderedParsed[0];
        onRastersUpdated(allLayers, focus?.year, focus?.indexKey);
      }
    } catch (err) {
      setDropError(
        err instanceof Error
          ? err.message
          : isEn
          ? 'Could not read the dropped file.'
          : 'Không thể đọc file vừa thả vào bản đồ.'
      );
    } finally {
      setDropBusy(false);
    }
  }

  return (
    <div className="flex flex-col w-full">
      <div className="bg-white border-b border-slate-200 px-4 py-2.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex p-0.5 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => onChangeViewMode('historical')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  viewMode === 'historical' || viewMode === 'current'
                    ? 'bg-white text-sky-600 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {isEn ? 'By Year' : 'Theo năm'}
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode('compare')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  viewMode === 'compare'
                    ? 'bg-white text-sky-600 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                {isEn ? 'Compare 2 Years' : 'So sánh 2 năm'}
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode('forecast')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  viewMode === 'forecast'
                    ? 'bg-white text-sky-600 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {isEn ? 'Forecast' : 'Dự báo'}
              </button>
            </div>

            {viewMode === 'forecast' && (
              <div className="inline-flex p-0.5 bg-slate-100 rounded-md">
                {['LSTM', 'GRU'].map((model) => (
                  <button
                    key={model}
                    type="button"
                    onClick={() => onChangeForecastModel(model)}
                    className={`px-2.5 py-1 text-xs font-mono font-medium rounded transition-colors cursor-pointer ${
                      forecastModel === model
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {model}
                  </button>
                ))}
              </div>
            )}

            <div className="h-4 w-px bg-slate-200 hidden sm:block" />

            <div className="flex flex-wrap items-center gap-1">
              {ALL_INDICES.map((key) => {
                const m = INDEX_METADATA[key];
                const active = activeIndex === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onChangeIndex(key)}
                    className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-sky-500 text-white border-sky-500 shadow-sm'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-sky-300 hover:text-sky-700'
                    }`}
                  >
                    {m.code}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(viewMode === 'historical' || viewMode === 'current') && (
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-slate-500">{isEn ? 'Year:' : 'Năm:'}</span>
                <div className="flex flex-wrap items-center gap-1">
                  {STUDY_YEARS.map((y) => {
                    const isSelected = selectedYear === y;
                    const entry = cachedMap.get(`${y}_${activeIndex}`);
                    return (
                      <button
                        key={y}
                        type="button"
                        onClick={() => onChangeYear(y)}
                        className={`px-2 py-1 text-xs font-mono rounded border transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-teal-600 text-white border-teal-600 font-semibold shadow-sm'
                            : entry
                            ? 'bg-white text-slate-800 border-slate-300 hover:border-teal-400 hover:text-teal-700 font-medium'
                            : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {y}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {viewMode === 'compare' && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={isEn ? 'Select Year A' : 'Chọn Năm A'}
                  value={compareYearA}
                  onChange={(e) => setCompareYearA(Number(e.target.value))}
                  className="font-mono text-xs border border-slate-300 rounded px-2 py-1 bg-white font-semibold"
                >
                  {STUDY_YEARS.map((y) => (
                    <option key={y} value={y}>
                      {isEn ? `Year A: ${y}` : `Năm A: ${y}`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    const tmp = compareYearA;
                    setCompareYearA(compareYearB);
                    setCompareYearB(tmp);
                  }}
                  className="p-1.5 text-slate-600 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                  title={isEn ? 'Swap years' : 'Hoán đổi 2 năm'}
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                </button>
                <select
                  aria-label={isEn ? 'Select Year B' : 'Chọn Năm B'}
                  value={compareYearB}
                  onChange={(e) => setCompareYearB(Number(e.target.value))}
                  className="font-mono text-xs border border-slate-300 rounded px-2 py-1 bg-white font-semibold text-sky-800"
                >
                  {STUDY_YEARS.map((y) => (
                    <option key={y} value={y}>
                      {isEn ? `Year B: ${y}` : `Năm B: ${y}`}
                    </option>
                  ))}
                </select>

                <div className="inline-flex p-0.5 bg-slate-100 rounded-md">
                  <button
                    type="button"
                    onClick={() => setCompareLayout('swipe')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      compareLayout === 'swipe'
                        ? 'bg-white text-sky-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    {isEn ? 'Swipe' : 'Thanh trượt'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompareLayout('side-by-side')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      compareLayout === 'side-by-side'
                        ? 'bg-white text-sky-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Columns2 className="w-3.5 h-3.5" />
                    {isEn ? 'Side-by-side' : 'Song song'}
                  </button>
                </div>

                {compareLayout === 'side-by-side' && (
                  <label className="inline-flex items-center gap-1 text-xs text-slate-700 cursor-pointer ml-1">
                    <input
                      type="checkbox"
                      checked={syncPanZoom}
                      onChange={(e) => setSyncPanZoom(e.target.checked)}
                      className="accent-sky-700"
                    />
                    <span>{isEn ? 'Sync' : 'Đồng bộ'}</span>
                  </label>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowDataTable((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                showDataTable
                  ? 'bg-slate-800 text-white border-slate-800'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              {isEn ? 'Data Table' : 'Bảng số liệu'}
              {showDataTable ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          </div>
        </div>
      </div>

      <div
        ref={mapStageRef}
        className="relative w-full bg-white"
        onDragOver={(e) => {
          if (readOnlyViewer) return;
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            setIsDraggingFile(true);
          }
        }}
        onDragLeave={() => {
          if (readOnlyViewer) return;
          setIsDraggingFile(false);
        }}
        onDrop={(e) => {
          if (readOnlyViewer) return;
          e.preventDefault();
          setIsDraggingFile(false);
          handleDroppedOrSelectedFiles(e.dataTransfer.files);
        }}
      >
        {isDraggingFile && (
          <div className="absolute inset-0 z-[500] bg-sky-900/35 backdrop-blur-[1px] border-2 border-dashed border-sky-400 flex items-center justify-center pointer-events-none">
            <div className="bg-white px-5 py-3 rounded-lg shadow-lg text-sm font-semibold text-sky-900">
              {isEn
                ? 'Drop GeoTIFF (.tif) image here to display'
                : 'Thả ảnh GeoTIFF (.tif) vào đây để hiển thị ngay'}
            </div>
          </div>
        )}
        {viewMode === 'compare' ? (
          compareLayout === 'swipe' ? (
            <div ref={swipeContainerRef} className="relative w-full overflow-hidden">
              <div className="absolute top-3 left-14 z-[400] bg-white/95 backdrop-blur-sm border border-slate-200 shadow-sm rounded px-2.5 py-1 text-xs font-medium text-slate-900 pointer-events-none">
                {isEn ? 'Left · Year A:' : 'Trái · Năm A:'}{' '}
                <span className="font-mono font-semibold">{compareYearA}</span> · {meta.code}
              </div>
              <div className="absolute top-14 right-3 z-[400] bg-white/95 backdrop-blur-sm border border-slate-200 shadow-sm rounded px-2.5 py-1 text-xs font-medium text-sky-800 pointer-events-none">
                {isEn ? 'Right · Year B:' : 'Phải · Năm B:'}{' '}
                <span className="font-mono font-semibold">{compareYearB}</span> · {meta.code}
                {loadingCompare ? (isEn ? ' (Loading...)' : ' (Đang nạp...)') : ''}
              </div>

              <HcmcLeafletMap
                mapId="compare-swipe"
                geojson={compareLayerB?.geojson ?? compareLayerA?.geojson ?? null}
                activeIndex={activeIndex}
                basemap={basemap}
                showBoundary={showBoundary}
                showChoropleth={showChoropleth}
                showLabels={showLabels}
                opacity={opacity}
                frameless={true}
                heightClass="h-[calc(100vh-11.5rem)] min-h-[580px]"
                customBoundary={customBoundary}
                visRange={visRange}
                swipeCompare={{
                  leftGeojson: compareLayerA?.geojson ?? null,
                  rightGeojson: compareLayerB?.geojson ?? null,
                  leftRaster: compareRasterA,
                  rightRaster: compareRasterB,
                  swipePercent,
                }}
                onSelectDistrict={(props, lat, lng, _px, rawProps) =>
                  handleCompareInspect(props, lat, lng, rawProps)
                }
              />

              <div
                role="slider"
                aria-label={isEn ? 'Year comparison slider' : 'Thanh trượt so sánh hai năm'}
                aria-valuemin={2}
                aria-valuemax={98}
                aria-valuenow={Math.round(swipePercent)}
                tabIndex={0}
                onPointerDown={handleStartSwipeDrag}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') setSwipePercent((p) => Math.max(2, p - 2));
                  if (e.key === 'ArrowRight') setSwipePercent((p) => Math.min(98, p + 2));
                }}
                style={{ left: `${swipePercent}%` }}
                className="absolute inset-y-0 -translate-x-1/2 z-[410] w-8 flex items-center justify-center cursor-ew-resize touch-none group focus:outline-none"
              >
                <div className="h-full w-0.5 bg-white shadow-[0_0_6px_rgba(15,23,42,0.55)]" />
                <div
                  className="absolute top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white border border-slate-300 shadow-lg flex items-center justify-center text-slate-800 group-hover:bg-sky-700 group-hover:text-white group-hover:border-sky-700 transition-colors"
                  title={
                    isEn
                      ? 'Drag left or right to compare years'
                      : 'Kéo trái hoặc phải để so sánh 2 năm'
                  }
                >
                  <ArrowLeftRight className="w-4 h-4" />
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-0.5 bg-slate-300">
              <div className="relative">
                <div className="absolute top-3 left-14 z-[400] bg-white/95 backdrop-blur-sm border border-slate-200 shadow-sm rounded px-2.5 py-1 text-xs font-medium text-slate-900 pointer-events-none">
                  {isEn ? 'Year A:' : 'Năm A:'}{' '}
                  <span className="font-mono font-semibold">{compareYearA}</span> · {meta.code}
                </div>
                <HcmcLeafletMap
                  mapId="compare-left"
                  geojson={compareLayerA?.geojson ?? null}
                  activeIndex={activeIndex}
                  basemap={basemap}
                  showBoundary={showBoundary}
                  showChoropleth={showChoropleth}
                  showLabels={showLabels}
                  opacity={opacity}
                  frameless={true}
                  heightClass="h-[calc(100vh-11.5rem)] min-h-[540px]"
                  activeRaster={compareRasterA}
                  customBoundary={customBoundary}
                  visRange={visRange}
                  syncView={syncView}
                  onViewChange={handleSyncView}
                  onSelectDistrict={(props, lat, lng, _px, rawProps) =>
                    handleCompareInspect(props, lat, lng, rawProps)
                  }
                />
              </div>

              <div className="relative">
                <div className="absolute top-3 left-14 z-[400] bg-white/95 backdrop-blur-sm border border-slate-200 shadow-sm rounded px-2.5 py-1 text-xs font-medium text-sky-800 pointer-events-none">
                  {isEn ? 'Year B:' : 'Năm B:'}{' '}
                  <span className="font-mono font-semibold">{compareYearB}</span> · {meta.code}
                  {loadingCompare ? (isEn ? ' (Loading...)' : ' (Đang nạp...)') : ''}
                </div>
                <HcmcLeafletMap
                  mapId="compare-right"
                  geojson={compareLayerB?.geojson ?? null}
                  activeIndex={activeIndex}
                  basemap={basemap}
                  showBoundary={showBoundary}
                  showChoropleth={showChoropleth}
                  showLabels={showLabels}
                  opacity={opacity}
                  frameless={true}
                  heightClass="h-[calc(100vh-11.5rem)] min-h-[540px]"
                  activeRaster={compareRasterB}
                  customBoundary={customBoundary}
                  visRange={visRange}
                  syncView={syncView}
                  onViewChange={handleSyncView}
                  onSelectDistrict={(props, lat, lng, _px, rawProps) =>
                    handleCompareInspect(props, lat, lng, rawProps)
                  }
                />
              </div>
            </div>
          )
        ) : forecastError && viewMode === 'forecast' ? (
          <div className="h-[calc(100vh-11.5rem)] min-h-[540px] flex flex-col items-center justify-center text-center px-6 bg-slate-50">
            <div className="text-sm font-semibold text-slate-900">
              {isEn
                ? `No spatial forecast available for ${meta.code}`
                : `Chưa có kết quả dự báo không gian cho ${meta.code}`}
            </div>
            <p className="mt-1.5 text-xs text-slate-600 max-w-md">{forecastError}</p>
            <button
              type="button"
              onClick={onGoToForecast}
              className="mt-4 px-4 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer"
            >
              {isEn ? 'Go to LSTM / GRU Training' : 'Đến trang huấn luyện LSTM / GRU'}
            </button>
          </div>
        ) : (
          <HcmcLeafletMap
            geojson={geojson}
            activeIndex={activeIndex}
            basemap={basemap}
            showBoundary={showBoundary}
            showChoropleth={showChoropleth}
            showLabels={showLabels}
            opacity={opacity}
            frameless={true}
            heightClass="h-[calc(100vh-11.5rem)] min-h-[580px]"
            activeRaster={activeRaster}
            customBoundary={customBoundary}
            visRange={visRange}
            onSelectDistrict={(props, lat, lng, rasterPixelValue, rawProperties) =>
              setInspected({ props, lat, lng, rasterPixelValue, rawProperties })
            }
          />
        )}

        <div className="absolute top-3 right-3 z-[400] flex flex-col items-end gap-2">
          <div className="flex items-center bg-white/95 backdrop-blur-sm border border-slate-300/80 shadow-md rounded overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => setBasemap('light')}
              className={`px-3 py-1.5 font-medium cursor-pointer transition-colors ${
                basemap === 'light'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {isEn ? 'Map' : 'Bản đồ'}
            </button>
            <button
              type="button"
              onClick={() => setBasemap('satellite')}
              className={`px-3 py-1.5 font-medium border-l border-slate-200 cursor-pointer transition-colors ${
                basemap === 'satellite'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {isEn ? 'Satellite' : 'Vệ tinh'}
            </button>
            <button
              type="button"
              onClick={() => setBasemap('osm')}
              className={`px-3 py-1.5 font-medium border-l border-slate-200 cursor-pointer transition-colors ${
                basemap === 'osm'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {isEn ? 'Terrain' : 'Địa hình'}
            </button>
            <button
              type="button"
              onClick={() => setShowBoundary((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-medium border-l border-slate-200 cursor-pointer transition-colors ${
                showBoundary
                  ? 'bg-rose-700 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
              title={
                isEn
                  ? 'Toggle administrative boundary lines'
                  : 'Bật hoặc tắt đường viền ranh giới hành chính'
              }
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  showBoundary ? 'bg-white' : 'bg-rose-500'
                }`}
              />
              {isEn ? 'Boundary' : 'Ranh giới'}
            </button>
            <button
              type="button"
              onClick={() => setShowLayerMenu((v) => !v)}
              className={`inline-flex items-center gap-1 px-3 py-1.5 font-medium border-l border-slate-200 cursor-pointer transition-colors ${
                showLayerMenu
                  ? 'bg-sky-700 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Layers
            </button>
          </div>

          {showLayerMenu && (
            <div className="w-64 bg-white/95 backdrop-blur-sm border border-slate-300/80 shadow-lg rounded-md p-3 space-y-2.5 text-xs">
              <div className="flex items-center justify-between font-semibold text-slate-900 border-b border-slate-100 pb-1.5">
                <span>{isEn ? 'Layer Controls' : 'Quản lý lớp hiển thị'}</span>
                <button
                  type="button"
                  onClick={() => setShowLayerMenu(false)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <label className="flex items-center justify-between gap-2 cursor-pointer text-slate-700">
                <span>{isEn ? `${meta.code} index layer` : `Lớp chỉ số ${meta.code}`}</span>
                <input
                  type="checkbox"
                  checked={showChoropleth}
                  onChange={(e) => setShowChoropleth(e.target.checked)}
                  className="accent-sky-700"
                />
              </label>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-slate-600">
                  <span>{isEn ? 'Opacity' : 'Độ trong suốt (Opacity)'}</span>
                  <span className="font-mono">{Math.round(opacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.05}
                  value={opacity}
                  onChange={(e) => setOpacity(Number(e.target.value))}
                  className="w-full accent-sky-700"
                />
              </div>

              <div className="space-y-1.5 pt-1 border-t border-slate-100">
                <div className="text-slate-600 font-medium">
                  {isEn ? 'Color Stretch Range' : 'Dải hiển thị màu (Stretch)'}
                </div>
                <div className="grid grid-cols-2 gap-1 bg-slate-100 p-0.5 rounded">
                  <button
                    type="button"
                    onClick={() => {
                      setStretchMode('auto');
                      setCustomMinInput('');
                      setCustomMaxInput('');
                    }}
                    className={`py-1 px-1.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                      stretchMode === 'auto'
                        ? 'bg-white text-sky-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {isEn ? 'Auto' : 'Tự động'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setStretchMode('fixed')}
                    className={`py-1 px-1.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                      stretchMode === 'fixed'
                        ? 'bg-white text-sky-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {isEn ? 'Fixed scale' : 'Thang cố định'}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="space-y-0.5">
                    <span className="text-[10px] text-slate-500">Min</span>
                    <input
                      type="number"
                      step="any"
                      placeholder={colorbarRange.min.toFixed(meta.decimals >= 3 ? 2 : 1)}
                      value={customMinInput}
                      onChange={(e) => setCustomMinInput(e.target.value)}
                      className="w-full font-mono text-[11px] border border-slate-300 rounded px-1.5 py-1 bg-white"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] text-slate-500">Max</span>
                    <input
                      type="number"
                      step="any"
                      placeholder={colorbarRange.max.toFixed(meta.decimals >= 3 ? 2 : 1)}
                      value={customMaxInput}
                      onChange={(e) => setCustomMaxInput(e.target.value)}
                      className="w-full font-mono text-[11px] border border-slate-300 rounded px-1.5 py-1 bg-white"
                    />
                  </label>
                </div>
              </div>

              <label className="flex items-center justify-between gap-2 cursor-pointer text-slate-700 pt-1 border-t border-slate-100">
                <span>
                  {isEn ? 'Show administrative boundaries' : 'Hiện ranh giới quận/huyện'}
                </span>
                <input
                  type="checkbox"
                  checked={showBoundary}
                  onChange={(e) => setShowBoundary(e.target.checked)}
                  className="accent-sky-700"
                />
              </label>

              <label className="flex items-center justify-between gap-2 cursor-pointer text-slate-700">
                <span>
                  {isEn ? 'Show district/ward labels' : 'Hiện nhãn tên quận/huyện'}
                </span>
                <input
                  type="checkbox"
                  checked={showLabels}
                  onChange={(e) => setShowLabels(e.target.checked)}
                  className="accent-sky-700"
                />
              </label>

              {!readOnlyViewer && (
                <div className="pt-1.5 border-t border-slate-100 space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-600 truncate">
                    {isEn ? 'Boundary:' : 'Ranh giới:'}{' '}
                    {customBoundary
                      ? isEn
                        ? `Ho Chi Minh City (${customBoundary.featureCount} units)`
                        : `TP. Hồ Chí Minh (${customBoundary.featureCount} vùng)`
                      : isEn
                      ? 'Ho Chi Minh City'
                      : 'TP. Hồ Chí Minh'}
                  </div>
                  <label className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 bg-sky-50 hover:bg-sky-100 text-sky-800 rounded text-[11px] font-medium cursor-pointer">
                    <Upload className="w-3 h-3" />
                    <span>
                      {dropBusy
                        ? isEn
                          ? 'Loading...'
                          : 'Đang nạp...'
                        : isEn
                        ? 'Load .TIF'
                        : 'Nạp .TIF'}
                    </span>
                    <input
                      type="file"
                      multiple
                      accept=".tif,.tiff,image/tiff"
                      disabled={dropBusy}
                      onChange={(e) => {
                        handleDroppedOrSelectedFiles(e.target.files);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                  </label>
                </div>
              )}
            </div>
          )}
        </div>

        {dropError && (
          <div className="absolute top-16 left-14 z-[410] max-w-md bg-rose-50 border border-rose-300 shadow-md rounded-md px-3 py-2 text-xs text-rose-900 flex items-center justify-between gap-2">
            <span>{dropError}</span>
            <button
              type="button"
              onClick={() => setDropError(null)}
              className="text-rose-500 hover:text-rose-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div
          ref={legendDrag.panelRef}
          onPointerDown={legendDrag.onDragStart}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            legendDrag.resetOffset();
          }}
          onWheel={(e) => e.stopPropagation()}
          title={
            isEn
              ? 'Drag to move legend (double-click to reset)'
              : 'Kéo để di chuyển chú giải màu (nhấp đúp để về vị trí gốc)'
          }
          style={{
            transform: `translate3d(${legendDrag.offset.x}px, ${legendDrag.offset.y}px, 0)`,
          }}
          className="absolute bottom-5 left-3 z-[400] w-64 bg-white/95 backdrop-blur-sm border border-slate-300/80 shadow-md rounded-md px-3 py-2.5 space-y-1.5 cursor-grab active:cursor-grabbing select-none touch-none"
        >
          <div className="flex items-center justify-between text-xs gap-1.5">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
              <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              {meta.code} {meta.unit ? `(${meta.unit})` : ''}
            </span>
            <span className="font-mono text-[11px] text-slate-500">
              {viewMode === 'compare'
                ? `${compareYearA} ↔ ${compareYearB}`
                : isEn
                ? `Year ${selectedYear}`
                : `Năm ${selectedYear}`}
            </span>
          </div>
          <div
            className="h-3 w-full rounded-sm border border-slate-300"
            style={{
              background: `linear-gradient(to right, ${meta.geePalette.join(', ')})`,
            }}
          />
          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-700">
            <span>
              {colorbarRange.min.toFixed(meta.decimals >= 3 ? 2 : 1)}
              {meta.unit}
            </span>
            <span>
              {((colorbarRange.min + colorbarRange.max) / 2).toFixed(
                meta.decimals >= 3 ? 2 : 1
              )}
              {meta.unit}
            </span>
            <span>
              {colorbarRange.max.toFixed(meta.decimals >= 3 ? 2 : 1)}
              {meta.unit}
            </span>
          </div>
          <div className="text-[10px] text-slate-500 truncate">
            {activeRaster
              ? isEn
                ? `Grid ${meta.code} ${selectedYear} (${activeRaster.width}×${activeRaster.height})`
                : `Lưới ${meta.code} năm ${selectedYear} (${activeRaster.width}×${activeRaster.height})`
              : layersLoaded
              ? isEn
                ? `No data for ${meta.code} ${selectedYear}`
                : `Chưa có dữ liệu ${meta.code} ${selectedYear}`
              : isEn
              ? `Loading ${meta.code} ${selectedYear}...`
              : `Đang nạp dữ liệu ${meta.code} ${selectedYear}...`}
          </div>
        </div>

        {inspected && (
          <div
            ref={inspectorDrag.panelRef}
            onMouseDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            style={{
              transform: `translate3d(${inspectorDrag.offset.x}px, ${inspectorDrag.offset.y}px, 0)`,
            }}
            className="absolute bottom-5 right-3 z-[400] w-80 max-w-[calc(100vw-1.5rem)] bg-white/95 backdrop-blur-sm border border-slate-300/80 shadow-lg rounded-md p-3 text-xs space-y-2"
          >
            <div
              onPointerDown={inspectorDrag.onDragStart}
              onDoubleClick={(e) => {
                e.stopPropagation();
                inspectorDrag.resetOffset();
              }}
              title={
                isEn
                  ? 'Drag header to move (double-click to reset)'
                  : 'Kéo thanh tiêu đề để di chuyển (nhấp đúp để về vị trí gốc)'
              }
              className="flex items-start justify-between gap-2 cursor-grab active:cursor-grabbing select-none touch-none pb-1 -mx-1 px-1 rounded hover:bg-slate-100/70 transition-colors"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <MapPin className="w-3.5 h-3.5 text-sky-700 shrink-0" />
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 truncate">
                    {inspected.props.districtName}
                  </div>
                  <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                    {inspected.lat.toFixed(4)}°N, {inspected.lng.toFixed(4)}°E
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspected(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label={isEn ? 'Close Inspector' : 'Đóng Inspector'}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {viewMode === 'compare' &&
            Number.isFinite(inspected.compareValA) &&
            Number.isFinite(inspected.compareValB) ? (
              <div className="p-2 rounded bg-slate-50 border border-slate-200 space-y-1 font-mono tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-500">
                    {isEn ? `Year ${compareYearA}:` : `Năm ${compareYearA}:`}
                  </span>
                  <strong>
                    {inspected.compareValA.toFixed(meta.decimals)} {meta.unit}
                  </strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">
                    {isEn ? `Year ${compareYearB}:` : `Năm ${compareYearB}:`}
                  </span>
                  <strong className="text-sky-700">
                    {inspected.compareValB.toFixed(meta.decimals)} {meta.unit}
                  </strong>
                </div>
                <div className="flex justify-between pt-1 border-t border-slate-200">
                  <span className="text-slate-600">
                    {isEn ? 'Difference (Δ):' : 'Chênh lệch (Δ):'}
                  </span>
                  <strong
                    className={getDeltaColorClass(
                      inspected.compareValB - inspected.compareValA
                    )}
                  >
                    {inspected.compareValB - inspected.compareValA >= 0 ? '+' : ''}
                    {(inspected.compareValB - inspected.compareValA).toFixed(meta.decimals)}{' '}
                    {meta.unit}
                  </strong>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5 pt-1 border-t border-slate-100">
                {Number.isFinite(inspected.rasterPixelValue) && (
                    <div className="p-1.5 rounded bg-sky-50 border border-sky-200 font-mono text-sky-900">
                      {isEn ? `Point value (${meta.code}):` : `Giá trị tại điểm (${meta.code}):`}{' '}
                      <strong>
                        {inspected.rasterPixelValue.toFixed(meta.decimals)} {meta.unit}
                      </strong>
                    </div>
                  )}
                <div className="grid grid-cols-3 gap-1.5 font-mono tabular-nums text-[11px]">
                  <div>
                    <span className="text-slate-400 block">LST</span>
                    <strong>
                      {Number.isFinite(inspected.props?.lst)
                        ? `${inspected.props.lst.toFixed(1)}°C`
                        : '—'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">NDVI</span>
                    <strong>
                      {Number.isFinite(inspected.props?.ndvi)
                        ? inspected.props.ndvi.toFixed(3)
                        : '—'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">TVDI</span>
                    <strong>
                      {Number.isFinite(inspected.props?.tvdi)
                        ? inspected.props.tvdi.toFixed(3)
                        : '—'}
                    </strong>
                  </div>
                </div>
                <div className="text-[11px] text-slate-600">
                  {isEn ? 'Class:' : 'Phân loại:'}{' '}
                  <strong className="text-sky-700">
                    {Number.isFinite(
                      inspected.rasterPixelValue ?? inspected.props?.[activeIndex]
                    )
                      ? classifyIndexValueLang(
                          activeIndex,
                          inspected.rasterPixelValue ?? inspected.props[activeIndex],
                          isEn
                        )
                      : isEn
                      ? 'No data'
                      : 'Chưa có dữ liệu'}
                  </strong>
                </div>
              </div>
            )}

            {inspected.rawProperties &&
              Object.keys(inspected.rawProperties).length > 0 && (
                <div className="pt-1.5 border-t border-slate-200 space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    {isEn ? 'Administrative Attributes' : 'Thuộc tính đơn vị hành chính'}
                  </div>
                  <div className="max-h-44 overflow-auto rounded border border-slate-200 bg-slate-50/70 p-1.5">
                    <table className="min-w-max w-full text-[11px] border-collapse">
                      <tbody className="divide-y divide-slate-200/70">
                        {Object.entries(inspected.rawProperties)
                          .filter(([, val]) => val !== null && val !== undefined && val !== '')
                          .map(([key, val]) => (
                            <tr key={key}>
                              <td className="py-1 pr-3 font-mono text-slate-500 whitespace-nowrap align-top">
                                {key}
                              </td>
                              <td className="py-1 pl-2 font-medium text-slate-800 whitespace-nowrap text-right">
                                {String(val)}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
          </div>
        )}
      </div>

      {viewMode === 'compare' && compareSummary && (
        <div className="p-4 bg-slate-50 border-t border-slate-200">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 max-w-[1440px] mx-auto">
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-xs text-slate-500">
                {isEn
                  ? `${meta.code} Mean (${compareYearA})`
                  : `Trung bình ${meta.code} (${compareYearA})`}
              </div>
              <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                {compareSummary.meanA.toFixed(meta.decimals)} {meta.unit}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-xs text-slate-500">
                {isEn
                  ? `${meta.code} Mean (${compareYearB})`
                  : `Trung bình ${meta.code} (${compareYearB})`}
              </div>
              <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-sky-700">
                {compareSummary.meanB.toFixed(meta.decimals)} {meta.unit}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-xs text-slate-500">
                {isEn
                  ? `Change (Δ = ${compareYearB} − ${compareYearA})`
                  : `Biến động (Δ = ${compareYearB} − ${compareYearA})`}
              </div>
              <div
                className={`mt-1 text-lg font-semibold font-mono tabular-nums ${getDeltaColorClass(
                  compareSummary.meanDelta
                )}`}
              >
                {compareSummary.meanDelta >= 0 ? '+' : ''}
                {compareSummary.meanDelta.toFixed(meta.decimals)} {meta.unit}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3 text-xs text-slate-800 space-y-0.5">
              <div className="text-slate-500">
                {isEn ? 'Extreme Changes' : 'Biến động cực đại'}
              </div>
              <div>
                {isEn ? 'Increase:' : 'Tăng:'}{' '}
                <strong className="font-mono">
                  {compareSummary.strongestIncrease.districtName} (
                  {compareSummary.strongestIncrease.delta >= 0 ? '+' : ''}
                  {compareSummary.strongestIncrease.delta.toFixed(meta.decimals)})
                </strong>
              </div>
              <div>
                {isEn ? 'Decrease:' : 'Giảm:'}{' '}
                <strong className="font-mono">
                  {compareSummary.strongestDecrease.districtName} (
                  {compareSummary.strongestDecrease.delta.toFixed(meta.decimals)})
                </strong>
              </div>
            </div>
          </div>
        </div>
      )}

      {showDataTable && (
        <div className="p-4 sm:p-6 bg-white border-t border-slate-200">
          <div className="max-w-[1440px] mx-auto">
            {viewMode === 'compare' ? (
              <>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {isEn
                      ? `${meta.code} Change (${compareYearA}–${compareYearB}) across ${compareRows.length} administrative units`
                      : `Bảng biến động ${meta.code} giữa năm ${compareYearA} và ${compareYearB} theo ${compareRows.length} đơn vị hành chính`}
                  </h3>
                  <span className="text-xs text-slate-500 font-mono">
                    {isEn ? 'Sorted by |Δ|' : 'Sắp xếp theo |Δ|'}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 px-3 font-medium">
                          {isEn ? 'Administrative Unit' : 'Đơn vị hành chính'}
                        </th>
                        <th className="py-2 px-3 font-medium">
                          {isEn ? 'Type' : 'Nhóm'}
                        </th>
                        <th className="py-2 px-3 font-medium text-right">
                          {meta.code} ({compareYearA})
                        </th>
                        <th className="py-2 px-3 font-medium text-right">
                          {meta.code} ({compareYearB})
                        </th>
                        <th className="py-2 px-3 font-medium text-right">
                          {isEn ? 'Diff (Δ)' : 'Chênh lệch (Δ)'}
                        </th>
                        <th className="py-2 px-3 font-medium text-right">
                          {isEn ? '% Change' : '% Thay đổi'}
                        </th>
                        <th className="py-2 px-3 font-medium">
                          {isEn ? 'Trend' : 'Nhận xét xu hướng'}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                      {compareRows.map((r, idx) => (
                        <tr key={`${r.districtId}-${r.districtName}-${idx}`} className="hover:bg-slate-50">
                          <td className="py-2 px-3 font-sans font-medium text-slate-900">
                            {r.districtName}
                          </td>
                          <td className="py-2 px-3 font-sans text-slate-500">{r.districtType}</td>
                          <td className="py-2 px-3 text-right">
                            {Number.isFinite(r.valA) ? `${r.valA.toFixed(meta.decimals)} ${meta.unit}` : '—'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {Number.isFinite(r.valB) ? `${r.valB.toFixed(meta.decimals)} ${meta.unit}` : '—'}
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-semibold ${
                              Number.isFinite(r.delta) ? getDeltaColorClass(r.delta) : 'text-slate-400'
                            }`}
                          >
                            {Number.isFinite(r.delta)
                              ? `${r.delta >= 0 ? '+' : ''}${r.delta.toFixed(meta.decimals)} ${meta.unit}`
                              : '—'}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-600">
                            {Number.isFinite(r.pct)
                              ? `${r.pct >= 0 ? '+' : ''}${r.pct.toFixed(1)}%`
                              : '—'}
                          </td>
                          <td className="py-2 px-3 font-sans text-slate-700">
                            {!Number.isFinite(r.delta)
                              ? isEn
                                ? 'No data'
                                : 'Chưa có dữ liệu'
                              : Math.abs(r.delta) < (meta.decimals >= 3 ? 0.002 : 0.01)
                              ? isEn
                                ? 'Stable'
                                : 'Ổn định'
                              : r.delta > 0
                              ? isHigherBetter
                                ? isEn
                                  ? 'Increase / Improved'
                                  : 'Tăng / Cải thiện'
                                : isEn
                                ? 'Increase'
                                : 'Tăng'
                              : isHigherBetter
                              ? isEn
                                ? 'Decline'
                                : 'Suy giảm'
                              : isEn
                              ? 'Decrease'
                              : 'Giảm'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {isEn
                      ? `${meta.code} Statistics across ${sortedDistricts.length} administrative units (${selectedYear})`
                      : `Bảng thống kê ${meta.code} theo ${sortedDistricts.length} đơn vị hành chính (Năm ${selectedYear})`}
                  </h3>
                  <span className="text-xs text-slate-500 font-mono">
                    {isEn
                      ? `Sorted descending by ${meta.code}`
                      : `Sắp xếp giảm dần theo ${meta.code}`}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 px-3 font-medium">
                          {isEn ? 'Administrative Unit' : 'Đơn vị hành chính'}
                        </th>
                        <th className="py-2 px-3 font-medium">
                          {isEn ? 'Type' : 'Nhóm'}
                        </th>
                        <th className="py-2 px-3 font-medium text-right">LST (°C)</th>
                        <th className="py-2 px-3 font-medium text-right">NDVI</th>
                        <th className="py-2 px-3 font-medium text-right">TVDI</th>
                        <th className="py-2 px-3 font-medium text-right">VCI (%)</th>
                        <th className="py-2 px-3 font-medium text-right">TCI (%)</th>
                        <th className="py-2 px-3 font-medium text-right">VHI (%)</th>
                        <th className="py-2 px-3 font-medium">
                          {isEn ? `Class (${meta.code})` : `Phân loại (${meta.code})`}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                      {sortedDistricts.map((d, idx) => (
                        <tr key={`${d.districtId}-${d.districtName}-${idx}`} className="hover:bg-slate-50">
                          <td className="py-2 px-3 font-sans font-medium text-slate-900">
                            {d.districtName}
                          </td>
                          <td className="py-2 px-3 font-sans text-slate-500">{d.districtType}</td>
                          <td className="py-2 px-3 text-right">
                            {Number.isFinite(d.lst) ? d.lst.toFixed(2) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {Number.isFinite(d.ndvi) ? d.ndvi.toFixed(3) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {Number.isFinite(d.tvdi) ? d.tvdi.toFixed(3) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {Number.isFinite(d.vci) ? d.vci.toFixed(1) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {Number.isFinite(d.tci) ? d.tci.toFixed(1) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {Number.isFinite(d.vhi) ? d.vhi.toFixed(1) : '—'}
                          </td>
                          <td className="py-2 px-3 font-sans text-slate-700">
                            {Number.isFinite(d[activeIndex])
                              ? classifyIndexValueLang(activeIndex, d[activeIndex], isEn)
                              : isEn
                              ? 'No data'
                              : 'Chưa có dữ liệu'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {showYearChart && (
        <Suspense fallback={null}>
          <MapYearChartModal
            isOpen={showYearChart}
            onClose={() => onCloseYearChart && onCloseYearChart()}
            viewMode={viewMode}
            selectedYear={selectedYear}
            compareYearA={compareYearA}
            compareYearB={compareYearB}
            compareRows={compareRows}
            activeIndex={activeIndex}
            onChangeIndex={onChangeIndex}
            geojson={geojson}
            activeRaster={activeRaster}
            records={records}
            forecastModel={forecastModel}
          />
        </Suspense>
      )}
    </div>
  );
}
