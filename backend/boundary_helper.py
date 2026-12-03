import json
import math
import os
import re
import threading
from pathlib import Path
from typing import Any, Optional

from .indices import classify_index_value, make_unit_id

BOUNDARY_PATH = Path(os.getcwd()) / "data" / "custom_boundary.json"
_BOUNDARY_LOCK = threading.Lock()
_BOUNDARY_CACHE: dict[str, Any] = {
    "sig": None,
    "boundary": None,
    "units": None,
}

UNIT_KEYS = [
    "districtName",
    "Ten_Xa",
    "TEN_XA",
    "Ten_Phuong",
    "TEN_PHUONG",
    "NAME_3",
    "VARNAME_3",
    "ADM3_VI",
    "ADM3_EN",
    "Xa",
    "XA",
    "Phuong",
    "PHUONG",
    "TenXa",
    "TENXA",
    "TenPhuong",
    "Ten_DVHC",
    "TEN_DVHC",
    "TENDVHC",
    "Ten_Huyen",
    "TEN_HUYEN",
    "NAME_2",
    "ADM2_VI",
    "ADM2_EN",
    "Ten",
    "TEN",
    "Name",
    "NAME",
]

PARENT_KEYS = [
    "Ten_Huyen",
    "TEN_HUYEN",
    "NAME_2",
    "ADM2_VI",
    "QUAN_HUYEN",
    "HUYEN",
    "District",
]


def _get_boundary_entry() -> tuple[Optional[dict], Optional[list[dict]]]:
    if not BOUNDARY_PATH.exists():
        with _BOUNDARY_LOCK:
            _BOUNDARY_CACHE["sig"] = None
            _BOUNDARY_CACHE["boundary"] = None
            _BOUNDARY_CACHE["units"] = None
        return None, None
    try:
        st = BOUNDARY_PATH.stat()
        sig = (st.st_mtime_ns, st.st_size)
    except OSError:
        return None, None

    with _BOUNDARY_LOCK:
        if _BOUNDARY_CACHE["sig"] == sig and _BOUNDARY_CACHE["boundary"] is not None:
            return _BOUNDARY_CACHE["boundary"], _BOUNDARY_CACHE["units"]

    try:
        parsed = json.loads(BOUNDARY_PATH.read_text(encoding="utf-8"))
        features = parsed.get("geojson", {}).get("features", [])
        if parsed.get("geojson", {}).get("type") == "FeatureCollection" and len(features) > 0:
            units = _compute_boundary_units(parsed)
            with _BOUNDARY_LOCK:
                _BOUNDARY_CACHE["sig"] = sig
                _BOUNDARY_CACHE["boundary"] = parsed
                _BOUNDARY_CACHE["units"] = units
            return parsed, units
        return None, None
    except Exception:
        return None, None


def get_boundary_signature() -> Optional[str]:
    if not BOUNDARY_PATH.exists():
        return None
    try:
        st = BOUNDARY_PATH.stat()
        return f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
    except OSError:
        return None


def read_custom_boundary() -> Optional[dict]:
    boundary, _ = _get_boundary_entry()
    return boundary


def _is_readable_text_name(val: Any) -> bool:
    if not isinstance(val, str):
        return False
    trimmed = val.strip()
    if not trimmed:
        return False
    if re.match(r"^[\d\s.,_-]+$", trimmed):
        return False
    return any(ch.isalpha() for ch in trimmed)


def _extract_shapefile_unit_and_parent(props: dict, fallback_idx: int) -> tuple[str, Optional[str]]:
    unit_name: Optional[str] = None
    for k in UNIT_KEYS:
        if _is_readable_text_name(props.get(k)):
            unit_name = str(props[k]).strip()
            break

    if not unit_name:
        for k, v in props.items():
            if re.match(r"^(id|fid|gid|objectid|ma_|code)", k, re.IGNORECASE):
                continue
            if _is_readable_text_name(v):
                unit_name = v.strip()
                break

    parent_name: Optional[str] = None
    for pk in PARENT_KEYS:
        if _is_readable_text_name(props.get(pk)):
            candidate = str(props[pk]).strip()
            if candidate != unit_name:
                parent_name = candidate
                break

    return unit_name or f"Khu vực {fallback_idx + 1}", parent_name


