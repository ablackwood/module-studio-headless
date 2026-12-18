"""Local STEP assembly references and unmodified, on-demand CAD tessellation."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import sys

RESULT_PREFIX = "MODULE_STUDIO_CAD_RESULT "
MM_TO_M = 0.001
MAX_PARTS = 20000
MAX_DEPTH = 64
MAX_TRIANGLES = 500000


class CadError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def load_kernel():
    try:
        import OCP
    except ModuleNotFoundError as error:
        if error.name != "OCP":
            raise
        raise CadError(
            "CAD_DEPENDENCY_MISSING",
            "Open Cascade is not installed in this Python. Run python -m pip install "
            "-r scripts\\cad\\requirements.txt, or set MODULE_STUDIO_CAD_PYTHON.",
        ) from error
    return OCP


def write_json(path, value):
    path.write_text(json.dumps(value, allow_nan=False, separators=(",", ":")), encoding="utf-8")


def label_name(label):
    from OCP.TDataStd import TDataStd_Name
    attribute = TDataStd_Name()
    if label.FindAttribute(TDataStd_Name.GetID_s(), attribute):
        return str(attribute.Get().ToExtString())
    return None


def label_entry(label):
    from OCP.TCollection import TCollection_AsciiString
    from OCP.TDF import TDF_Tool
    entry = TCollection_AsciiString()
    TDF_Tool.Entry_s(label, entry)
    return entry.ToCString()


def bounds(shape):
    from OCP.Bnd import Bnd_Box
    from OCP.BRepBndLib import BRepBndLib
    if shape.IsNull():
        return None
    box = Bnd_Box()
    BRepBndLib.Add_s(shape, box, True)
    if box.IsVoid():
        return None
    values = [value * MM_TO_M for value in (*box.CornerMin().Coord(), *box.CornerMax().Coord())]
    low, high = values[:3], values[3:]
    return {
        "min": low, "max": high,
        "size": [high[i] - low[i] for i in range(3)],
        "center": [(low[i] + high[i]) / 2 for i in range(3)],
    }


def transform_m(location):
    transform = location.Transformation()
    return [
        transform.Value(row, column) * (MM_TO_M if column == 4 else 1)
        for row in range(1, 4) for column in range(1, 5)
    ] + [0, 0, 0, 1]


def point_m(point):
    return [value * MM_TO_M for value in point.Coord()]


def color_for_label(label):
    from OCP.Quantity import Quantity_ColorRGBA, Quantity_TOC_sRGB
    from OCP.XCAFDoc import XCAFDoc_ColorTool, XCAFDoc_ColorSurf, XCAFDoc_ColorGen
    for kind in (XCAFDoc_ColorSurf, XCAFDoc_ColorGen):
        color = Quantity_ColorRGBA()
        if XCAFDoc_ColorTool.GetColor_s(label, kind, color):
            return list(color.GetRGB().Values(Quantity_TOC_sRGB)) + [color.Alpha()]
    return None


def face_color(color_tool, face):
    from OCP.Quantity import Quantity_ColorRGBA, Quantity_TOC_sRGB
    from OCP.XCAFDoc import XCAFDoc_ColorSurf, XCAFDoc_ColorGen
    for kind in (XCAFDoc_ColorSurf, XCAFDoc_ColorGen):
        color = Quantity_ColorRGBA()
        if color_tool.GetColor(face, kind, color):
            return list(color.GetRGB().Values(Quantity_TOC_sRGB)) + [color.Alpha()]
    return None


def faces_of(shape):
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopAbs import TopAbs_FACE
    from OCP.TopoDS import TopoDS
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    while explorer.More():
        yield TopoDS.Face(explorer.Current())
        explorer.Next()


def count_shapes(shape, kind):
    from OCP.TopExp import TopExp_Explorer
    explorer = TopExp_Explorer(shape, kind)
    count = 0
    while explorer.More():
        count += 1
        explorer.Next()
    return count


def count_unique_edges(shape):
    from OCP.TopAbs import TopAbs_EDGE
    from OCP.TopExp import TopExp
    from OCP.collections import IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher
    edges = IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher()
    TopExp.MapShapes_s(shape, TopAbs_EDGE, edges)
    return edges.Extent()


def surface_feature(face, index, color):
    from OCP.BRep import BRep_Tool
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    feature = {
        "faceId": f"face-{index}",
        "orientation": face.Orientation().name.removeprefix("TopAbs_").lower(),
        "colorRgba": color,
    }
    if BRep_Tool.Surface_s(face) is None:
        feature.update({"surfaceType": "tessellated", "areaM2": None})
        return feature
    surface = BRepAdaptor_Surface(face, True)
    kind = surface.GetType().name.removeprefix("GeomAbs_").lower()
    feature.update({"surfaceType": kind, "areaM2": None})
    if kind == "plane":
        plane = surface.Plane()
        feature.update({"originM": point_m(plane.Location()), "normal": list(plane.Axis().Direction().Coord())})
    elif kind == "cylinder":
        cylinder = surface.Cylinder()
        feature.update({
            "originM": point_m(cylinder.Location()), "axis": list(cylinder.Axis().Direction().Coord()),
            "radiusM": cylinder.Radius() * MM_TO_M,
            "axialRangeM": [surface.FirstVParameter() * MM_TO_M, surface.LastVParameter() * MM_TO_M]
            if math.isfinite(surface.FirstVParameter()) and math.isfinite(surface.LastVParameter()) else None,
        })
    elif kind == "cone":
        cone = surface.Cone()
        feature.update({
            "originM": point_m(cone.Location()), "axis": list(cone.Axis().Direction().Coord()),
            "referenceRadiusM": cone.RefRadius() * MM_TO_M, "semiAngleRadians": cone.SemiAngle(),
            "apexM": point_m(cone.Apex()),
        })
    elif kind == "sphere":
        sphere = surface.Sphere()
        feature.update({"originM": point_m(sphere.Location()), "radiusM": sphere.Radius() * MM_TO_M})
    elif kind == "torus":
        torus = surface.Torus()
        feature.update({
            "originM": point_m(torus.Location()), "axis": list(torus.Axis().Direction().Coord()),
            "majorRadiusM": torus.MajorRadius() * MM_TO_M, "minorRadiusM": torus.MinorRadius() * MM_TO_M,
        })
    return feature


def definition_metadata(shape, color_tool):
    from OCP.BRep import BRep_Tool
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.TopAbs import TopAbs_SOLID
    types = Counter()
    colors = []
    for face in faces_of(shape):
        kind = ("tessellated" if BRep_Tool.Surface_s(face) is None
                else BRepAdaptor_Surface(face, True).GetType().name.removeprefix("GeomAbs_").lower())
        types[kind] += 1
        colors.append(face_color(color_tool, face))
    solid_count = count_shapes(shape, TopAbs_SOLID)
    face_count = sum(types.values())
    analytic_faces = face_count - types.get("tessellated", 0)
    geometry_kind = (
        "none" if not face_count else "brep" if analytic_faces == face_count
        else "mixed" if analytic_faces else "tessellated"
    )
    return {
        "faceCount": face_count, "solidCount": solid_count,
        "edgeCount": count_unique_edges(shape), "geometryKind": geometry_kind,
        "validBRep": None, "volumeM3": None, "surfaceTypes": dict(types), "faceColors": colors,
    }


def transfer_diagnostics(reader):
    checks = reader.Reader().WS().TransferReader().TransientProcess().CheckList(False)
    warnings, failures = [], []
    checks.Start()
    while checks.More():
        check = checks.Value()
        entity = checks.Number()
        failures.extend(check.CFail(index) for index in range(1, check.NbFails() + 1))
        warnings.extend({
            "code": "STEP_TRANSFER_WARNING", "detail": f"STEP entity #{entity}: {check.CWarning(index)}"
        } for index in range(1, check.NbWarnings() + 1))
        checks.Next()
    if failures:
        raise CadError("CAD_TRANSFER_INCOMPLETE", "STEP transfer reported failures: " + "; ".join(failures[:10]))
    return warnings


def analyze_step(input_path, output_dir):
    from OCP.BRepTools import BRepTools
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPCAFControl import STEPCAFControl_Reader
    from OCP.TCollection import TCollection_ExtendedString
    from OCP.TDocStd import TDocStd_Document
    from OCP.TDF import TDF_Label
    from OCP.TopLoc import TopLoc_Location
    from OCP.XCAFDoc import XCAFDoc_DocumentTool, XCAFDoc_ShapeTool
    from OCP.collections import Sequence_TDF_Label, Sequence_TCollection_AsciiString
    reader = STEPCAFControl_Reader()
    reader.SetNameMode(True)
    reader.SetColorMode(True)
    if reader.ReadFile(str(input_path)) != IFSelect_RetDone:
        raise CadError("CAD_READ_FAILED", f"Open Cascade could not read the STEP file: {input_path}")
    length_units, angle_units, solid_angle_units = (
        Sequence_TCollection_AsciiString(), Sequence_TCollection_AsciiString(), Sequence_TCollection_AsciiString()
    )
    reader.Reader().FileUnits(length_units, angle_units, solid_angle_units)
    # Set after ReadFile: OCCT only accepts the target unit once it has a model.
    reader.Reader().SetSystemLengthUnit(1.0)
    document = TDocStd_Document(TCollection_ExtendedString("module-studio-cad"))
    if not reader.Transfer(document):
        raise CadError("CAD_TRANSFER_FAILED", "Open Cascade could not transfer the STEP document.")
    warnings = transfer_diagnostics(reader)
    if reader.ExternFiles().Size():
        raise CadError("CAD_EXTERNAL_REFERENCES", "Multi-file STEP assemblies are not supported. Export a single, self-contained STEP file.")
    shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(document.Main())
    color_tool = XCAFDoc_DocumentTool.ColorTool_s(document.Main())
    roots = Sequence_TDF_Label()
    shape_tool.GetFreeShapes(roots)
    if not roots.Length():
        raise CadError("CAD_NO_GEOMETRY", "The STEP document contains no readable shape roots.")
    output_dir.mkdir(parents=True, exist_ok=True)
    parts, definitions, definition_ids, root_ids = [], [], {}, []

    def visit(label, parent_id, parent_location, ancestry, inherited_color=None):
        if len(ancestry) >= MAX_DEPTH or len(parts) >= MAX_PARTS:
            raise CadError("CAD_ASSEMBLY_LIMIT", f"CAD analysis supports at most {MAX_PARTS} occurrences and {MAX_DEPTH} levels.")
        reference = TDF_Label()
        is_reference = XCAFDoc_ShapeTool.GetReferredShape_s(label, reference)
        definition_label = reference if is_reference else label
        entry = label_entry(definition_label)
        if entry in ancestry:
            raise CadError("CAD_ASSEMBLY_CYCLE", "The CAD document contains a cyclic assembly reference.")
        located_shape = XCAFDoc_ShapeTool.GetShape_s(label)
        if located_shape.IsNull():
            raise CadError("CAD_MISSING_PART", f"No geometry is available for CAD label {label_entry(label)}.")
        location = parent_location.Multiplied(located_shape.Location())
        shape = located_shape.Located(TopLoc_Location())
        children = Sequence_TDF_Label()
        XCAFDoc_ShapeTool.GetComponents_s(definition_label, children)
        color = color_for_label(label)
        color_origin = "occurrence"
        if color is None:
            color, color_origin = color_for_label(definition_label), "definition"
        if color is None:
            color, color_origin = inherited_color, "inherited" if inherited_color else "not-provided"
        part_id = f"part-{len(parts) + 1}"
        part = {
            "id": part_id, "parentId": parent_id,
            "name": label_name(label) or label_name(definition_label),
            "sourceLabel": label_entry(label), "definitionLabel": entry,
            "kind": "assembly" if children.Length() else "part", "childIds": [],
            "transformM": transform_m(location), "boundsLocalM": bounds(shape),
            "boundsAssemblyM": bounds(shape.Moved(location)),
            "boundsMethod": "occt-conservative-aabb",
            "colorRgba": color, "colorOrigin": color_origin, "definitionId": None,
        }
        parts.append(part)
        if children.Length():
            for index in range(1, children.Length() + 1):
                part["childIds"].append(visit(children.Value(index), part_id, location, ancestry + [entry], color))
        else:
            if entry not in definition_ids:
                definition_id = f"definition-{len(definitions) + 1}"
                details = definition_metadata(shape, color_tool)
                shape_file, details_file = f"{definition_id}.brep", f"{definition_id}.json"
                if not BRepTools.Write_s(shape, str(output_dir / shape_file)):
                    raise CadError("CAD_CACHE_FAILED", f"Could not cache geometry for {part['name'] or part_id}.")
                write_json(output_dir / details_file, details)
                definitions.append({
                    "id": definition_id, "shapeFile": shape_file, "detailsFile": details_file,
                    **{key: value for key, value in details.items() if key != "faceColors"},
                })
                definition_ids[entry] = definition_id
                if not details["faceCount"]:
                    warnings.append({"code": "NO_FACE_GEOMETRY", "partId": part_id, "detail": "This occurrence has no face geometry; it may contain only curves or points."})
            part["definitionId"] = definition_ids[entry]
        return part_id

    for index in range(1, roots.Length() + 1):
        root_ids.append(visit(roots.Value(index), None, TopLoc_Location(), []))
    definitions_by_id = {definition["id"]: definition for definition in definitions}
    leaf_parts = [part for part in parts if part["kind"] == "part"]
    all_bounds = [part["boundsAssemblyM"] for part in parts if part["parentId"] is None and part["boundsAssemblyM"]]
    model_bounds = None
    if all_bounds:
        low = [min(box["min"][axis] for box in all_bounds) for axis in range(3)]
        high = [max(box["max"][axis] for box in all_bounds) for axis in range(3)]
        model_bounds = {
            "min": low, "max": high, "size": [high[i] - low[i] for i in range(3)],
            "center": [(low[i] + high[i]) / 2 for i in range(3)],
        }
    report = {
        "schemaVersion": 1, "units": "meter", "boundsMethod": "occt-conservative-aabb",
        "sourceLengthUnits": [length_units.Value(index).ToCString() for index in range(1, length_units.Length() + 1)],
        "rootIds": root_ids, "boundsM": model_bounds, "parts": parts, "definitions": definitions,
        "counts": {
            "occurrences": len(parts), "leafParts": len(leaf_parts),
            "assemblies": len(parts) - len(leaf_parts), "uniquePartDefinitions": len(definitions),
            "solids": sum(definitions_by_id[part["definitionId"]]["solidCount"] for part in leaf_parts),
            "faces": sum(definitions_by_id[part["definitionId"]]["faceCount"] for part in leaf_parts),
        },
        "warnings": warnings,
    }
    write_json(output_dir / "analysis.json", report)
    return {"reportFile": "analysis.json"}


def read_cached_shape(path):
    from OCP.BRep import BRep_Builder
    from OCP.BRepTools import BRepTools
    from OCP.TopoDS import TopoDS_Shape
    shape = TopoDS_Shape()
    if not BRepTools.Read_s(shape, str(path), BRep_Builder()) or shape.IsNull():
        raise CadError("CAD_CACHE_INVALID", "The cached CAD part cannot be read.")
    return shape


def inspect_part(shape_path, details_path):
    details = json.loads(details_path.read_text(encoding="utf-8"))
    colors = details["faceColors"]
    shape = read_cached_shape(shape_path)
    features = [surface_feature(face, index, colors[index]) for index, face in enumerate(faces_of(shape))]
    if len(features) != details["faceCount"]:
        raise CadError("CAD_CACHE_INVALID", "The cached part face count does not match its source metadata.")
    details["features"] = features
    write_json(details_path, details)
    return {"featureCount": len(features)}


def tessellate(shape_path, output_path, linear_deflection_mm, angular_deflection_radians):
    from OCP.BRep import BRep_Builder, BRep_Tool
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.TopAbs import TopAbs_REVERSED
    from OCP.TopLoc import TopLoc_Location
    from OCP.TopoDS import TopoDS_Compound
    shape = read_cached_shape(shape_path)
    faces = list(faces_of(shape))
    analytic_faces = [face for face in faces if BRep_Tool.Surface_s(face) is not None]
    if analytic_faces:
        mesh_shape = shape
        if len(analytic_faces) != len(faces):
            mesh_shape = TopoDS_Compound()
            builder = BRep_Builder()
            builder.MakeCompound(mesh_shape)
            for face in analytic_faces:
                builder.Add(mesh_shape, face)
        mesher = BRepMesh_IncrementalMesh(mesh_shape, linear_deflection_mm, False, angular_deflection_radians, True)
        mesher.Perform()
        if not mesher.IsDone():
            raise CadError("CAD_MESH_FAILED", "Open Cascade could not tessellate this CAD part.")
    vertices, triangles, triangle_face_ids, missing_faces = [], [], [], []
    for face_index, face in enumerate(faces):
        location = TopLoc_Location()
        triangulation = BRep_Tool.Triangulation_s(face, location)
        if triangulation is None or not triangulation.NbTriangles():
            missing_faces.append(f"face-{face_index}")
            continue
        if len(triangles) + triangulation.NbTriangles() > MAX_TRIANGLES:
            raise CadError("CAD_MESH_LIMIT", f"The part exceeds {MAX_TRIANGLES} triangles. Request a larger linearDeflectionMm; no geometry was silently simplified.")
        start = len(vertices)
        transform = location.Transformation()
        vertices.extend([
            point_m(triangulation.Node(index).Transformed(transform))
            for index in range(1, triangulation.NbNodes() + 1)
        ])
        for index in range(1, triangulation.NbTriangles() + 1):
            nodes = [start + value - 1 for value in triangulation.Triangle(index).Get()]
            if face.Orientation() == TopAbs_REVERSED:
                nodes[1], nodes[2] = nodes[2], nodes[1]
            triangles.append(nodes)
            triangle_face_ids.append(f"face-{face_index}")
    if missing_faces:
        raise CadError("CAD_MESH_INCOMPLETE", f"{len(missing_faces)} faces did not tessellate; no partial mesh is returned.")
    if not triangles:
        raise CadError("CAD_NO_MESH", "This CAD part has no tessellatable face geometry.")
    mesh = {
        "units": "meter", "space": "part", "vertices": vertices, "triangles": triangles,
        "triangleFaceIds": triangle_face_ids,
        "linearDeflectionMm": linear_deflection_mm, "angularDeflectionRadians": angular_deflection_radians,
    }
    write_json(output_path, mesh)
    return {"vertexCount": len(vertices), "triangleCount": len(triangles)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("support", "analyze", "details", "mesh"))
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--linear-deflection-mm", type=float, default=0.5)
    parser.add_argument("--angular-deflection-radians", type=float, default=0.35)
    args = parser.parse_args()
    load_kernel()
    if args.mode == "support":
        from importlib.metadata import version
        return {"pythonVersion": sys.version.split()[0], "ocpVersion": version("cadquery-ocp")}
    if args.input is None or args.output is None:
        raise CadError("CAD_INVALID_ARGUMENTS", "Input and output paths are required.")
    if args.mode == "analyze":
        return analyze_step(args.input, args.output)
    if args.mode == "details":
        return inspect_part(args.input, args.output)
    if not (math.isfinite(args.linear_deflection_mm) and 0.01 <= args.linear_deflection_mm <= 100):
        raise CadError("CAD_INVALID_ARGUMENTS", "Linear deflection must be 0.01 to 100 millimeters.")
    if not (math.isfinite(args.angular_deflection_radians) and 0.05 <= args.angular_deflection_radians <= 1.5):
        raise CadError("CAD_INVALID_ARGUMENTS", "Angular deflection must be 0.05 to 1.5 radians.")
    return tessellate(args.input, args.output, args.linear_deflection_mm, args.angular_deflection_radians)


if __name__ == "__main__":
    try:
        result = {"ok": True, "result": main()}
    except (CadError, OSError) as error:
        result = {"ok": False, "code": error.code if isinstance(error, CadError) else "CAD_IO_FAILED", "error": str(error)}
        print(RESULT_PREFIX + json.dumps(result, allow_nan=False), flush=True)
        sys.exit(1)
    print(RESULT_PREFIX + json.dumps(result, allow_nan=False), flush=True)
