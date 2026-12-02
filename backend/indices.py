import math
import re
import unicodedata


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


def classify_index_value(key: str, value: float) -> str:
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


def fit_tvdi_edges(points: list[dict]) -> dict:
    land_points = [p for p in points if 0.05 <= p["ndvi"] <= 0.85]
    active_points = land_points if len(land_points) >= 6 else points

    if len(active_points) < 6:
        return {
            "dryEdge": {"slope": -12.5, "intercept": 40.5},
            "wetEdge": {"slope": -1.8, "intercept": 25.2},
        }

    bin_count = min(10, max(5, len(active_points) // 6))
    min_ndvi = min(p["ndvi"] for p in active_points)
    max_ndvi = max(p["ndvi"] for p in active_points)
    step = max((max_ndvi - min_ndvi) / bin_count, 0.02)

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
            "dryEdge": {"slope": -12.5, "intercept": 40.5},
            "wetEdge": {"slope": -1.8, "intercept": 25.2},
        }

    dry_reg = fit_linear_regression(dry_x, dry_y)
    wet_reg = fit_linear_regression(wet_x, wet_y)
    return {
        "dryEdge": {
            "slope": round(dry_reg["slope"], 4),
            "intercept": round(dry_reg["intercept"], 4),
        },
        "wetEdge": {
            "slope": round(wet_reg["slope"], 4),
            "intercept": round(wet_reg["intercept"], 4),
        },
    }


def compute_derived_environmental_indices(
    raw_records: list[dict], force_tvdi: bool = False
) -> list[dict]:
    if not raw_records:
        return []

    edges = fit_tvdi_edges([{"ndvi": r["ndvi"], "lst": r["lst"]} for r in raw_records])
    dry_edge = edges["dryEdge"]
    wet_edge = edges["wetEdge"]

    extremes: dict[str, dict[str, float]] = {}
    for r in raw_records:
        did = r["districtId"]
        cur = extremes.get(did)
        if cur is None:
            extremes[did] = {
                "ndviMin": r["ndvi"],
                "ndviMax": r["ndvi"],
                "lstMin": r["lst"],
                "lstMax": r["lst"],
            }
        else:
            cur["ndviMin"] = min(cur["ndviMin"], r["ndvi"])
            cur["ndviMax"] = max(cur["ndviMax"], r["ndvi"])
            cur["lstMin"] = min(cur["lstMin"], r["lst"])
            cur["lstMax"] = max(cur["lstMax"], r["lst"])

    out: list[dict] = []
    for r in raw_records:
        ext = extremes[r["districtId"]]
        lst_max_edge = dry_edge["intercept"] + dry_edge["slope"] * r["ndvi"]
        lst_min_edge = wet_edge["intercept"] + wet_edge["slope"] * r["ndvi"]
        edge_span = max(lst_max_edge - lst_min_edge, 0.5)

        computed_tvdi = min(1.0, max(0.0, (r["lst"] - lst_min_edge) / edge_span))
        ndvi_span = max(ext["ndviMax"] - ext["ndviMin"], 0.02)
        lst_span = max(ext["lstMax"] - ext["lstMin"], 0.5)

        computed_vci = min(100.0, max(0.0, 100.0 * (r["ndvi"] - ext["ndviMin"]) / ndvi_span))
        computed_tci = min(100.0, max(0.0, 100.0 * (ext["lstMax"] - r["lst"]) / lst_span))
        computed_vhi = 0.5 * computed_vci + 0.5 * computed_tci

        item = dict(r)
        item["lst"] = round(float(r["lst"]), 2)
        item["ndvi"] = round(float(r["ndvi"]), 4)
        tvdi_val = computed_tvdi if (force_tvdi or r.get("tvdi") is None) else r.get("tvdi")
        item["tvdi"] = round(float(tvdi_val), 4)
        item["vci"] = round(float(r.get("vci") if r.get("vci") is not None else computed_vci), 2)
        item["tci"] = round(float(r.get("tci") if r.get("tci") is not None else computed_tci), 2)
        item["vhi"] = round(float(r.get("vhi") if r.get("vhi") is not None else computed_vhi), 2)
        out.append(item)
    return out