def _compute_feature_centroid(feat: dict) -> tuple[float, float]:
    sum_lng = 0.0
    sum_lat = 0.0
    count = 0

    def consume_ring(ring: list):
        nonlocal sum_lng, sum_lat, count
        for pt in ring:
            if len(pt) >= 2 and isinstance(pt[0], (int, float)) and isinstance(pt[1], (int, float)):
                if math.isfinite(pt[0]) and math.isfinite(pt[1]):
                    sum_lng += float(pt[0])
                    sum_lat += float(pt[1])
                    count += 1

    geom = feat.get("geometry", {})
    gtype = geom.get("type")
    coords = geom.get("coordinates", [])
    if gtype == "Polygon" and coords:
        consume_ring(coords[0])
    elif gtype == "MultiPolygon":
        for poly in coords:
            if poly:
                consume_ring(poly[0])

    if count == 0:
        return 10.77, 106.68
    return round(sum_lat / count, 5), round(sum_lng / count, 5)


def _compute_boundary_units(boundary: dict) -> list[dict]:
    features = boundary.get("geojson", {}).get("features", [])
    raw_names = [
        _extract_shapefile_unit_and_parent(f.get("properties") or {}, idx)
        for idx, f in enumerate(features)
    ]

    name_counts: dict[str, int] = {}
    for unit_name, _ in raw_names:
        name_counts[unit_name] = name_counts.get(unit_name, 0) + 1

    used_final_names: dict[str, int] = {}
    used_final_ids: set[str] = set()
    units: list[dict] = []

    for idx, f in enumerate(features):
        unit_name, parent_name = raw_names[idx]
        display_name = (
            f"{unit_name} ({parent_name})"
            if name_counts.get(unit_name, 0) > 1 and parent_name
            else unit_name
        )
        seen_count = used_final_names.get(display_name, 0)
        used_final_names[display_name] = seen_count + 1
        if seen_count > 0:
            display_name = f"{display_name} #{seen_count + 1}"

        district_id = make_unit_id(display_name)
        if district_id in used_final_ids:
            suffix = 2
            while f"{district_id}-{suffix}" in used_final_ids:
                suffix += 1
            district_id = f"{district_id}-{suffix}"
        used_final_ids.add(district_id)
        c_lat, c_lng = _compute_feature_centroid(f)

        units.append(
            {
                "id": district_id,
                "name": display_name,
                "rawName": unit_name,
                "type": parent_name or "Đơn vị Shapefile",
                "areaKm2": 0,
                "centroidLat": c_lat,
                "centroidLng": c_lng,
                "feature": f,
            }
        )
    return units


def extract_boundary_units(boundary: dict) -> list[dict]:
    cached_boundary, cached_units = _get_boundary_entry()
    if cached_boundary is boundary and cached_units is not None:
        return cached_units
    return _compute_boundary_units(boundary)


