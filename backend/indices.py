import math
import re
import unicodedata
from typing import Optional


def slugify_unit_name(name: str) -> str:
    nfd = unicodedata.normalize("NFD", name)
    no_marks = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    ascii_str = (
        no_marks.replace("đ", "d")
        .replace("Đ", "D")
        .lower()
    )
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_str).strip("-")
    return slug or "don-vi"


def _fnv1a_hex4(text: str) -> str:
    h = 0x811C9DC5
    for ch in text:
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"[:4]


def make_unit_id(name: str) -> str:
    clean = unicodedata.normalize("NFC", name.strip())
    slug = slugify_unit_name(clean)
    h = _fnv1a_hex4(clean.lower())
    return f"unit-{slug}-{h}"


def _is_finite_num(val) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val))


def classify_index_value(key: str, value: float) -> str:
    if not _is_finite_num(value):
        return "Chưa có dữ liệu"
    if key == "lst":
        if value < 27:
            return "Mát (< 27°C)"
        if value < 30:
            return "Ôn hòa (27–30°C)"
        if value < 33:
            return "Trung bình ấm (30–33°C)"
        if value < 36:
            return "Nóng (33–36°C)"
        return "Đảo nhiệt rất nóng (> 36°C)"
    if key == "ndvi":
        if value < 0.1:
            return "Đất trống / Đô thị hóa cao"
        if value < 0.25:
            return "Thực vật rất thưa"
        if value < 0.45:
            return "Thực vật trung bình"
        if value < 0.65:
            return "Thực vật tốt"
        return "Thảm thực vật dày đặc"
    if key == "tvdi":
        if value < 0.2:
            return "Rất ẩm (Không hạn)"
        if value < 0.4:
            return "Ẩm / Bình thường"
        if value < 0.6:
            return "Khô nhẹ"
        if value < 0.8:
            return "Khô hạn"
        return "Khô hạn gay gắt"
    if key == "vci":
        if value < 20:
            return "Thực vật suy giảm nặng"
        if value < 40:
            return "Thực vật dưới trung bình"
        if value < 60:
            return "Điều kiện thực vật bình thường"
        if value < 80:
            return "Điều kiện thực vật tốt"
        return "Điều kiện thực vật rất tốt"
    if key == "tci":
        if value < 20:
            return "Stress nhiệt cực đoan"
        if value < 40:
            return "Áp lực nhiệt cao"
        if value < 60:
            return "Điều kiện nhiệt bình thường"
        if value < 80:
            return "Điều kiện nhiệt thuận lợi"
        return "Điều kiện nhiệt rất mát"
    if key == "vhi":
        if value < 10:
            return "Hạn cực đoan (< 10%)"
        if value < 20:
            return "Hạn nghiêm trọng (10–20%)"
        if value < 30:
            return "Hạn vừa (20–30%)"
        if value < 40:
            return "Hạn nhẹ (30–40%)"
        return "Khỏe mạnh / Không hạn (> 40%)"
    return ""


def fit_linear_regression(xs: list[float], ys: list[float]) -> dict:
    n = min(len(xs), len(ys))
    if n < 2:
        return {
            "slope": 0.0,
            "intercept": ys[0] if ys else 0.0,
            "pearsonR": 0.0,
            "rSquared": 0.0,
        }

    mean_x = sum(xs[:n]) / n
    mean_y = sum(ys[:n]) / n

    num = 0.0
    den_x = 0.0
    den_y = 0.0
    for i in range(n):
        dx = xs[i] - mean_x
        dy = ys[i] - mean_y
        num += dx * dy
        den_x += dx * dx
        den_y += dy * dy

    slope = 0.0 if den_x == 0 else num / den_x
    intercept = mean_y - slope * mean_x
    pearson_r = 0.0 if (den_x == 0 or den_y == 0) else num / math.sqrt(den_x * den_y)
    return {
        "slope": slope,
        "intercept": intercept,
        "pearsonR": pearson_r,
        "rSquared": pearson_r * pearson_r,
    }


