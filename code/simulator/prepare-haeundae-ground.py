"""Enrich the relief pack with OSM ground detail and optional ESA WorldCover land cover."""
import argparse
import hashlib
import json
import math
import re
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

from shapely import make_valid
from shapely.geometry import LineString, MultiPolygon, Polygon, box, mapping, shape
from shapely.ops import polygonize, unary_union
from shapely.strtree import STRtree


ROAD_TAGS = ("surface", "footway", "service", "lanes", "width", "sidewalk",
             "sidewalk:left", "sidewalk:right", "sidewalk:both", "tunnel", "bridge", "layer", "indoor")
BLOCK_ROADS = {"primary", "secondary", "tertiary", "residential", "living_street", "unclassified"}


def tags(element):
    return {tag.get("k"): tag.get("v") for tag in element.findall("tag")}


def polygon_parts(geometry):
    if isinstance(geometry, Polygon):
        return [geometry] if geometry.area > 1e-11 else []
    return [p for part in getattr(geometry, "geoms", []) for p in polygon_parts(part)]


def render_geometry(geometry):
    parts = polygon_parts(geometry)
    if not parts:
        return None
    feature = mapping(parts[0] if len(parts) == 1 else MultiPolygon(parts))

    def rounded(items):
        if isinstance(items[0], (int, float)):
            return [round(value, 7) for value in items]
        return [rounded(item) for item in items]

    return {"type": feature["type"], "coordinates": rounded(feature["coordinates"])}


def positive(value):
    match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(?:m)?", value or "")
    return float(match[1]) if match else 0


def ground_kind(t):
    if t.get("location") == "underground" or t.get("tunnel") not in (None, "no"):
        return None
    if t.get("area:highway") in ("traffic_island", "footway", "pedestrian"):
        return "island" if t["area:highway"] == "traffic_island" else "plaza"
    if t.get("highway") == "pedestrian" and t.get("area") == "yes":
        return "plaza"
    if t.get("amenity") == "parking" and t.get("parking") in (None, "surface") and not t.get("building"):
        return "parking"
    if t.get("leisure") in ("pitch", "playground", "park", "garden"):
        return t["leisure"]
    if t.get("natural") in ("wood", "grassland", "scrub"):
        return {"wood": "forest", "grassland": "grass", "scrub": "scrub"}[t["natural"]]
    if t.get("amenity") in ("school", "college", "university"):
        return "campus"
    kind = t.get("landuse")
    return kind if kind in ("residential", "commercial", "retail", "forest", "grass", "meadow", "farmland", "construction") else None


def assemble_relation(relation, lines):
    borders = {"outer": [], "inner": []}
    for member in relation.findall("member"):
        role = member.get("role") or "outer"
        if member.get("type") != "way" or role not in borders:
            continue
        coords = lines.get(member.get("ref"))
        if not coords:
            return None
        borders[role].append(LineString(coords))
    outer = list(polygonize(borders["outer"]))
    if not outer:
        return None
    inner = list(polygonize(borders["inner"]))
    # Incomplete rings cannot be treated as closed, including partially returned holes.
    for role, rings in (("outer", outer), ("inner", inner)):
        if borders[role] and not unary_union(borders[role]).difference(unary_union([p.boundary for p in rings])).is_empty:
            return None
    return unary_union(outer).difference(unary_union(inner))


