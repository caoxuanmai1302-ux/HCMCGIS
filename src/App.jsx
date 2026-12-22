import {
  BarChart3,
  BookOpen,
  Database,
  Languages,
  LayoutDashboard,
  Map as MapIcon,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  TrendingUp,
  X,
} from 'lucide-react';
import { Component, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from './i18n/LanguageContext';
import { WebGisMapPage } from './pages/WebGisMapPage';
import { lazyWithRetry } from './utils/lazyWithRetry';
import {
  loadAllRasterLayersFromDb,
  loadBoundaryFromDb,
  saveBoundaryToDb,
} from './services/rasterStore';
import { hydrateBoundaryGeoJson } from './shared/hydrateGeoJson';

const AnalyticsPage = lazyWithRetry(() =>
  import('./pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage }))
);
const DataManagementPage = lazyWithRetry(() =>
  import('./pages/DataManagementPage').then((m) => ({ default: m.DataManagementPage }))
);
const ForecastPage = lazyWithRetry(() =>
  import('./pages/ForecastPage').then((m) => ({ default: m.ForecastPage }))
);
const MethodologyPage = lazyWithRetry(() =>
  import('./pages/MethodologyPage').then((m) => ({ default: m.MethodologyPage }))
);
const OverviewPage = lazyWithRetry(() =>
  import('./pages/OverviewPage').then((m) => ({ default: m.OverviewPage }))
);

class PageErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      const isEn = Boolean(this.props.isEn);
      return (
        <div className="py-16 px-4 text-center space-y-3">
          <div className="text-sm font-semibold text-slate-900">
            {isEn
              ? 'This page was updated. Please reload to continue.'
              : 'Trang vừa được cập nhật. Vui lòng tải lại để tiếp tục.'}
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-lg cursor-pointer"
          >
            {isEn ? 'Reload page' : 'Tải lại trang'}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const NAV_ITEMS = [
  { id: 'map', labelVi: 'Bản đồ giám sát', labelEn: 'Monitoring Map', icon: MapIcon },
  { id: 'overview', labelVi: 'Tổng quan', labelEn: 'Overview', icon: LayoutDashboard },
  { id: 'analytics', labelVi: 'Phân tích dữ liệu', labelEn: 'Data Analytics', icon: BarChart3 },
  { id: 'forecast', labelVi: 'Dự báo', labelEn: 'Forecasting', icon: TrendingUp },
  { id: 'data', labelVi: 'Quản lý dữ liệu', labelEn: 'Data Management', icon: Database },
  { id: 'methodology', labelVi: 'Giới thiệu hệ thống', labelEn: 'System Guide', icon: BookOpen },
];

export default function App() {
  const { lang, isEn, setLang } = useLanguage();
  const [activeTab, setActiveTab] = useState('map');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [overview, setOverview] = useState(null);
  const [datasetMeta, setDatasetMeta] = useState(null);
  const [allRecords, setAllRecords] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [savedForecasts, setSavedForecasts] = useState([]);
  const [rasters, setRasters] = useState([]);
  const [customBoundary, setCustomBoundary] = useState(null);
  const [layersLoaded, setLayersLoaded] = useState(false);

  const [overviewLayer, setOverviewLayer] = useState('lst');
  const [rawOverviewGeoJson, setRawOverviewGeoJson] = useState(null);

  const [mapIndex, setMapIndex] = useState('lst');
  const [selectedYear, setSelectedYear] = useState(2026);
  const [mapMode, setMapMode] = useState('historical');
  const [mapForecastModel, setMapForecastModel] = useState('LSTM');
  const [selectedForecastId, setSelectedForecastId] = useState(null);
  const [rawMapGeoJson, setRawMapGeoJson] = useState(null);
  const [mapForecastError, setMapForecastError] = useState(null);

  const [mapLayerMeta, setMapLayerMeta] = useState(null);
  const [cacheEntries, setCacheEntries] = useState([]);
  const [appConfig, setAppConfig] = useState({ hideDataManagement: false });
  const [showMapChartModal, setShowMapChartModal] = useState(false);
  const [spatialRevision, setSpatialRevision] = useState(0);
  const lastLayerFetchKeyRef = useRef('');
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try {
      const saved = localStorage.getItem('hcmc_gis_sidebar_open');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem('hcmc_gis_theme');
      return saved === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    const isDark = theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('hcmc_gis_theme', theme);
    } catch {}
    if (activeTab !== 'map' || showMapChartModal) {
      import('chart.js')
        .then(({ Chart }) => {
          Chart.defaults.color = isDark ? '#cbd5e1' : '#475569';
          Chart.defaults.borderColor = isDark
            ? 'rgba(148, 163, 184, 0.18)'
            : 'rgba(148, 163, 184, 0.25)';
        })
        .catch(() => {});
    }
  }, [theme, activeTab, showMapChartModal]);

  useEffect(() => {
    try {
      localStorage.setItem('hcmc_gis_sidebar_open', String(sidebarOpen));
    } catch {}
  }, [sidebarOpen]);

  const loadCacheStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/cache/status');
      const data = await res.json();
      setCacheEntries(data.entries ?? []);
    } catch {}
  }, []);

  const loadCoreData = useCallback(async () => {
    try {
      const [ovRes, obsRes, dsRes, fcRes, cfgRes] = await Promise.all([
        fetch('/api/overview'),
        fetch('/api/observations?startYear=2017&endYear=2026'),
        fetch('/api/datasets'),
        fetch('/api/forecasts'),
        fetch('/api/app-config'),
      ]);
      const [ovJson, obsJson, dsJson, fcJson, cfgJson] = await Promise.all([
        ovRes.json(),
        obsRes.json(),
        dsRes.json(),
        fcRes.json(),
        cfgRes.ok ? cfgRes.json() : Promise.resolve({ hideDataManagement: false }),
      ]);
      setOverview(ovJson);
      setAllRecords(obsJson.records ?? []);
      setDistricts(obsJson.districts ?? []);
      setDatasetMeta(dsJson.activeDataset ?? null);
      setSavedForecasts(fcJson.runs ?? []);
      setAppConfig({ hideDataManagement: Boolean(cfgJson?.hideDataManagement) });
      await loadCacheStatus();
    } catch (err) {
      console.error('Lỗi tải dữ liệu hệ thống:', err);
    }
  }, [loadCacheStatus]);

  useEffect(() => {
    loadCoreData();
    loadAllRasterLayersFromDb()
      .then(async (loaded) => {
        if (loaded.length > 0) {
          setRasters(loaded);
          const hasDefault = loaded.some(
            (r) => r.year === 2026 && r.indexKey === 'lst'
          );
          if (!hasDefault) {
            const has2026 = loaded.some((r) => r.year === 2026);
            const targetYear = has2026
              ? 2026
              : Math.max(...loaded.map((r) => r.year));
            setSelectedYear(targetYear);
            const yearLayers = loaded.filter((r) => r.year === targetYear);
            if (!yearLayers.some((r) => r.indexKey === 'lst') && yearLayers[0]) {
              const preferred =
                yearLayers.find((r) => r.indexKey === 'ndvi') ?? yearLayers[0];
              setMapIndex(preferred.indexKey);
            }
          }
          return;
        }
        try {
          const stRes = await fetch('/api/cache/status');
          if (stRes.ok) {
            const st = await stRes.json();
            const tifEntries = (st.entries ?? []).filter(
              (e) => e.source === 'tif_uploaded'
            );
            if (tifEntries.length > 0) {
              const hasDefault = tifEntries.some(
                (e) => e.year === 2026 && e.index === 'lst'
              );
              if (!hasDefault) {
                const targetYear = Math.max(...tifEntries.map((e) => e.year));
                setSelectedYear(targetYear);
                const yearEntries = tifEntries.filter((e) => e.year === targetYear);
                const preferred =
                  yearEntries.find((e) => e.index === 'ndvi') ??
                  yearEntries.find((e) => e.index === 'lst') ??
                  yearEntries[0];
                if (preferred) setMapIndex(preferred.index);
              }
            }
          }
        } catch {}
      })
      .catch(() => {})
      .finally(() => setLayersLoaded(true));

    loadBoundaryFromDb()
      .then((localBoundary) => {
        if (localBoundary) {
          setCustomBoundary((prev) => prev ?? localBoundary);
        }
      })
      .catch(() => {});

    fetch('/api/boundary')
      .then((r) => (r.ok ? r.json() : null))
      .then(async (d) => {
        if (d?.boundary) {
          const b = d.boundary;
          setCustomBoundary(b);
          await saveBoundaryToDb(b).catch(() => {});
        } else {
          const localBoundary = await loadBoundaryFromDb().catch(() => null);
          if (localBoundary) {
            const syncRes = await fetch('/api/boundary', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(localBoundary),
            }).catch(() => null);
            setCustomBoundary(localBoundary);
            if (syncRes?.ok) {
              await loadCoreData();
            }
          }
        }
      })
      .catch(async () => {
        const localBoundary = await loadBoundaryFromDb().catch(() => null);
        if (localBoundary) setCustomBoundary(localBoundary);
      });
  }, [loadCoreData]);

  useEffect(() => {
    if (activeTab !== 'overview' && activeTab !== 'data') {
      return;
    }
    fetch(`/api/spatial?index=${overviewLayer}&mode=current&compact=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setRawOverviewGeoJson(data))
      .catch(() => setRawOverviewGeoJson(null));
  }, [activeTab, overviewLayer, spatialRevision]);

  const fetchActiveMapLayer = useCallback(async () => {
    if (mapMode === 'compare') {
      return;
    }
    const fetchKey =
      mapMode === 'forecast'
        ? `forecast|${mapIndex}|${mapForecastModel}|${selectedForecastId || ''}|${spatialRevision}`
        : `hist|${selectedYear}|${mapIndex}|${spatialRevision}`;
    if (lastLayerFetchKeyRef.current === fetchKey) {
      return;
    }
    lastLayerFetchKeyRef.current = fetchKey;

    if (mapMode === 'forecast') {
      const params = new URLSearchParams({
        index: mapIndex,
        mode: 'forecast',
        model: mapForecastModel,
        compact: '1',
      });
      if (selectedForecastId) {
        params.set('forecastId', selectedForecastId);
      }
      try {
        const r = await fetch(`/api/spatial?${params}`);
        if (!r.ok) {
          const errJson = await r.json().catch(() => ({}));
          setMapForecastError(
            errJson.message ||
              (isEn
                ? 'No forecast data available for this index yet.'
                : 'Chưa có dữ liệu dự báo cho chỉ số này.')
          );
          setRawMapGeoJson(null);
          return;
        }
        setMapForecastError(null);
        setRawMapGeoJson(await r.json());
      } catch {
        lastLayerFetchKeyRef.current = '';
        setRawMapGeoJson(null);
      }
      return;
    }

    setMapForecastError(null);
    try {
      const res = await fetch(
        `/api/map-layer?year=${selectedYear}&index=${mapIndex}&compact=1`
      );
      if (res.ok) {
        const payload = await res.json();
        setMapLayerMeta(payload);
        setRawMapGeoJson(payload.geojson);
        await loadCacheStatus();
      } else {
        lastLayerFetchKeyRef.current = '';
      }
    } catch {
      lastLayerFetchKeyRef.current = '';
    }
  }, [
    mapMode,
    mapIndex,
    selectedYear,
    mapForecastModel,
    selectedForecastId,
    spatialRevision,
    loadCacheStatus,
    isEn,
  ]);

  useEffect(() => {
    fetchActiveMapLayer();
  }, [fetchActiveMapLayer]);

  const urlViewerMode =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('viewer') === '1';
  const isViewerOnly = Boolean(appConfig?.hideDataManagement) || urlViewerMode;
  const visibleNavItems = isViewerOnly
    ? NAV_ITEMS.filter((n) => n.id !== 'data')
    : NAV_ITEMS;

  useEffect(() => {
    if (isViewerOnly && activeTab === 'data') {
      setActiveTab('map');
    }
  }, [isViewerOnly, activeTab]);

  const activeNavMeta = visibleNavItems.find((n) => n.id === activeTab) ?? visibleNavItems[0];
  const overviewActiveRaster =
    rasters
      .filter((r) => r.indexKey === overviewLayer)
      .sort((a, b) => b.year - a.year)[0] ?? null;

  const overviewGeoJson = useMemo(
    () => hydrateBoundaryGeoJson(rawOverviewGeoJson, customBoundary),
    [rawOverviewGeoJson, customBoundary]
  );

  const mapGeoJson = useMemo(
    () => hydrateBoundaryGeoJson(rawMapGeoJson, customBoundary),
    [rawMapGeoJson, customBoundary]
  );

  return (
    <div className="min-h-screen bg-white text-slate-900 flex">
      <aside
        className={`hidden ${
          sidebarOpen
            ? 'lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0'
            : 'lg:hidden'
        } bg-white border-r border-slate-200 z-20`}
      >
        <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            HCMC GIS
          </span>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label={isEn ? 'Collapse sidebar' : 'Thu gọn thanh bên'}
            title={isEn ? 'Collapse sidebar' : 'Thu gọn thanh bên'}
            className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const itemLabel = isEn ? item.labelEn : item.labelVi;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-sky-50 text-sky-700 font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
                <span>{itemLabel}</span>
              </button>
            );
          })}
        </nav>

        <div className="px-4 py-3 border-t border-slate-200 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
              <Languages className="w-3.5 h-3.5 text-slate-400" />
              {isEn ? 'Language' : 'Ngôn ngữ'}
            </span>
            <div
              className="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-md"
              role="group"
              aria-label={isEn ? 'Switch language' : 'Chuyển ngôn ngữ'}
            >
              <button
                type="button"
                onClick={() => setLang('vi')}
                className={`px-2 py-0.5 text-[11px] font-semibold rounded transition-colors cursor-pointer ${
                  lang === 'vi'
                    ? 'bg-white text-sky-700 shadow-sm'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                VI
              </button>
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`px-2 py-0.5 text-[11px] font-semibold rounded transition-colors cursor-pointer ${
                  lang === 'en'
                    ? 'bg-white text-sky-700 shadow-sm'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                EN
              </button>
            </div>
          </div>

          <div className="text-xs text-slate-500 space-y-1 pt-2 border-t border-slate-100">
            <div className="font-medium text-slate-700">
              {isEn ? 'Study Area' : 'Phạm vi nghiên cứu'}
            </div>
            <div>{isEn ? 'Ho Chi Minh City · 2017–2026' : 'TP. Hồ Chí Minh · 2017–2026'}</div>
            <div className="font-mono text-[11px] text-slate-400">
              LST · NDVI · TVDI · VCI · TCI · VHI
            </div>
          </div>
        </div>
      </aside>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-full bg-white h-full border-r border-slate-200 p-4 flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200">
              <span className="text-base font-bold text-slate-900">HCMC GIS</span>
              <button
                type="button"
                aria-label={isEn ? 'Close menu' : 'Đóng menu'}
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="mt-4 flex-1 space-y-1">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                const itemLabel = isEn ? item.labelEn : item.labelVi;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      active ? 'bg-sky-50 text-sky-700 font-semibold' : 'text-slate-600'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{itemLabel}</span>
                  </button>
                );
              })}
            </nav>
            <div className="pt-3 mt-3 border-t border-slate-200 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                <Languages className="w-3.5 h-3.5 text-slate-400" />
                {isEn ? 'Language' : 'Ngôn ngữ'}
              </span>
              <div className="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-md">
                <button
                  type="button"
                  onClick={() => setLang('vi')}
                  className={`px-2 py-0.5 text-[11px] font-semibold rounded cursor-pointer ${
                    lang === 'vi'
                      ? 'bg-white text-sky-700 shadow-sm'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  VI
                </button>
                <button
                  type="button"
                  onClick={() => setLang('en')}
                  className={`px-2 py-0.5 text-[11px] font-semibold rounded cursor-pointer ${
                    lang === 'en'
                      ? 'bg-white text-sky-700 shadow-sm'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  EN
                </button>
              </div>
            </div>
          </aside>
        </div>
      )}

      <div
        className={`flex-1 ${
          sidebarOpen ? 'lg:pl-64' : 'lg:pl-0'
        } flex flex-col min-w-0 transition-[padding] duration-200`}
      >
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-10">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              aria-label={isEn ? 'Open navigation menu' : 'Mở menu điều hướng'}
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button
              type="button"
              aria-label={
                sidebarOpen
                  ? isEn
                    ? 'Hide sidebar'
                    : 'Ẩn thanh bên'
                  : isEn
                  ? 'Show sidebar'
                  : 'Hiện thanh bên'
              }
              title={
                sidebarOpen
                  ? isEn
                    ? 'Hide sidebar'
                    : 'Ẩn thanh bên'
                  : isEn
                  ? 'Show sidebar'
                  : 'Hiện thanh bên'
              }
              onClick={() => setSidebarOpen((v) => !v)}
              className="hidden lg:inline-flex items-center justify-center p-2 -ml-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              {sidebarOpen ? (
                <PanelLeftClose className="w-4 h-4" />
              ) : (
                <PanelLeftOpen className="w-4 h-4" />
              )}
            </button>
            <div className="text-sm font-medium text-slate-900 truncate">
              HCMC GIS / {isEn ? activeNavMeta.labelEn : activeNavMeta.labelVi}
            </div>
          </div>

          {activeTab !== 'map' && (
            <div className="hidden md:block text-xs text-slate-500 truncate">
              {datasetMeta
                ? `${datasetMeta.startPeriod} – ${datasetMeta.endPeriod}`
                : isEn
                ? 'Ho Chi Minh City'
                : 'TP. Hồ Chí Minh'}
            </div>
          )}

          <div className="flex items-center gap-2 shrink-0">
            <div
              className="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg"
              role="group"
              aria-label={isEn ? 'Theme mode' : 'Chế độ giao diện sáng tối'}
            >
              <button
                type="button"
                onClick={() => setTheme('light')}
                aria-label={isEn ? 'Light mode' : 'Chế độ sáng'}
                title={isEn ? 'Light mode' : 'Chế độ sáng'}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  theme === 'light'
                    ? 'bg-white text-amber-600 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{isEn ? 'Light' : 'Sáng'}</span>
              </button>
              <button
                type="button"
                onClick={() => setTheme('dark')}
                aria-label={isEn ? 'Dark mode' : 'Chế độ tối'}
                title={isEn ? 'Dark mode' : 'Chế độ tối'}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  theme === 'dark'
                    ? 'bg-white text-sky-600 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{isEn ? 'Dark' : 'Tối'}</span>
              </button>
            </div>

            {activeTab === 'map' && (
              <button
                type="button"
                onClick={() => setShowMapChartModal((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  showMapChartModal
                    ? 'bg-teal-700 text-white hover:bg-teal-800'
                    : 'bg-sky-500 text-white hover:bg-sky-600 shadow-sm'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                {mapMode === 'compare'
                  ? isEn
                    ? 'Compare Chart'
                    : 'Biểu đồ so sánh 2 năm'
                  : mapMode === 'forecast'
                  ? isEn
                    ? `Forecast Chart (${mapForecastModel})`
                    : `Biểu đồ dự báo (${mapForecastModel})`
                  : isEn
                  ? `Show ${selectedYear} Chart`
                  : `Hiện biểu đồ năm ${selectedYear}`}
              </button>
            )}
          </div>
        </header>

        <main
          className={
            activeTab === 'map'
              ? 'flex-1 w-full min-w-0'
              : 'flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto'
          }
        >
          {activeTab === 'map' && (
            <WebGisMapPage
              geojson={mapGeoJson}
              activeIndex={mapIndex}
              onChangeIndex={setMapIndex}
              selectedYear={selectedYear}
              onChangeYear={(y) => {
                setMapMode('historical');
                setSelectedYear(y);
              }}
              viewMode={mapMode}
              onChangeViewMode={setMapMode}
              forecastModel={mapForecastModel}
              onChangeForecastModel={setMapForecastModel}
              forecastError={mapForecastError}
              onGoToForecast={() => setActiveTab('forecast')}
              rasters={rasters}
              mapLayerMeta={mapLayerMeta}
              cacheEntries={cacheEntries}
              onCacheUpdated={loadCacheStatus}
              customBoundary={customBoundary}
              layersLoaded={layersLoaded}
              readOnlyViewer={isViewerOnly}
              records={allRecords}
              showYearChart={showMapChartModal}
              onCloseYearChart={() => setShowMapChartModal(false)}
              onRastersUpdated={(nextRasters, focusYear, focusIndex) => {
                setRasters(nextRasters);
                if (focusIndex) setMapIndex(focusIndex);
                if (focusYear) {
                  setMapMode('historical');
                  setSelectedYear(focusYear);
                }
                setSpatialRevision((r) => r + 1);
                loadCacheStatus();
              }}
            />
          )}

          {activeTab !== 'map' && (
            <PageErrorBoundary resetKey={activeTab} isEn={isEn}>
              <Suspense
                fallback={
                  <div className="py-16 text-center text-sm text-slate-500">
                    {isEn ? 'Loading page...' : 'Đang nạp trang...'}
                  </div>
                }
              >
              {activeTab === 'overview' && (
                <OverviewPage
                  overview={overview}
                  overviewGeoJson={overviewGeoJson}
                  activeOverviewLayer={overviewLayer}
                  onChangeOverviewLayer={setOverviewLayer}
                  onNavigate={(tab) => setActiveTab(tab)}
                  customBoundary={customBoundary}
                  activeRaster={overviewActiveRaster}
                />
              )}

              {activeTab === 'analytics' && (
                <AnalyticsPage
                  districts={districts}
                  theme={theme}
                />
              )}

              {activeTab === 'forecast' && (
                <ForecastPage
                  records={allRecords}
                  sourceMode={datasetMeta?.sourceMode ?? 'empty'}
                  savedRuns={savedForecasts}
                  theme={theme}
                  onSavedRun={(run, allRuns) => {
                    if (Array.isArray(allRuns)) {
                      setSavedForecasts(allRuns);
                    } else {
                      setSavedForecasts((prev) => [
                        run,
                        ...prev.filter((r) => r.id !== run.id),
                      ]);
                    }
                    setSelectedForecastId(run.id);
                  }}
                  onDeleteRun={(runId, allRuns) => {
                    if (Array.isArray(allRuns)) {
                      setSavedForecasts(allRuns);
                    } else {
                      setSavedForecasts((prev) => prev.filter((r) => r.id !== runId));
                    }
                    if (selectedForecastId === runId) {
                      setSelectedForecastId(null);
                    }
                  }}
                  onOpenOnMap={(run) => {
                    setMapIndex(run.targetIndex);
                    setSelectedForecastId(run.id);
                    setMapMode('forecast');
                    setActiveTab('map');
                  }}
                  customBoundary={customBoundary}
                />
              )}

              {!isViewerOnly && activeTab === 'data' && (
                <DataManagementPage
                  metadata={datasetMeta}
                  previewRecords={allRecords.slice(0, 15)}
                  forecasts={savedForecasts}
                  rasters={rasters}
                  cacheEntries={cacheEntries}
                  customBoundary={customBoundary}
                  districtFeatures={mapGeoJson?.features ?? overviewGeoJson?.features ?? []}
                  appConfig={appConfig}
                  onUpdateAppConfig={async (nextCfg) => {
                    const res = await fetch('/api/app-config', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(nextCfg),
                    });
                    if (res.ok) {
                      const saved = await res.json();
                      setAppConfig(saved);
                      if (saved.hideDataManagement) setActiveTab('map');
                    }
                  }}
                  onRastersChanged={(nextRasters, focusYear, focusIndex) => {
                    setRasters(nextRasters);
                    if (focusIndex) setMapIndex(focusIndex);
                    if (focusYear) {
                      setMapMode('historical');
                      setSelectedYear(focusYear);
                      setActiveTab('map');
                    }
                    setSpatialRevision((r) => r + 1);
                    loadCacheStatus();
                  }}
                  onDatasetUpdated={async () => {
                    setSpatialRevision((r) => r + 1);
                    await loadCoreData();
                  }}
                />
              )}

              {activeTab === 'methodology' && <MethodologyPage />}
              </Suspense>
            </PageErrorBoundary>
          )}
        </main>
      </div>
    </div>
  );
}