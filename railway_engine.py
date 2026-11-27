"""Geospatial engine for railway 5km buffer overlap analysis and train metadata."""

from __future__ import annotations

import random
from typing import Any

import numpy as np
from pyproj import Transformer
from shapely import transform
from shapely.geometry import LineString, mapping
from shapely.ops import unary_union

CENTER: list[float] = [36.5, 127.8]
DEFAULT_BUFFER_DISTANCE: int = 5000  # 철도 기준 반경 5km

# 국내 철도 더미 데이터 (좌표 형식: [위도, 경도])
RAILWAYS: dict[str, list[list[float]]] = {
    "경부선": [
        [37.5547, 126.9707],  # 서울
        [37.4563, 126.7052],  # 인천 방향 경유 예시
        [36.3504, 127.3845],  # 대전
        [35.8714, 128.6014],  # 대구
        [35.1796, 129.0756],  # 부산
    ],
    "호남선": [
        [37.5547, 126.9707],  # 서울
        [36.3504, 127.3845],  # 대전
        [35.1595, 126.8526],  # 광주
        [34.8118, 126.3922],  # 목포
    ],
    "강릉선": [
        [37.5547, 126.9707],  # 서울
        [37.3422, 127.9202],  # 원주
        [37.7519, 128.8761],  # 강릉
    ],
    "전라선": [
        [36.3504, 127.3845],  # 대전
        [35.8242, 127.1480],  # 전주
        [35.0158, 126.7108],  # 순천
        [34.7604, 127.6622],  # 여수
    ],
}

RAILWAY_STATIONS: dict[str, list[str]] = {
    "경부선": ["서울", "인천 경유", "대전", "대구", "부산"],
    "호남선": ["서울", "대전", "광주", "목포"],
    "강릉선": ["서울", "원주", "강릉"],
    "전라선": ["대전", "전주", "순천", "여수"],
}

RAIL_COLORS: dict[str, str] = {
    "경부선": "#1f2937",
    "호남선": "#f97316",
    "강릉선": "#16a34a",
    "전라선": "#9333ea",
}

TRAINS: list[dict[str, str]] = [
    {"name": "KTX-101", "railway": "경부선"},
    {"name": "KTX-102", "railway": "경부선"},
    {"name": "KTX-201", "railway": "호남선"},
    {"name": "KTX-301", "railway": "강릉선"},
    {"name": "KTX-401", "railway": "전라선"},
]

# WGS84(위경도) <-> EPSG:5179(미터 단위) 좌표계 변환기
_TO_METER = Transformer.from_crs("EPSG:4326", "EPSG:5179", always_xy=True).transform
_TO_WGS84 = Transformer.from_crs("EPSG:5179", "EPSG:4326", always_xy=True).transform


def _transform_to_meter(geom: Any) -> Any:
    return transform(geom, lambda coords: np.column_stack(_TO_METER(coords[:, 0], coords[:, 1])))


def _transform_to_wgs84(geom: Any) -> Any:
    return transform(geom, lambda coords: np.column_stack(_TO_WGS84(coords[:, 0], coords[:, 1])))


def _empty_feature_collection() -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": []}


def _geom_to_geojson(geom: Any, layer_name: str) -> dict[str, Any]:
    if geom.is_empty:
        return _empty_feature_collection()
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"name": layer_name},
                "geometry": mapping(geom),
            }
        ],
    }


def build_railway_payload(buffer_distance: int = DEFAULT_BUFFER_DISTANCE) -> dict[str, Any]:
    """Compute railway buffers, overlap/non-overlap GeoJSONs, stats, and initial trains."""
    clamped_buffer = max(500, min(int(buffer_distance), 30000))

    rail_buffers = {}
    railway_items = []
    all_coords: list[list[float]] = []

    for name, coords in RAILWAYS.items():
        all_coords.extend(coords)
        line = LineString([(lon, lat) for lat, lon in coords])
        line_meter = _transform_to_meter(line)
        rail_buffers[name] = line_meter.buffer(clamped_buffer)

        railway_items.append(
            {
                "name": name,
                "coords": coords,
                "stations": RAILWAY_STATIONS[name],
                "color": RAIL_COLORS[name],
                "length_km": round(line_meter.length / 1000.0, 2),
            }
        )

    buffers = list(rail_buffers.values())
    total_area = unary_union(buffers)

    overlap_list = []
    for i in range(len(buffers)):
        for j in range(i + 1, len(buffers)):
            intersection = buffers[i].intersection(buffers[j])
            if not intersection.is_empty:
                overlap_list.append(intersection)

    if overlap_list:
        overlap_area = unary_union(overlap_list).intersection(total_area)
    else:
        overlap_area = total_area.difference(total_area)

    non_overlap_area = total_area.difference(overlap_area)

    overlap_wgs84 = _transform_to_wgs84(overlap_area) if not overlap_area.is_empty else overlap_area
    non_overlap_wgs84 = (
        _transform_to_wgs84(non_overlap_area) if not non_overlap_area.is_empty else non_overlap_area
    )

    train_data = []
    for idx, train in enumerate(TRAINS):
        # Distribute initial positions evenly with slight jitter so trains don't stack
        base_pos = (idx + 0.5) / len(TRAINS)
        initial_pos = max(0.05, min(0.95, base_pos + random.uniform(-0.12, 0.12)))
        train_data.append(
            {
                "name": train["name"],
                "railway": train["railway"],
                "color": RAIL_COLORS[train["railway"]],
                "route": RAILWAYS[train["railway"]],
                "stations": RAILWAY_STATIONS[train["railway"]],
                "initial_position": initial_pos,
                "direction": random.choice([-1, 1]),
                "speed": round(random.uniform(120, 240), 1),
            }
        )

    lats = [c[0] for c in all_coords]
    lons = [c[1] for c in all_coords]

    total_km2 = total_area.area / 1_000_000.0
    overlap_km2 = overlap_area.area / 1_000_000.0
    non_overlap_km2 = non_overlap_area.area / 1_000_000.0

    return {
        "config": {
            "center": CENTER,
            "buffer_distance": clamped_buffer,
            "bounds": [[min(lats), min(lons)], [max(lats), max(lons)]],
        },
        "railways": railway_items,
        "non_overlap_geojson": _geom_to_geojson(non_overlap_wgs84, "비중첩 5km 영역"),
        "overlap_geojson": _geom_to_geojson(overlap_wgs84, "중첩 5km 영역"),
        "stats": {
            "total_area_km2": round(total_km2, 1),
            "overlap_area_km2": round(overlap_km2, 1),
            "non_overlap_area_km2": round(non_overlap_km2, 1),
            "overlap_ratio": round((overlap_km2 / total_km2 * 100.0) if total_km2 > 0 else 0.0, 1),
            "railway_count": len(railway_items),
            "train_count": len(train_data),
        },
        "trains": train_data,
    }
