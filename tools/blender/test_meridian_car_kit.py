"""The car kit's helpers, outside Blender: python3 -m unittest discover -s tools/blender."""
import unittest

import meridian_car_kit as kit


class Vec:
    def __init__(self, *v):
        self.v = v
        self.length = sum(x * x for x in v) ** 0.5

    def __iter__(self):
        return iter(self.v)


class Quat:
    def __init__(self, w):
        self.w = w


class Matrix:
    def __init__(self, loc=(0, 0, 0), w=1.0, scale=(1, 1, 1)):
        self.parts = (Vec(*loc), Quat(w), Vec(*scale))

    def decompose(self):
        return self.parts


class Obj:
    """A stand-in for a Blender object: a name, a parent, a transform, materials."""

    def __init__(self, name, parent=None, materials=(), **matrix):
        self.name = name
        self.parent = parent
        self.matrix_basis = Matrix(**matrix)
        self.children = []
        self.material_slots = [type("Slot", (), {"material": type("M", (), {"name": m})()}) for m in materials]
        if parent:
            parent.children.append(self)


def car(suffix="", wheel_rotation=1.0, body="body"):
    chassis = Obj("chassis" + suffix)
    objs = [chassis, Obj(body + suffix, chassis, materials=("paint", "glass"))]
    for w in ("FL", "FR", "RL", "RR"):
        wheel = Obj(f"wheel_{w}{suffix}", chassis, loc=(0.8, 1.4, -0.2), w=wheel_rotation)
        objs += [wheel, Obj(f"tyre_{w}{suffix}", wheel, materials=("tyre", "rim_dark"))]
    return objs


class KitHelpers(unittest.TestCase):
    def test_names(self):
        self.assertEqual(kit.base_name("wheel_FL.lod1"), "wheel_FL")
        self.assertEqual(kit.base_name("body.001"), "body")
        self.assertEqual(kit.base_name("light_head_L"), "light_head_L")
        self.assertEqual(kit.material_role("rim_dark"), "rim")
        self.assertIsNone(kit.material_role("Paint"))

    def test_spec_to_blender(self):
        # The hero car's front-left hub: (0.81, -0.21, 1.39) in the spec.
        self.assertEqual(kit.to_blender((0.81, -0.21, 1.39)), (0.81, -1.39, -0.21))

    def test_a_good_car_and_its_lod_copy(self):
        self.assertEqual(kit.check_objects(car()), [])
        self.assertEqual(kit.check_objects(car(".lod2")), [])

    def test_mistakes(self):
        rotated = kit.check_objects(car(wheel_rotation=0.7))
        self.assertTrue(any("rotation or scale" in m for _, m in rotated))
        nobody = kit.check_objects(car(body="Body"))
        self.assertIn(("ERROR", 'no "body" object'), nobody)
        unnamed = car()
        unnamed[1].material_slots[0].material.name = "Body"
        self.assertIn(("WARNING", 'material "Body" has no role (paint, glass, tyre, rim, light_head, light_tail, trim, chrome)'), kit.check_objects(unnamed))
        self.assertIn(("WARNING", 'no "paint" material: the game cannot recolour the car'), kit.check_objects(unnamed))
        two_roots = car() + [Obj("camera")]
        self.assertTrue(any("one root" in m for _, m in kit.check_objects(two_roots)))


if __name__ == "__main__":
    unittest.main()
