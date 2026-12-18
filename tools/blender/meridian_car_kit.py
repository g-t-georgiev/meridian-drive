# Meridian Drive car kit for Blender (4.2 or later): docs/car-asset-kit.md.
#
# Install: Edit > Preferences > Add-ons > Install from Disk, pick this file, tick it. A
# "Meridian" tab appears in the 3D view's sidebar (N), with three buttons:
#
# - Make LOD collections: copies the car in the `lod0` collection into `lod1`, `lod2` and
#   `lod3`, naming the copies `<name>.lod1` … (Blender keeps names unique in a file),
#   to simplify for the lower levels.
# - Check: checks each lodN collection against the asset contract's names and transforms (the
#   full check, against the spec, is `bun run car-check` on the exported files).
# - Export LODs (with the Credit set: author and licence): writes `<id>_lod0.glb` … `<id>_lod3.glb` to the folder
#   set in the panel, one per collection, with the `.lodN` suffixes taken off the names and
#   the export settings the contract asks for. Then it prints the car-check command.
#
# Start a new car from its template: `bun run car-template --spec <car.json> --out t.glb`,
# then File > Import > glTF 2.0 into a collection named `lod0`.

bl_info = {
    "name": "Meridian Drive car kit",
    "author": "Meridian Drive",
    "version": (0, 1, 0),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar > Meridian",
    "description": "Makes LOD collections, checks names and transforms, exports a car's .glb set",
    "category": "Import-Export",
}

import os
import re

ROOT = "chassis"
BODY = "body"
LIGHTS = ("light_head_L", "light_head_R", "light_tail_L", "light_tail_R")
ROLES = ("paint", "glass", "tyre", "rim", "light_head", "light_tail", "trim", "chrome")
LODS = (0, 1, 2, 3)
SUFFIX = re.compile(r"\.lod[0-9]$")


def base_name(name):
    """A copy's name without its `.lodN` suffix (and without Blender's `.001` numbering)."""
    name = SUFFIX.sub("", name)
    return re.sub(r"\.[0-9]{3}$", "", name)


def to_blender(position):
    """A point in the spec's frame (Y up, +Z forward) in Blender's (Z up, -Y forward)."""
    x, y, z = position
    return (x, -z, y)


def material_role(name):
    for role in ROLES:
        if name == role or name.startswith(role + "_"):
            return role
    return None


def check_objects(objects):
    """Contract problems of one level's objects, as (level, message): names and transforms."""
    problems = []
    by_name = {}
    for obj in objects:
        by_name.setdefault(base_name(obj.name), []).append(obj)
    for name, objs in by_name.items():
        if len(objs) > 1:
            problems.append(("ERROR", f'two objects would export as "{name}"'))
    roots = [o for o in objects if o.parent is None or o.parent not in objects]
    if len(roots) != 1 or base_name(roots[0].name) != ROOT:
        found = ", ".join(sorted(base_name(o.name) for o in roots)) or "none"
        problems.append(("ERROR", f'one root object named "{ROOT}" is needed (found {found})'))
    for root in roots:
        if base_name(root.name) == ROOT and not _is_identity(root, check_location=True):
            problems.append(("ERROR", f'"{ROOT}" must be at the origin with no rotation or scale (apply them)'))
    if BODY not in by_name:
        problems.append(("ERROR", f'no "{BODY}" object'))
    wheels = [n for n in by_name if n.startswith("wheel_")]
    if not wheels:
        problems.append(("ERROR", "no wheel_ objects (wheel_FL, wheel_FR, wheel_RL, wheel_RR)"))
    for name in wheels:
        obj = by_name[name][0]
        if obj.parent is None or base_name(obj.parent.name) != ROOT:
            problems.append(("ERROR", f'"{name}" must be a child of "{ROOT}"'))
        if not _is_identity(obj, check_location=False):
            problems.append(("ERROR", f'"{name}" has rotation or scale: apply them (Ctrl+A), keep its location'))
        if not any(c for c in obj.children):
            problems.append(("ERROR", f'"{name}" has nothing under it: parent its tyre and rim to it'))
    for name in by_name:
        if name.startswith("light_") and name not in LIGHTS:
            problems.append(("WARNING", f'"{name}" is not a lamp the game knows ({", ".join(LIGHTS)})'))
    materials = set()
    for obj in objects:
        for slot in getattr(obj, "material_slots", []):
            if slot.material:
                materials.add(slot.material.name)
    if "paint" not in materials:
        problems.append(("WARNING", 'no "paint" material: the game cannot recolour the car'))
    for name in sorted(materials):
        if not material_role(base_name(name)):
            problems.append(("WARNING", f'material "{name}" has no role ({", ".join(ROLES)})'))
    return problems