def worldcover_polygons(tile, bounds):
    import numpy as np
    import rasterio
    from rasterio.features import shapes, sieve
    from rasterio.windows import from_bounds

    with rasterio.open(tile) as src:
        if src.crs.to_epsg() != 4326 or not box(*src.bounds).covers(box(*bounds)):
            raise ValueError("Expected a WorldCover WGS84 tile covering the OSM extract.")
        window = from_bounds(*bounds, src.transform).round_offsets().round_lengths()
        cells = src.read(1, window=window)
        transform = src.window_transform(window)
    # Ignore water and snow. The higher-resolution local shoreline is authoritative.
    # Group tiny isolated patches with their neighbours at this cartographic scale.
    labels = np.zeros(cells.shape, dtype="uint8")
    labels[cells == 50] = 1
    labels[cells == 10] = 2
    labels[np.isin(cells, [20, 30, 40])] = 3
    labels[cells == 60] = 4
    labels = sieve(labels, size=4)
    classes = ("", "cover-built", "cover-tree", "cover-low", "cover-bare")
    groups = {}
    for geo, value in shapes(labels, mask=labels > 0, transform=transform):
        groups.setdefault(classes[int(value)], []).append(shape(geo))
    for kind, parts in sorted(groups.items()):
        yield kind, unary_union(parts).simplify(abs(transform.a) * .48, preserve_topology=True)


