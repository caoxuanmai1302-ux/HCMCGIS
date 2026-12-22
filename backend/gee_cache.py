import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from .boundary_helper import (
    build_spatial_features_from_boundary,
    hydrate_geometry_into_geojson,
    read_custom_boundary,
    strip_geometry_from_geojson,
)
from .indices import classify_index_value
from .store import store

CACHE_DIR = Path(os.getcwd()) / "data" / "cache"
LAYERS_DIR = CACHE_DIR / "layers"
MANIFEST_PATH = CACHE_DIR / "cache_manifest.json"
VALID_INDICES = ("lst", "ndvi", "tvdi", "vci", "tci", "vhi")


def _ensure_cache_dirs():
    LAYERS_DIR.mkdir(parents=True, exist_ok=True)


def _make_cache_key(year: int, index: str) -> str:
    return f"{year}_{index}"


def _resolve_layer_file_path(year: int, index: str) -> Path:
    if not isinstance(year, int) or year < 2013 or year > 2035:
        raise ValueError("Năm không hợp lệ")
    if index not in VALID_INDICES:
        raise ValueError("Chỉ số không hợp lệ")
    file_path = (LAYERS_DIR / f"{year}_{index}.json").resolve()
    if file_path.parent != LAYERS_DIR.resolve():
        raise ValueError("Đường dẫn cache không hợp lệ")
    return file_path


def _extract_meta_from_layer_file(file_path: Path) -> Optional[dict]:
    try:
        with file_path.open("r", encoding="utf-8") as fh:
            head = fh.read(4096)
        idx = head.find('"meta"')
        if idx != -1:
            brace_start = head.find("{", idx)
            if brace_start != -1:
                depth = 0
                in_str = False
                escape = False
                for pos in range(brace_start, len(head)):
                    ch = head[pos]
                    if escape:
                        escape = False
                        continue
                    if ch == "\\":
                        escape = True
                        continue
                    if ch == '"':
                        in_str = not in_str
                        continue
                    if not in_str:
                        if ch == "{":
                            depth += 1
                        elif ch == "}":
                            depth -= 1
                            if depth == 0:
                                meta = json.loads(head[brace_start : pos + 1])
                                if isinstance(meta, dict) and meta.get("key") and meta.get("source") != "demo":
                                    return meta
                                break
        parsed = json.loads(file_path.read_text(encoding="utf-8"))
        meta = parsed.get("meta")
        if isinstance(meta, dict) and meta.get("key") and meta.get("source") != "demo":
            return meta
    except Exception:
        pass
    return None


def _sanitize_grid(grid: Optional[dict]) -> Optional[dict]:
    if not grid:
        return None
    raw_data = grid.get("data")
    if isinstance(raw_data, list):
        has_bad = any(isinstance(v, float) and not math.isfinite(v) for v in raw_data)
        if not has_bad:
            return grid
        clean = dict(grid)
        clean["data"] = [
            None if (v is None or (isinstance(v, float) and not math.isfinite(v))) else v
            for v in raw_data
        ]
        return clean
    return grid