def build_spatial_features_from_boundary(
    boundary: dict,
    period_records: list[dict],
    active_index: str,
    period: str,
    is_forecast: bool = False,
    forecast_model: Optional[str] = None,
    forecast_target_key: Optional[str] = None,
    forecast_by_id: Optional[dict[str, dict]] = None,
    forecast_by_name: Optional[dict[str, dict]] = None,
    include_geometry: bool = True,
) -> list[dict]:
    units = extract_boundary_units(boundary)

    record_by_id: dict[str, dict] = {}
    record_by_name: dict[str, dict] = {}
    for r in period_records:
        record_by_id[r["districtId"]] = r
        record_by_name[r["districtName"].strip().lower()] = r

    output: list[dict] = []
    for u in units:
        f = u["feature"]
        district_id = u["id"]
        display_name = u["name"]
        unit_name = u["rawName"]
        if "centroidLat" in u and "centroidLng" in u:
            c_lat, c_lng = u["centroidLat"], u["centroidLng"]
        else:
            c_lat, c_lng = _compute_feature_centroid(f)

        rec = (
            record_by_id.get(district_id)
            or record_by_name.get(display_name.lower())
            or record_by_name.get(unit_name.lower())
        )
        f_item = None
        if forecast_by_id and district_id in forecast_by_id:
            f_item = forecast_by_id[district_id]
        elif forecast_by_name:
            f_item = forecast_by_name.get(display_name.lower()) or forecast_by_name.get(unit_name.lower())

        pred_val = None
        if is_forecast and f_item is not None:
            pred_val = f_item.get("gruNext") if forecast_model == "GRU" else f_item.get("lstmNext")

        lst = (
            pred_val
            if (is_forecast and forecast_target_key == "lst" and pred_val is not None)
            else (rec["lst"] if rec else None)
        )
        ndvi = (
            pred_val
            if (is_forecast and forecast_target_key == "ndvi" and pred_val is not None)
            else (rec["ndvi"] if rec else None)
        )
        tvdi = (
            pred_val
            if (is_forecast and forecast_target_key == "tvdi" and pred_val is not None)
            else (rec["tvdi"] if rec else None)
        )
        vci = rec["vci"] if rec else None
        tci = rec["tci"] if rec else None
        vhi = rec["vhi"] if rec else None

        values = {
            "lst": lst,
            "ndvi": ndvi,
            "tvdi": tvdi,
            "vci": vci,
            "tci": tci,
            "vhi": vhi,
        }
        active_val = values.get(active_index)
        classification = (
            classify_index_value(active_index, active_val)
            if isinstance(active_val, (int, float)) and math.isfinite(active_val)
            else "Chưa có dữ liệu"
        )

        props = dict(f.get("properties") or {})
        props.update(
            {
                "districtId": district_id,
                "districtName": display_name,
                "districtType": u["type"],
                "areaKm2": 0,
                "centroidLat": c_lat,
                "centroidLng": c_lng,
                "period": period,
                **values,
                "classification": classification,
                "isForecast": is_forecast,
            }
        )
        if is_forecast and forecast_model:
            props["forecastModel"] = forecast_model

        output.append(
            {
                "type": "Feature",
                "properties": props,
                "geometry": f["geometry"] if include_geometry else None,
            }
        )

    return output


def strip_geometry_from_geojson(geojson: dict) -> dict:
    features = geojson.get("features") or []
    return {
        **geojson,
        "features": [
            {
                "type": f.get("type", "Feature"),
                "properties": f.get("properties") or {},
                "geometry": None,
            }
            for f in features
        ],
    }


def hydrate_geometry_into_geojson(geojson: dict, boundary: Optional[dict]) -> dict:
    if not boundary:
        return geojson
    features = geojson.get("features") or []
    if not features or all(f.get("geometry") is not None for f in features):
        return geojson

    units = extract_boundary_units(boundary)
    boundary_features = boundary.get("geojson", {}).get("features", [])
    geom_by_id = {u["id"]: u["feature"].get("geometry") for u in units}
    geom_by_name: dict[str, Any] = {}
    for u in units:
        geom = u["feature"].get("geometry")
        geom_by_name.setdefault(u["name"].lower(), geom)
        geom_by_name.setdefault(u["rawName"].lower(), geom)

    same_len = len(features) == len(boundary_features)
    hydrated: list[dict] = []
    for idx, f in enumerate(features):
        if f.get("geometry") is not None:
            hydrated.append(f)
            continue
        props = f.get("properties") or {}
        did = props.get("districtId")
        dname = str(props.get("districtName") or "").strip().lower()
        geom = (
            (geom_by_id.get(did) if did else None)
            or (boundary_features[idx].get("geometry") if same_len else None)
            or (geom_by_name.get(dname) if dname else None)
        )
        hydrated.append({**f, "geometry": geom})

    return {**geojson, "features": hydrated}