def _is_identity(obj, check_location):
    loc, rot, scale = obj.matrix_basis.decompose()
    if check_location and loc.length > 1e-4:
        return False
    if abs(abs(rot.w) - 1) > 1e-5:
        return False
    return all(abs(s - 1) < 1e-4 for s in scale)


try:
    import bpy
except ImportError:  # Outside Blender: only the helpers above.
    bpy = None


if bpy:

    def lod_collection(lod):
        return bpy.data.collections.get(f"lod{lod}")

    def find_layer_collection(layer, name):
        if layer.collection.name == name:
            return layer
        for child in layer.children:
            found = find_layer_collection(child, name)
            if found:
                return found
        return None

    class MERIDIAN_OT_make_lods(bpy.types.Operator):
        bl_idname = "meridian.make_lods"
        bl_label = "Make LOD collections"
        bl_description = "Copy the car in lod0 into lod1, lod2 and lod3, to simplify"
        bl_options = {"REGISTER", "UNDO"}

        def execute(self, context):
            source = lod_collection(0)
            if not source:
                self.report({"ERROR"}, 'No collection named "lod0": put the car in one')
                return {"CANCELLED"}
            for lod in LODS[1:]:
                if lod_collection(lod):
                    self.report({"WARNING"}, f"lod{lod} already exists: left as it is")
                    continue
                target = bpy.data.collections.new(f"lod{lod}")
                context.scene.collection.children.link(target)
                copies = {}
                for obj in source.all_objects:
                    copy = obj.copy()
                    if obj.data:
                        copy.data = obj.data.copy()
                    copy.name = f"{base_name(obj.name)}.lod{lod}"
                    target.objects.link(copy)
                    copies[obj] = copy
                for obj, copy in copies.items():
                    if obj.parent in copies:
                        copy.parent = copies[obj.parent]
                        copy.matrix_parent_inverse = obj.matrix_parent_inverse.copy()
            self.report({"INFO"}, "Made lod1 to lod3: simplify them (Decimate, fewer segments) to 60k, 15k and 2k triangles")
            return {"FINISHED"}

    class MERIDIAN_OT_check(bpy.types.Operator):
        bl_idname = "meridian.check"
        bl_label = "Check"
        bl_description = "Check each lodN collection's names and transforms against the asset contract"

        def execute(self, context):
            errors = 0
            found = False
            for lod in LODS:
                collection = lod_collection(lod)
                if not collection:
                    continue
                found = True
                for level, message in check_objects(list(collection.all_objects)):
                    errors += level == "ERROR"
                    self.report({level}, f"lod{lod}: {message}")
            if not found:
                self.report({"ERROR"}, "No lod0 to lod3 collection")
                return {"CANCELLED"}
            self.report({"INFO"} if errors == 0 else {"ERROR"}, "Names and transforms OK" if errors == 0 else f"{errors} errors")
            return {"FINISHED"}

    class MERIDIAN_OT_export(bpy.types.Operator):
        bl_idname = "meridian.export"
        bl_label = "Export LODs"
        bl_description = "Export each lodN collection as <id>_lodN.glb, names without their .lodN suffix"

        def execute(self, context):
            scene = context.scene
            folder = bpy.path.abspath(scene.meridian_export_dir)
            car = scene.meridian_car_id.strip()
            if not folder or not car:
                self.report({"ERROR"}, "Set the car id and the folder first")
                return {"CANCELLED"}
            if not scene.meridian_credit.strip():
                self.report({"ERROR"}, "Set the credit first (author and licence): the game shows it")
                return {"CANCELLED"}
            os.makedirs(folder, exist_ok=True)
            view_layer = context.view_layer
            active = view_layer.active_layer_collection
            written = []
            try:
                for lod in LODS:
                    collection = lod_collection(lod)
                    if not collection:
                        continue
                    objects = list(collection.all_objects)
                    problems = [m for level, m in check_objects(objects) if level == "ERROR"]
                    if problems:
                        self.report({"ERROR"}, f"lod{lod}: {problems[0]} (and {len(problems) - 1} more): not exported")
                        continue
                    path = os.path.join(folder, f"{car}_lod{lod}.glb")
                    self._export(collection, objects, path, view_layer)
                    written.append(path)
            finally:
                view_layer.active_layer_collection = active
            if not written:
                return {"CANCELLED"}
            spec = scene.meridian_spec_path or "<car.json>"
            print("Check them:\n  bun run car-check " + " ".join(f'"{p}"' for p in written) + f' --spec "{spec}"')
            self.report({"INFO"}, f"Wrote {len(written)} files; the car-check command is in the system console")
            return {"FINISHED"}

        def _export(self, collection, objects, path, view_layer):
            # Free the plain names (other collections may hold them), give them to this level's
            # objects, export, then put every name back.
            renamed = []
            wanted = {base_name(o.name) for o in objects}
            for obj in bpy.data.objects:
                if obj not in objects and obj.name in wanted:
                    renamed.append((obj, obj.name))
                    obj.name = obj.name + "~"
            for obj in objects:
                renamed.append((obj, obj.name))
            for obj in objects:
                obj.name = base_name(obj.name)
            try:
                view_layer.active_layer_collection = find_layer_collection(view_layer.layer_collection, collection.name)
                bpy.ops.export_scene.gltf(
                    filepath=path,
                    export_format="GLB",
                    use_active_collection=True,
                    use_visible=False,
                    export_yup=True,
                    export_apply=True,
                    export_texcoords=True,
                    export_normals=True,
                    export_materials="EXPORT",
                    export_cameras=False,
                    export_lights=False,
                    export_animations=False,
                    export_morph=False,
                    export_skins=False,
                    export_draco_mesh_compression_enable=False,
                    export_copyright=bpy.context.scene.meridian_credit,
                )
            finally:
                # Back in reverse, so a freed name is free again before its owner takes it back.
                for obj, name in reversed(renamed):
                    obj.name = name

    class MERIDIAN_PT_panel(bpy.types.Panel):
        bl_label = "Meridian car kit"
        bl_idname = "MERIDIAN_PT_car_kit"
        bl_space_type = "VIEW_3D"
        bl_region_type = "UI"
        bl_category = "Meridian"

        def draw(self, context):
            scene = context.scene
            col = self.layout.column()
            col.operator(MERIDIAN_OT_make_lods.bl_idname)
            col.operator(MERIDIAN_OT_check.bl_idname)
            col.separator()
            col.prop(scene, "meridian_car_id")
            col.prop(scene, "meridian_credit")
            col.prop(scene, "meridian_export_dir")
            col.prop(scene, "meridian_spec_path")
            col.operator(MERIDIAN_OT_export.bl_idname)

    CLASSES = (MERIDIAN_OT_make_lods, MERIDIAN_OT_check, MERIDIAN_OT_export, MERIDIAN_PT_panel)

    def register():
        for cls in CLASSES:
            bpy.utils.register_class(cls)
        bpy.types.Scene.meridian_car_id = bpy.props.StringProperty(
            name="Car id", description="The files' name: <id>_lod0.glb", default="my-car"
        )
        bpy.types.Scene.meridian_credit = bpy.props.StringProperty(
            name="Credit",
            description="Who made the car and its licence (glTF Copyright), e.g. Jane Doe, CC BY 4.0: the game shows it",
        )
        bpy.types.Scene.meridian_export_dir = bpy.props.StringProperty(
            name="Folder", description="Where the .glb files go (content/cars/<id>/)", subtype="DIR_PATH"
        )
        bpy.types.Scene.meridian_spec_path = bpy.props.StringProperty(
            name="Spec", description="The car's spec, for the car-check command", subtype="FILE_PATH"
        )

    def unregister():
        for cls in reversed(CLASSES):
            bpy.utils.unregister_class(cls)
        del bpy.types.Scene.meridian_car_id
        del bpy.types.Scene.meridian_credit
        del bpy.types.Scene.meridian_export_dir
        del bpy.types.Scene.meridian_spec_path


if __name__ == "__main__" and bpy:
    register()