class GeeCacheManager:
    def __init__(self):
        _ensure_cache_dirs()
        self.manifest = self._load_manifest()

    def _load_manifest(self) -> dict[str, dict]:
        m: dict[str, dict] = {}
        manifest_dirty = False
        if MANIFEST_PATH.exists():
            try:
                arr = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
                if isinstance(arr, list):
                    for item in arr:
                        if isinstance(item, dict) and item.get("key") and item.get("source") != "demo":
                            key = item["key"]
                            if (LAYERS_DIR / f"{key}.json").is_file():
                                m[key] = item
                            else:
                                manifest_dirty = True
            except Exception:
                pass

        if LAYERS_DIR.exists():
            for fname in os.listdir(LAYERS_DIR):
                if not fname.endswith(".json"):
                    continue
                stem = fname[:-5]
                if stem in m:
                    continue
                meta = _extract_meta_from_layer_file(LAYERS_DIR / fname)
                if meta:
                    m[meta["key"]] = meta
                    manifest_dirty = True

        if manifest_dirty or (m and not MANIFEST_PATH.exists()):
            try:
                items = sorted(m.values(), key=lambda x: (x["year"], x["index"]))
                MANIFEST_PATH.write_text(
                    json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8"
                )
            except Exception:
                pass
        return m

    def _save_manifest(self):
        _ensure_cache_dirs()
        items = sorted(self.manifest.values(), key=lambda x: (x["year"], x["index"]))
        MANIFEST_PATH.write_text(
            json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    def get_status(self) -> dict:
        entries = sorted(self.manifest.values(), key=lambda x: (x["year"], x["index"]))
        return {
            "entries": entries,
            "geeConfigured": False,
            "geeStatusMessage": "Hệ thống hoạt động hoàn toàn từ dữ liệu .TIF và CSV cục bộ (không gửi request đến Google Earth Engine).",
        }

    def clear_cache(self, year: Optional[int] = None) -> dict:
        cleared = 0
        for key, meta in list(self.manifest.items()):
            if year is not None and meta.get("year") != year:
                continue
            file_path = _resolve_layer_file_path(meta["year"], meta["index"])
            if file_path.exists():
                file_path.unlink()
            del self.manifest[key]
            cleared += 1
        self._save_manifest()
        return {"clearedCount": cleared}

    def ingest_uploaded_tif_to_cache(
        self,
        year: int,
        index: str,
        raster_grid: dict,
        district_values: dict[str, float],
    ) -> dict:
        key = _make_cache_key(year, index)
        file_path = _resolve_layer_file_path(year, index)
        now = datetime.now(timezone.utc).isoformat()

        active_records = [r for r in store.get_records() if r.get("year") == year]
        clean_grid = _sanitize_grid(raster_grid)
        source_label = f"DỮ LIỆU TẢI LÊN (.TIF) · Cache Server ({clean_grid['fileName']})"

        custom_boundary = read_custom_boundary()
        if custom_boundary:
            raw_features = build_spatial_features_from_boundary(
                boundary=custom_boundary,
                period_records=active_records,
                active_index=index,
                period=str(year),
                is_forecast=False,
                include_geometry=False,
            )
            features = []
            for feat in raw_features:
                did = feat["properties"]["districtId"]
                if did in district_values:
                    val = district_values[did]
                    props = dict(feat["properties"])
                    props[index] = val
                    props["classification"] = classify_index_value(index, val)
                    features.append({**feat, "properties": props})
                else:
                    features.append(feat)
        else:
            features = []

        geojson = {
            "type": "FeatureCollection",
            "metadata": {
                "sourceMode": "uploaded",
                "sourceLabel": source_label,
                "period": str(year),
                "mode": "historical",
            },
            "features": features,
        }

        meta = {
            "key": key,
            "year": year,
            "index": index,
            "source": "tif_uploaded",
            "sourceLabel": source_label,
            "cachedAt": now,
            "fileName": clean_grid["fileName"],
            "width": clean_grid["width"],
            "height": clean_grid["height"],
            "epsg": clean_grid["epsg"],
        }

        payload = {"meta": meta, "geojson": geojson, "rasterGrid": clean_grid}
        _ensure_cache_dirs()
        file_path.write_text(
            json.dumps(payload, ensure_ascii=False, allow_nan=False), encoding="utf-8"
        )
        self.manifest[key] = meta
        self._save_manifest()
        return meta

    def get_or_fetch_layer(self, year: int, index: str, include_geometry: bool = True) -> dict:
        key = _make_cache_key(year, index)
        file_path = _resolve_layer_file_path(year, index)

        existing_meta = self.manifest.get(key)
        if existing_meta is None and file_path.exists():
            try:
                disk_file = json.loads(file_path.read_text(encoding="utf-8"))
                meta = disk_file.get("meta", {})
                if meta.get("key") == key and meta.get("source") != "demo":
                    existing_meta = meta
                    self.manifest[key] = existing_meta
                    self._save_manifest()
            except Exception:
                pass

        if existing_meta is not None and file_path.exists():
            cached = json.loads(file_path.read_text(encoding="utf-8"))
            custom_boundary = read_custom_boundary()
            response_geojson = cached["geojson"]
            if (
                custom_boundary
                and len(response_geojson.get("features", []))
                != len(custom_boundary["geojson"]["features"])
            ):
                year_records = [r for r in store.get_records() if r.get("year") == year]
                response_geojson = {
                    **response_geojson,
                    "features": build_spatial_features_from_boundary(
                        boundary=custom_boundary,
                        period_records=year_records,
                        active_index=index,
                        period=str(year),
                        is_forecast=False,
                        include_geometry=include_geometry,
                    ),
                }
            elif not include_geometry:
                response_geojson = strip_geometry_from_geojson(response_geojson)
            else:
                response_geojson = hydrate_geometry_into_geojson(response_geojson, custom_boundary)

            gj_meta = dict(response_geojson.get("metadata") or {})
            gj_meta["sourceMode"] = "historical"
            gj_meta["mode"] = "historical"
            if not gj_meta.get("sourceLabel"):
                gj_meta["sourceLabel"] = cached["meta"]["sourceLabel"]
            response_geojson = {**response_geojson, "metadata": gj_meta}

            return {
                "source": cached["meta"]["source"],
                "sourceLabel": cached["meta"]["sourceLabel"],
                "sourceMode": "historical",
                "year": year,
                "index": index,
                "cachedAt": cached["meta"]["cachedAt"],
                "geojson": response_geojson,
                "rasterGrid": _sanitize_grid(cached.get("rasterGrid")),
            }

        year_records = [r for r in store.get_records() if r.get("year") == year]
        active_meta = store.get_metadata()
        raw_store_mode = active_meta.get("sourceMode") or "empty"
        if raw_store_mode in ("gee_uploaded", "gee_live", "demo"):
            raw_store_mode = "historical"
        source_mode = raw_store_mode if year_records else "empty"
        source = source_mode
        source_label = (
            active_meta["sourceLabel"]
            if year_records
            else f"Chưa có dữ liệu .TIF hoặc CSV cho năm {year}"
        )

        custom_boundary = read_custom_boundary()
        features = (
            build_spatial_features_from_boundary(
                boundary=custom_boundary,
                period_records=year_records,
                active_index=index,
                period=str(year),
                is_forecast=False,
                include_geometry=include_geometry,
            )
            if custom_boundary
            else []
        )

        geojson = {
            "type": "FeatureCollection",
            "metadata": {
                "sourceMode": source_mode,
                "sourceLabel": source_label,
                "period": str(year),
                "mode": "historical",
            },
            "features": features,
        }

        return {
            "source": source,
            "sourceLabel": source_label,
            "sourceMode": source_mode,
            "year": year,
            "index": index,
            "cachedAt": datetime.now(timezone.utc).isoformat(),
            "geojson": geojson,
            "rasterGrid": None,
        }


gee_cache = GeeCacheManager()