def fit_tvdi_edges(points: list[dict], basis: str = "zonal_unit_means") -> dict:
    valid_points = [
        {"ndvi": float(p["ndvi"]), "lst": float(p["lst"])}
        for p in points
        if _is_finite_num(p.get("ndvi")) and _is_finite_num(p.get("lst"))
    ]
    land_points = [p for p in valid_points if 0.05 <= p["ndvi"] <= 0.85]
    active_points = land_points if len(land_points) >= 6 else valid_points

    if len(active_points) < 6:
        return {
            "available": False,
            "edgeBasis": basis,
            "dryEdge": None,
            "wetEdge": None,
            "reason": "Cần tối thiểu 6 điểm hợp lệ (NDVI, LST) để ước lượng biên khô – biên ẩm.",
        }

    min_ndvi = min(p["ndvi"] for p in active_points)
    max_ndvi = max(p["ndvi"] for p in active_points)
    if max_ndvi - min_ndvi < 0.02:
        return {
            "available": False,
            "edgeBasis": basis,
            "dryEdge": None,
            "wetEdge": None,
            "reason": "Biên độ NDVI quá hẹp (< 0.02) để phân khoảng ước lượng biên khô – biên ẩm.",
        }

    bin_count = min(10, max(5, len(active_points) // 6))
    step = (max_ndvi - min_ndvi) / bin_count

    dry_x, dry_y, wet_x, wet_y = [], [], [], []
    for b in range(bin_count):
        lo = min_ndvi + b * step
        hi = lo + step + (0.001 if b == bin_count - 1 else 0.0)
        in_bin = [p for p in active_points if lo <= p["ndvi"] < hi]
        if len(in_bin) >= 2:
            in_bin.sort(key=lambda p: p["lst"])
            low_idx = max(0, int(math.floor(len(in_bin) * 0.05)))
            high_idx = min(len(in_bin) - 1, int(math.ceil(len(in_bin) * 0.95)) - 1)
            wet_x.append(in_bin[low_idx]["ndvi"])
            wet_y.append(in_bin[low_idx]["lst"])
            dry_x.append(in_bin[high_idx]["ndvi"])
            dry_y.append(in_bin[high_idx]["lst"])

    if len(dry_x) < 3 or len(wet_x) < 3:
        return {
            "available": False,
            "edgeBasis": basis,
            "dryEdge": None,
            "wetEdge": None,
            "reason": "Không đủ khoảng NDVI (tối thiểu 3 khoảng) để hồi quy biên khô – biên ẩm.",
        }

    dry_reg = fit_linear_regression(dry_x, dry_y)
    wet_reg = fit_linear_regression(wet_x, wet_y)
    return {
        "available": True,
        "edgeBasis": basis,
        "dryEdge": {
            "slope": round(dry_reg["slope"], 4),
            "intercept": round(dry_reg["intercept"], 4),
        },
        "wetEdge": {
            "slope": round(wet_reg["slope"], 4),
            "intercept": round(wet_reg["intercept"], 4),
        },
        "reason": None,
    }


def _extract_season_key(record: dict) -> str:
    period = str(record.get("period") or "").strip()
    m_month = re.match(r"^\d{4}-(\d{2})$", period)
    if m_month:
        return f"M{int(m_month.group(1)):02d}"
    m_quarter = re.match(r"^\d{4}-Q([1-4])$", period, re.IGNORECASE)
    if m_quarter:
        return f"Q{m_quarter.group(1)}"
    month_val = record.get("month")
    if isinstance(month_val, int) and 1 <= month_val <= 12:
        return f"M{month_val:02d}"
    quarter_val = record.get("quarter")
    if isinstance(quarter_val, int) and 1 <= quarter_val <= 4:
        return f"Q{quarter_val}"
    return "ANNUAL"


def compute_derived_environmental_indices_with_meta(
    raw_records: list[dict],
    force_tvdi: bool = False,
    tvdi_source: str = "",
) -> tuple[list[dict], dict]:
    if not raw_records:
        return [], {
            "spatialUnit": "admin_zonal_mean",
            "tvdi": "none",
            "vci": "none",
            "tci": "none",
            "vhi": "none",
            "edgeBasis": "none",
            "dryEdge": None,
            "wetEdge": None,
        }

    n = len(raw_records)
    provided_tvdi = sum(1 for r in raw_records if _is_finite_num(r.get("tvdi")))
    provided_vci = sum(1 for r in raw_records if _is_finite_num(r.get("vci")))
    provided_tci = sum(1 for r in raw_records if _is_finite_num(r.get("tci")))
    provided_vhi = sum(1 for r in raw_records if _is_finite_num(r.get("vhi")))

    edges: dict = {
        "available": False,
        "edgeBasis": "none",
        "dryEdge": None,
        "wetEdge": None,
        "reason": None,
    }

    if force_tvdi or provided_tvdi == 0:
        edges = fit_tvdi_edges(
            [{"ndvi": r["ndvi"], "lst": r["lst"]} for r in raw_records],
            basis="zonal_unit_means",
        )
        if edges["available"]:
            tvdi_mode = "compute_all"
            tvdi_method = "zonal_trapezoid"
        else:
            tvdi_mode = "none"
            tvdi_method = "unavailable_insufficient_data"
    elif provided_tvdi == n:
        tvdi_mode = "keep_all"
        if tvdi_source == "sandholt_pixel":
            tvdi_method = "sandholt_pixel_zonal"
        elif tvdi_source == "raster_band":
            tvdi_method = "raster_band_zonal"
        else:
            tvdi_method = "csv_provided"
    else:
        # Prevent mixing pre-computed TVDI rows with empirically fitted TVDI rows
        tvdi_mode = "keep_provided_only"
        tvdi_method = "partial_provided_unmixed"

    raster_source = tvdi_source in ("sandholt_pixel", "raster_band")
    provided_label = "raster_band_zonal" if raster_source else "csv_provided"

    if provided_vci == n:
        vci_mode, vci_method = "keep_all", provided_label
    elif provided_vci == 0:
        vci_mode, vci_method = "compute_all", "zonal_seasonal_minmax"
    else:
        vci_mode, vci_method = "keep_provided_only", "partial_provided_unmixed"

    if provided_tci == n:
        tci_mode, tci_method = "keep_all", provided_label
    elif provided_tci == 0:
        tci_mode, tci_method = "compute_all", "zonal_seasonal_minmax"
    else:
        tci_mode, tci_method = "keep_provided_only", "partial_provided_unmixed"

    if provided_vhi == n:
        vhi_mode, vhi_method = "keep_all", provided_label
    elif provided_vhi == 0:
        vhi_mode = "compute_all"
        vhi_method = (
            "zonal_seasonal_minmax"
            if (vci_mode == "compute_all" and tci_mode == "compute_all")
            else "derived_from_vci_tci"
        )
    else:
        vhi_mode, vhi_method = "keep_provided_only", "partial_provided_unmixed"

    # Compute seasonal min/max per (districtId, season_key) across years
    seasonal_extremes: dict[tuple[str, str], dict] = {}
    for r in raw_records:
        key = (r["districtId"], _extract_season_key(r))
        ndvi_val = float(r["ndvi"])
        lst_val = float(r["lst"])
        cur = seasonal_extremes.get(key)
        if cur is None:
            seasonal_extremes[key] = {
                "ndviMin": ndvi_val,
                "ndviMax": ndvi_val,
                "lstMin": lst_val,
                "lstMax": lst_val,
                "count": 1,
            }
        else:
            cur["ndviMin"] = min(cur["ndviMin"], ndvi_val)
            cur["ndviMax"] = max(cur["ndviMax"], ndvi_val)
            cur["lstMin"] = min(cur["lstMin"], lst_val)
            cur["lstMax"] = max(cur["lstMax"], lst_val)
            cur["count"] += 1

    dry_edge = edges.get("dryEdge")
    wet_edge = edges.get("wetEdge")

    out: list[dict] = []
    for r in raw_records:
        lst_val = float(r["lst"])
        ndvi_val = float(r["ndvi"])
        s_key = (r["districtId"], _extract_season_key(r))
        ext = seasonal_extremes[s_key]

        # TVDI
        tvdi_out: Optional[float]
        if tvdi_mode == "compute_all" and dry_edge is not None and wet_edge is not None:
            lst_max_edge = dry_edge["intercept"] + dry_edge["slope"] * ndvi_val
            lst_min_edge = wet_edge["intercept"] + wet_edge["slope"] * ndvi_val
            edge_span = lst_max_edge - lst_min_edge
            if edge_span >= 0.5:
                tvdi_out = round(min(1.0, max(0.0, (lst_val - lst_min_edge) / edge_span)), 4)
            else:
                tvdi_out = None
        elif tvdi_mode in ("keep_all", "keep_provided_only") and _is_finite_num(r.get("tvdi")):
            tvdi_out = round(float(r["tvdi"]), 4)
        else:
            tvdi_out = None

        # VCI (seasonal normalization per admin unit across >= 2 years/periods)
        vci_out: Optional[float]
        if vci_mode == "compute_all":
            ndvi_span = ext["ndviMax"] - ext["ndviMin"]
            if ext["count"] >= 2 and ndvi_span > 1e-4:
                vci_out = round(
                    min(100.0, max(0.0, 100.0 * (ndvi_val - ext["ndviMin"]) / ndvi_span)),
                    2,
                )
            else:
                vci_out = None
        elif vci_mode in ("keep_all", "keep_provided_only") and _is_finite_num(r.get("vci")):
            vci_out = round(float(r["vci"]), 2)
        else:
            vci_out = None

        # TCI (seasonal normalization per admin unit across >= 2 years/periods)
        tci_out: Optional[float]
        if tci_mode == "compute_all":
            lst_span = ext["lstMax"] - ext["lstMin"]
            if ext["count"] >= 2 and lst_span > 0.01:
                tci_out = round(
                    min(100.0, max(0.0, 100.0 * (ext["lstMax"] - lst_val) / lst_span)),
                    2,
                )
            else:
                tci_out = None
        elif tci_mode in ("keep_all", "keep_provided_only") and _is_finite_num(r.get("tci")):
            tci_out = round(float(r["tci"]), 2)
        else:
            tci_out = None

        # VHI
        vhi_out: Optional[float]
        if vhi_mode == "compute_all":
            if vci_out is not None and tci_out is not None:
                vhi_out = round(0.5 * vci_out + 0.5 * tci_out, 2)
            else:
                vhi_out = None
        elif vhi_mode in ("keep_all", "keep_provided_only") and _is_finite_num(r.get("vhi")):
            vhi_out = round(float(r["vhi"]), 2)
        else:
            vhi_out = None

        item = dict(r)
        item["lst"] = round(lst_val, 2)
        item["ndvi"] = round(ndvi_val, 4)
        item["tvdi"] = tvdi_out
        item["vci"] = vci_out
        item["tci"] = tci_out
        item["vhi"] = vhi_out
        out.append(item)

    methods_meta = {
        "spatialUnit": "admin_zonal_mean",
        "tvdi": tvdi_method,
        "vci": vci_method,
        "tci": tci_method,
        "vhi": vhi_method,
        "edgeBasis": (
            "pixel_sandholt"
            if tvdi_method == "sandholt_pixel_zonal"
            else edges["edgeBasis"]
            if tvdi_method == "zonal_trapezoid"
            else "none"
        ),
        "dryEdge": dry_edge,
        "wetEdge": wet_edge,
    }
    return out, methods_meta