def enrich(pack, raw, cover):
    if pack.get("site_id") != "haeundae-hotel" or "groundAreas" in pack:
        raise ValueError("Expected the original Haeundae relief pack.")
    root = ET.fromstring(raw)
    bounds = root.find("bounds")
    area = box(*[float(bounds.get(axis)) for axis in ("minlon", "minlat", "maxlon", "maxlat")])
    coast = pack["coast"]["features"]
    land = unary_union([shape(f["geometry"]) for f in coast if f["properties"]["kind"] == "land"])
    shore = unary_union([shape(f["geometry"]) for f in coast if f["properties"]["kind"] in ("beach", "ocean")])
    urban_land = area.intersection(land).difference(shore)
    nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat"))) for n in root.findall("node")}
    ways = {w.get("id"): w for w in root.findall("way")}
    lines = {i: [nodes[n.get("ref")] for n in w.findall("nd")] for i, w in ways.items()}
    road_edges = set()
    for f in pack["roads"]["features"]:
        p = f["properties"]
        way = ways.get(str(p["osm_id"]))
        if way is None:
            continue
        t = tags(way)
        p.update({k: t[k] for k in ROAD_TAGS if k in t})
        at_grade = t.get("tunnel", "no") == t.get("bridge", "no") == "no" and t.get("layer", "0") == "0"
        if at_grade and (t.get("highway") in BLOCK_ROADS or t.get("service") == "alley"):
            line = lines[way.get("id")]
            road_edges.update(tuple(sorted((a, b))) for a, b in zip(line, line[1:]) if a != b)

    buildings = pack["buildings"]["features"]
    footprints = [make_valid(shape(f["geometry"])) for f in buildings]
    tree = STRtree(footprints)
    features = []

    def add_ground(geometry, kind, **properties):
        g = render_geometry(geometry.intersection(urban_land))
        if g:
            features.append({"type": "Feature", "properties": {"kind": kind, **properties}, "geometry": g})

    # Road-enclosed, built-up blocks are a display approximation, never cadastral parcels.
    # Polygonize only real shared OSM vertices; a bridge crossing creates no planar junction.
    metres2 = 111320 ** 2 * math.cos(math.radians(area.centroid.y))
    for block in polygonize([LineString(e) for e in sorted(road_edges)]):
        if not (300 <= block.area * metres2 <= 90000 and urban_land.covers(block.representative_point())):
            continue
        intersections = [footprints[i].intersection(block) for i in tree.query(block)]
        occupied = unary_union(intersections).area / block.area
        if occupied >= .075:
            add_ground(block, "block-dense" if occupied >= .40 else "block-open")

    members = set()
    for rel in root.findall("relation"):
        t = tags(rel)
        kind = ground_kind(t)
        if not kind or t.get("type") != "multipolygon":
            continue
        g = assemble_relation(rel, lines)
        if g is not None:
            add_ground(g, kind, osm_type="relation", osm_id=int(rel.get("id")))
            members.update((m.get("ref"), kind) for m in rel.findall("member") if m.get("role") in ("outer", ""))

    original_ids = {str(f["properties"]["osm_id"]) for f in buildings}
    for i, way in ways.items():
        t = tags(way)
        kind = ground_kind(t)
        coords = lines[i]
        if len(coords) < 4 or coords[0] != coords[-1]:
            continue
        if not kind and "building:part" not in t and not ("building" in t and i not in original_ids):
            continue
        polygon = make_valid(Polygon(coords))
        if kind and (i, kind) not in members:
            add_ground(polygon, kind, osm_type="way", osm_id=int(i))
        part = t.get("building:part")
        if not part and (not t.get("building") or i in original_ids):
            continue
        g = polygon.intersection(area)
        if g.is_empty or not polygon_parts(g):
            continue
        height, levels = positive(t.get("height")), positive(t.get("building:levels"))
        properties = {"osm_type": "way", "osm_id": int(i), "osm_version": int(way.get("version")),
                      "building": part or t["building"], "height_m": height or None, "levels": levels or None,
                      "height_source": "height" if height else "levels" if levels else "unknown"}
        # The builder publishes the completed height of tower B as 333.1 m. Retain the OSM reading.
        if i == "842313393" and part:
            properties.update(osm_height_m=height, height_m=333.1, height_source="POSCO E&C as-built")
        if part:
            parents = [j for j in tree.query(g) if footprints[j].intersection(g).area >= .98 * g.area]
            if not parents or not (height or levels):
                continue
            parent = min(parents, key=lambda j: footprints[j].area)
            p = buildings[parent]["properties"]
            podium = p.get("height_m") or (p.get("levels") or 2) * 3
            if (height or levels * 3) <= podium:
                continue
            properties.update(part_parent=p["osm_id"], podium_m=podium)
            g = g.intersection(footprints[parent])
        geometry = render_geometry(g)
        if geometry:
            buildings.append({"type": "Feature", "properties": properties, "geometry": geometry})

    if cover:
        for kind, geometry in worldcover_polygons(cover, area.bounds):
            add_ground(geometry, kind)
        with cover.open("rb") as file:
            raster_sha = hashlib.file_digest(file, "sha256").hexdigest()
        pack["attribution"]["land_cover"] = {
            "author": "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium",
            "license": "CC BY 4.0", "terms": "https://creativecommons.org/licenses/by/4.0/",
            "source": "https://doi.org/10.5281/zenodo.7254221", "source_sha256": raster_sha,
            "derived": "2021 v200 N33E129 10 m classification, cropped, grouped and generalized for display."
        }
    pack["attribution"]["tower_reference"] = {
        "source": "https://www.poscoenc.com/en/business_areas/project.aspx?brpt=228",
        "derived": "Published project heights and facade appearance. Images not included."
    }
    pack["groundAreas"] = {"type": "FeatureCollection", "features": features}
    pack["attribution"]["ground_detail"] = {
        "author": "© OpenStreetMap contributors", "license": "ODbL 1.0",
        "source": "https://api.openstreetmap.org/api/0.6/map?bbox=" + ",".join(bounds.get(k) for k in ("minlon", "minlat", "maxlon", "maxlat")),
        "source_sha256": hashlib.sha256(raw).hexdigest(),
        "derived": "Ground cover, mapped building parts and street attributes. Road-enclosed block finishes are schematic."
    }
    return pack


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("base", "osm", "destination"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("--worldcover", type=Path, help="Optional ESA 2021 v200 N33E129 Map GeoTIFF (requires rasterio).")
    args = parser.parse_args()
    result = enrich(json.loads(args.base.read_text(encoding="utf-8")), args.osm.read_bytes(), args.worldcover)
    data = (json.dumps(result, separators=(",", ":"), ensure_ascii=False, allow_nan=False) + "\n").encode()
    if args.destination.exists():
        if args.destination.read_bytes() != data:
            parser.error("Destination already exists with different contents.")
    else:
        with args.destination.open("xb") as file:
            file.write(data)
    print(hashlib.sha256(data).hexdigest(), len(data), Counter(f["properties"]["kind"] for f in result["groundAreas"]["features"]))
