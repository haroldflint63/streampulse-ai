"""Runs inside Blender, never imported by the service. Draws a metal 3D title that turns to face you.

This is the only scene the service can draw. Its settings come from a JSON file that
blender.py has already checked, and none of them is ever run as code.
"""

import json
import math
import sys

import bpy

METALS = {
    "gold": ((1.0, 0.62, 0.18), 0.22),
    "steel": ((0.62, 0.66, 0.72), 0.28),
    "copper": ((0.95, 0.42, 0.25), 0.25),
}

with open(sys.argv[sys.argv.index("--") + 1], encoding="utf-8") as f:
    want = json.load(f)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

curve = bpy.data.curves.new("title", "FONT")
curve.body = want["text"]
curve.font = bpy.data.fonts.load(want["font"])
curve.align_x, curve.align_y = "CENTER", "CENTER"
curve.extrude, curve.bevel_depth, curve.bevel_resolution = 0.12, 0.018, 3
title = bpy.data.objects.new("title", curve)
scene.collection.objects.link(title)
bpy.context.view_layer.update()
aspect = want["width"] / want["height"]
fit = min(7.2 / max(title.dimensions.x, 0.1), 7.2 / aspect * 0.7 / max(title.dimensions.y, 0.1))
title.scale = (fit, fit, fit)

color, rough = METALS[want["metal"]]
metal = bpy.data.materials.new("metal")
metal.use_nodes = True
shader = metal.node_tree.nodes["Principled BSDF"]
shader.inputs["Base Color"].default_value = (*color, 1)
shader.inputs["Metallic"].default_value = 1
shader.inputs["Roughness"].default_value = rough
curve.materials.append(metal)

# Standing up, turning from the side to the front, and settling before the end.
last = want["frames"]
for frame, turn in ((1, -55), (max(2, round(last * 0.7)), 0)):
    title.rotation_euler = (math.radians(90), 0, math.radians(turn))
    title.keyframe_insert("rotation_euler", frame=frame)


def light(name, place, size, power, tint):
    data = bpy.data.lights.new(name, "AREA")
    data.energy, data.size, data.color = power, size, tint
    lamp = bpy.data.objects.new(name, data)
    lamp.location = place
    # Lamps shine along their own -Z, so turn that toward the title.
    lamp.rotation_euler = (-lamp.location).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(lamp)


light("key", (-4, -6, 5), 4, 900, (1.0, 0.95, 0.88))
light("fill", (6, -5, 1), 5, 350, (0.7, 0.82, 1.0))
# In front and above, so that the faces shine once the title has turned.
light("front", (1.5, -11, 3.5), 7, 1500, (1.0, 0.98, 0.94))
light("rim", (0, 5, 4), 6, 700, (1.0, 1.0, 1.0))
world = bpy.data.worlds.new("world")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.3, 0.32, 0.38, 1)
scene.world = world

lens = bpy.data.cameras.new("camera")
camera = bpy.data.objects.new("camera", lens)
lens.sensor_fit, lens.lens = "HORIZONTAL", 50
camera.rotation_euler = (math.radians(90), 0, 0)
for frame, away in ((1, 13.0), (last, 11.8)):
    camera.location = (0, -away, 0)
    camera.keyframe_insert("location", frame=frame)
scene.collection.objects.link(camera)
scene.camera = camera

r = scene.render
r.engine = "CYCLES"
r.use_persistent_data = True  # keeps the scene between frames
scene.cycles.device = "CPU"
scene.cycles.samples = 12
scene.cycles.use_denoising = True
scene.cycles.seed = 1
scene.cycles.max_bounces = 4
scene.view_settings.view_transform = "Standard"
r.resolution_x, r.resolution_y, r.resolution_percentage = want["width"], want["height"], 100
r.film_transparent = True
r.image_settings.file_format, r.image_settings.color_mode = "PNG", "RGBA"
r.filepath = want["out"] + "/#####"
scene.frame_start, scene.frame_end = 1, last
bpy.ops.render.render(animation=True)
