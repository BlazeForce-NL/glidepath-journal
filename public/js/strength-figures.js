// Moving drawings for the strength library, made for Glidepath: a jointed figure that moves between a start
// and an end pose, with the main muscle coloured. Drawn from numbers, so there are no photo rights to clear,
// nothing to download and it follows the light and dark theme.
import { h } from "./lib.js";

const TORSO = 44, UPPER = 24, FORE = 23, THIGH = 33, SHIN = 33, GROUND = 150;

/*
 * Side view, facing right, in a 200 x 160 box. h hip, l lean of the torso in degrees (0 upright, -90 on the
 * back, 90 face down), a hand (or ["s", dx, dy] from the shoulder), f ankle, t angle of the foot, n angle of
 * the head on top of the lean. a2/f2 are the far arm and leg when they differ. Elbows and knees follow.
 * Front view (v: "f"): e elbow, a hand, k knee, f ankle as [distance from the middle, y]; both sides mirror.
 * one: only the right half moves. kneel: both knees on the floor, or only the far one with free.
 * scene: fixed equipment. gear: equipment that moves along with a joint.
 */
const bench = [["r", 34, 108, 96, 8], ["l", 46, 116, 46, GROUND], ["l", 118, 116, 118, GROUND]];
const seat = (x, y = 116) => [["r", x - 18, y, 36, 7], ["l", x, y + 7, x, GROUND]];
const back = (x, y, len, deg) => [["r", x - 4, y - len, 8, len, deg, x, y]];
const stack = (x, top = 24) => [["r", x - 9, top, 18, GROUND - top]];
const SEATED = { h: [80, 108], l: -6, f: [116, 146] };
const STAND = { h: [90, 81], l: 0, f: [90, 146] };

export const FIGURES = {
  back_squat: { A: { ...STAND, l: 6, a: ["s", 6, 8] }, B: { h: [66, 114], l: 38, f: [90, 146], a: ["s", 6, 8], n: -24 }, gear: [["bar", "s", -8, 2, 12]] },
  goblet_squat: { A: { ...STAND, a: ["s", 15, 14] }, B: { h: [68, 116], l: 24, f: [90, 146], a: ["s", 16, 14], n: -14 }, gear: [["db", "a", 0, 4]] },
  smith_squat: { A: { ...STAND, l: 4, a: ["s", 6, 8] }, B: { h: [76, 114], l: 16, f: [100, 146], a: ["s", 6, 8], n: -8 }, scene: [["l", 88, 10, 88, GROUND]], gear: [["bar", "s", -6, 2, 12]] },
  leg_press: { A: { h: [66, 118], l: -52, f: [86, 84], t: -58, a: [66, 124] }, B: { h: [66, 118], l: -52, f: [112, 74], t: -58, a: [66, 124] }, scene: [["r", 22, 86, 58, 8, 38, 52, 106], ["l", 60, 126, 60, GROUND], ["l", 70, 140, 170, 60]], gear: [["plate", "f", 9, -4, -58]] },
  hack_squat: { A: { h: [92, 88], l: -22, f: [116, 146], a: ["s", 14, 8] }, B: { h: [72, 116], l: -22, f: [116, 146], a: ["s", 14, 8] }, scene: [["l", 40, 30, 96, GROUND], ["r", 104, 148, 34, 4]], gear: [["pad", "s", -10, 4]] },
  split_squat: { A: { h: [92, 86], l: 6, f: [112, 146], f2: [48, 116], t2: 60, a: ["s", 2, 45] }, B: { h: [84, 113], l: 14, f: [112, 146], f2: [48, 116], t2: 60, a: ["s", 2, 45], n: -8 }, scene: [["r", 18, 118, 36, 7], ["l", 36, 125, 36, GROUND]], gear: [["db", "a"]] },
  lunge: { A: { h: [88, 84], l: 0, f: [104, 146], f2: [72, 146], a: ["s", 2, 45] }, B: { h: [88, 112], l: 4, f: [120, 146], f2: [52, 143], t2: 50, a: ["s", 2, 45] }, gear: [["db", "a"]] },
  reverse_lunge: { A: { h: [106, 81], l: 0, f: [108, 146], f2: [106, 146], a: ["s", 2, 45] }, B: { h: [76, 112], l: 6, f: [108, 146], f2: [40, 143], t2: 50, a: ["s", 2, 45] }, gear: [["db", "a"]] },
  step_up: { A: { h: [80, 86], l: 12, f: [108, 126], f2: [76, 146], a: ["s", 2, 45] }, B: { h: [106, 62], l: 2, f: [108, 126], f2: [98, 126], a: ["s", 2, 45] }, scene: [["r", 92, 130, 44, 20]], gear: [["db", "a"]] },
  leg_extension: { A: { h: [76, 104], l: -10, f: [108, 137], a: [76, 110], t: 0 }, B: { h: [76, 104], l: -10, f: [140, 99], a: [76, 110], t: -70 }, scene: [...seat(84, 112), ...back(62, 112, 56, -10)], gear: [["link", 109, 104, "f"], ["roll", "f", -1, -7]] },
  deadlift: { A: { h: [66, 104], l: 58, f: [88, 146], a: [100, 128], n: -30 }, B: { ...STAND, a: [97, 82] }, gear: [["bar", "a", 0, 0, 22]] },
  trapbar_deadlift: { A: { h: [68, 108], l: 42, f: [88, 146], a: [94, 122], n: -24 }, B: { ...STAND, a: [92, 82] }, gear: [["bar", "a", 0, 0, 22]] },
  rdl: { A: { ...STAND, a: [97, 82] }, B: { h: [66, 86], l: 76, f: [88, 146], a: [102, 120], n: -30 }, gear: [["bar", "a", 0, 0, 18]] },
  db_rdl: { A: { ...STAND, a: [97, 82] }, B: { h: [66, 86], l: 76, f: [88, 146], a: [102, 120], n: -30 }, gear: [["db", "a"]] },
  single_leg_rdl: { A: { ...STAND, a: ["s", 4, 45] }, B: { h: [84, 85], l: 80, f: [90, 146], f2: [22, 88], t2: 80, a: ["s", 0, 45], n: -24 }, gear: [["db", "a"]] },
  kb_swing: { A: { h: [64, 94], l: 62, f: [88, 146], a: [76, 114], n: -30 }, B: { ...STAND, a: [134, 48] }, gear: [["kb", "a"]] },
  hip_thrust: { A: { h: [84, 134], l: -48, f: [122, 146], a: [80, 126] }, B: { h: [96, 108], l: -84, f: [122, 146], a: [88, 102], n: 24 }, scene: [["r", 22, 108, 36, 8], ["l", 40, 116, 40, GROUND]], gear: [["bar", "h", 2, -10, 18]] },
  hip_thrust_machine: { A: { h: [84, 128], l: -46, f: [122, 142], a: [80, 122] }, B: { h: [94, 106], l: -76, f: [122, 142], a: [88, 100], n: 20 }, scene: [["r", 28, 100, 34, 8], ["l", 44, 108, 44, GROUND], ["r", 110, 146, 34, 5], ["l", 166, 60, 166, GROUND]], gear: [["link", 166, 96, "h", 0, -12], ["roll", "h", 2, -12]] },
  leg_curl: { A: { h: [76, 104], l: -10, f: [140, 102], a: [92, 98], t: -60 }, B: { h: [76, 104], l: -10, f: [98, 134], a: [92, 98], t: 20 }, scene: [...seat(84, 112), ...back(62, 112, 56, -10)], gear: [["link", 109, 104, "f"], ["roll", "f", -3, 7]] },
  lying_leg_curl: { A: { h: [92, 98], l: -90, f: [157, 98], a: [54, 118], t: 90, flip: true }, B: { h: [92, 98], l: -90, f: [132, 68], a: [54, 118], t: 10, flip: true }, scene: [["r", 40, 107, 84, 8], ["l", 60, 115, 60, GROUND], ["l", 112, 115, 112, GROUND]], gear: [["link", 124, 100, "f"], ["roll", "f", 2, -7]] },
  back_extension: { A: { h: [96, 84], l: 138, f: [52, 132], a: ["s", 4, 16], t: 30 }, B: { h: [96, 84], l: 46, f: [52, 132], a: ["s", 12, 14], t: 30 }, scene: [["r", 84, 92, 28, 9, -40, 98, 96], ["l", 96, 98, 80, GROUND], ["l", 44, 136, 60, 142]], gear: [] },
  calf_raise: { A: { h: [92, 76], l: 0, f: [92, 142], t: 14, a: ["s", 14, 4] }, B: { h: [92, 64], l: 0, f: [92, 129], t: 48, a: ["s", 14, 4] }, scene: [["r", 98, 142, 26, 8], ["l", 150, 30, 150, GROUND]], gear: [["link", 150, 60, "s", 2, -6], ["pad", "s", 0, -7]] },
  seated_calf_raise: { A: { h: [72, 108], l: 0, f: [104, 139], t: 24, a: [98, 98] }, B: { h: [72, 108], l: 0, f: [104, 130], t: 52, a: [98, 92] }, scene: [...seat(72), ["r", 108, 143, 26, 7], ["l", 150, 84, 150, GROUND]], gear: [["link", 150, 100, "k", 0, -8], ["pad", "k", -4, -9]] },
  calf_press: { A: { h: [62, 118], l: -52, f: [108, 78], t: -84, a: [62, 124] }, B: { h: [62, 118], l: -52, f: [108, 74], t: -30, a: [62, 124] }, scene: [["r", 18, 86, 58, 8, 38, 48, 106], ["l", 56, 126, 56, GROUND], ["l", 66, 140, 170, 60]], gear: [["plate", "toe", 3, -2, -58]] },
  hip_abduction: { v: "f", A: { hy: 104, e: [20, 82], a: [19, 104], k: [9, 112], f: [10, 144] }, B: { hy: 104, e: [20, 82], a: [19, 104], k: [32, 110], f: [32, 142] }, scene: [["r", 76, 38, 48, 74], ["r", 72, 108, 56, 8]], gear: [["roll", "k", 9, 0]] },
  hip_adduction: { v: "f", A: { hy: 104, e: [20, 82], a: [19, 104], k: [32, 110], f: [32, 142] }, B: { hy: 104, e: [20, 82], a: [19, 104], k: [9, 112], f: [10, 144] }, scene: [["r", 76, 38, 48, 74], ["r", 72, 108, 56, 8]], gear: [["roll", "k", -8, 0]] },
  bench_press: { A: { h: [104, 98], l: -90, f: [128, 146], a: [62, 51] }, B: { h: [104, 98], l: -90, f: [128, 146], a: [70, 84] }, scene: bench, gear: [["bar", "a"]] },
  db_bench: { A: { h: [104, 98], l: -90, f: [128, 146], a: [62, 51] }, B: { h: [104, 98], l: -90, f: [128, 146], a: [68, 88] }, scene: bench, gear: [["db", "a"]] },
  incline_db_press: { A: { h: [96, 112], l: -48, f: [126, 146], a: [72, 36] }, B: { h: [96, 112], l: -48, f: [126, 146], a: [80, 70] }, scene: [["r", 42, 92, 62, 8, 42, 84, 96], ["r", 84, 120, 30, 7], ["l", 88, 126, 88, GROUND]], gear: [["db", "a"]] },
  chest_press: { A: { ...SEATED, a: ["s", 20, 14] }, B: { ...SEATED, a: ["s", 46, 8] }, scene: [...seat(84), ...back(66, 116, 62, -6), ...stack(30)], gear: [["link", 122, 20, "a"], ["grip", "a"]] },
  push_up: { A: { h: [88, 112], l: 68, f: [28, 138], t: 78, a: [130, 146], n: -20 }, B: { h: [86, 134], l: 86, f: [28, 142], t: 78, a: [130, 148], n: -20 }, scene: [] },
  dip: { A: { h: [90, 82], l: 4, f: [72, 128], t: 60, a: [96, 84] }, B: { h: [84, 104], l: 24, f: [62, 146], t: 60, a: [96, 84] }, scene: [["l", 74, 87, 124, 87], ["l", 118, 87, 118, GROUND]] },
  pec_deck: { v: "f", A: { hy: 104, e: [36, 62], a: [50, 44], k: [16, 112], f: [16, 144] }, B: { hy: 104, e: [22, 72], a: [4, 60], k: [16, 112], f: [16, 144] }, scene: [["r", 80, 38, 40, 74], ["r", 74, 108, 52, 8]], gear: [["grip", "a"]] },
  cable_fly: { v: "f", A: { hy: 82, e: [36, 44], a: [57, 36], k: [12, 113], f: [14, 146] }, B: { hy: 82, e: [24, 58], a: [4, 68], k: [12, 113], f: [14, 146] }, scene: [["r", 4, 14, 10, 136], ["r", 186, 14, 10, 136]], gear: [["cables", 90, 24, "a"], ["grip", "a"]] },
  overhead_press: { A: { ...STAND, a: ["s", 14, 2] }, B: { ...STAND, a: ["s", 4, -46] }, gear: [["bar", "a"]] },
  db_shoulder_press: { v: "f", A: { hy: 104, e: [30, 78], a: [32, 54], k: [16, 112], f: [16, 144] }, B: { hy: 104, e: [22, 38], a: [12, 17], k: [16, 112], f: [16, 144] }, scene: [["r", 82, 50, 36, 62], ["r", 76, 108, 48, 8]], gear: [["db", "a"]] },
  shoulder_press_machine: { A: { ...SEATED, a: ["s", 16, 0] }, B: { ...SEATED, a: ["s", 10, -44] }, scene: [...seat(84), ...back(66, 116, 62, -6), ...stack(30)], gear: [["link", 30, 46, "a"], ["grip", "a"]] },
  lateral_raise: { v: "f", A: { hy: 82, e: [21, 60], a: [23, 82], k: [9, 113], f: [10, 146] }, B: { hy: 82, e: [36, 40], a: [58, 37], k: [9, 113], f: [10, 146] }, gear: [["db", "a"]] },
  rear_delt_fly: { v: "f", back: true, A: { hy: 104, e: [22, 68], a: [6, 58], k: [16, 112], f: [16, 144] }, B: { hy: 104, e: [36, 62], a: [57, 56], k: [16, 112], f: [16, 144] }, scene: [["r", 74, 108, 52, 8]], gear: [["grip", "a"]] },
  face_pull: { A: { h: [78, 81], l: -4, f: [80, 146], f2: [66, 146], a: ["s", 46, -4] }, B: { h: [78, 81], l: -6, f: [80, 146], f2: [66, 146], a: ["s", 14, -12], out: true }, scene: stack(182, 14), gear: [["cable", 173, 30, "a"], ["grip", "a"]] },
  lat_pulldown: { v: "f", back: true, A: { hy: 108, e: [34, 46], a: [42, 23], k: [15, 116], f: [15, 146] }, B: { hy: 108, e: [34, 86], a: [40, 62], k: [15, 116], f: [15, 146] }, scene: [["r", 74, 113, 52, 8], ["l", 60, 6, 140, 6]], gear: [["wide", "a"], ["drop", 6, "a"]] },
  pull_up: { v: "f", back: true, A: { hy: 104, e: [30, 40], a: [36, 18], k: [8, 134], f: [7, 148], }, B: { hy: 70, e: [36, 42], a: [36, 18], k: [8, 102], f: [7, 128] }, scene: [["l", 40, 18, 160, 18]] },
  assisted_pull_up: { v: "f", back: true, A: { hy: 104, e: [30, 40], a: [36, 18], k: [8, 132], f: [8, 136] }, B: { hy: 70, e: [36, 42], a: [36, 18], k: [8, 98], f: [8, 102] }, scene: [["l", 40, 18, 160, 18], ["l", 40, 10, 40, GROUND], ["l", 160, 10, 160, GROUND]], gear: [["shelf", "f", 0, 5]] },
  cable_row: { A: { h: [64, 122], l: 8, f: [124, 124], t: -80, a: ["s", 46, 10] }, B: { h: [64, 122], l: -6, f: [124, 124], t: -80, a: ["s", 14, 28] }, scene: [["r", 42, 130, 62, 7], ["l", 60, 137, 60, GROUND], ["r", 130, 108, 5, 34, 8, 132, 124], ...stack(182)], gear: [["cable", 173, 100, "a"], ["grip", "a"]] },
  row_machine: { A: { ...SEATED, l: 4, a: ["s", 46, 10] }, B: { ...SEATED, l: 0, a: ["s", 14, 26] }, scene: [...seat(82), ["r", 103, 68, 7, 30], ["l", 106, 98, 106, GROUND], ...stack(176)], gear: [["link", 150, 140, "a"], ["grip", "a"]] },
  db_row: { A: { h: [72, 86], l: 78, f: [72, 146], f2: [52, 120], a: [116, 122], a2: [122, 112], t2: 60, n: -20 }, B: { h: [72, 86], l: 78, f: [72, 146], f2: [52, 120], a: [92, 90], a2: [122, 112], t2: 60, n: -20 }, scene: [["r", 40, 118, 100, 7], ["l", 52, 125, 52, GROUND], ["l", 128, 125, 128, GROUND]], gear: [["db", "a"]] },
  barbell_row: { A: { h: [64, 90], l: 62, f: [86, 146], a: [104, 116], n: -24 }, B: { h: [64, 90], l: 62, f: [86, 146], a: [86, 90], n: -24 }, gear: [["bar", "a", 0, 0, 18]] },
  biceps_curl: { A: { ...STAND, a: ["s", 4, 46] }, B: { ...STAND, a: ["s", 17, 4] }, gear: [["db", "a"]] },
  hammer_curl: { A: { ...STAND, a: ["s", 4, 46] }, B: { ...STAND, a: ["s", 18, 6] }, gear: [["dbv", "a"]] },
  ez_curl: { A: { ...STAND, a: ["s", 6, 46] }, B: { ...STAND, a: ["s", 17, 4] }, gear: [["bar", "a", 0, 0, 11]] },
  cable_curl: { A: { h: [80, 81], l: 0, f: [80, 146], a: ["s", 10, 44] }, B: { h: [80, 81], l: 0, f: [80, 146], a: ["s", 17, 4] }, scene: stack(182), gear: [["cable", 173, 142, "a"], ["grip", "a"]] },
  triceps_pushdown: { A: { h: [84, 81], l: 8, f: [82, 146], a: ["s", 19, 10] }, B: { h: [84, 81], l: 8, f: [82, 146], a: ["s", 8, 45] }, scene: [["r", 150, 8, 18, 142], ["l", 112, 12, 152, 12]], gear: [["cable", 112, 12, "a"], ["grip", "a"]] },
  overhead_triceps: { A: { ...STAND, a: ["s", -12, -14], flex: true }, B: { ...STAND, a: ["s", 2, -46], flex: true }, gear: [["db", "a"]] },
  skullcrusher: { A: { h: [104, 98], l: -90, f: [128, 146], a: [62, 51], flex: true }, B: { h: [104, 98], l: -90, f: [128, 146], a: [40, 80], flex: true }, scene: bench, gear: [["bar", "a", 0, 0, 10]] },
  plank: { A: { h: [88, 127], l: 83, f: [26, 138], t: 78, a: [154, 146], n: -14 }, B: { h: [88, 124], l: 87, f: [26, 138], t: 78, a: [154, 146], n: -14 }, scene: [["r", 16, 149, 150, 3]] },
  side_plank: { A: { h: [88, 139], l: 66, f: [24, 144], t: 10, a: [152, 146], a2: ["s", -3, -46] }, B: { h: [88, 127], l: 83, f: [24, 144], t: 10, a: [154, 146], a2: ["s", -3, -46] }, scene: [["r", 16, 149, 150, 3]] },
  dead_bug: { A: { h: [104, 138], l: -90, f: [150, 108], f2: [150, 108], t: -60, a: [62, 92], a2: [62, 92] }, B: { h: [104, 138], l: -90, f: [168, 134], f2: [150, 108], t: -60, a: [62, 92], a2: [16, 126] }, scene: [["r", 30, 149, 150, 3]] },
  cable_crunch: { A: { h: [84, 118], l: 14, f: [52, 146], t: 80, a: ["s", 16, -6], kneel: [86, 146] }, B: { h: [84, 118], l: 66, f: [52, 146], t: 80, a: ["s", 14, 0], kneel: [86, 146], n: 24 }, scene: [["r", 160, 8, 18, 142], ["l", 128, 12, 162, 12]], gear: [["cable", 128, 12, "a"]] },
  ab_crunch: { A: { ...SEATED, l: -8, a: ["s", 14, -6] }, B: { ...SEATED, l: 30, a: ["s", 14, -4], n: 14 }, scene: [...seat(84), ...back(64, 116, 56, -8)], gear: [["link", 60, 62, "a"], ["grip", "a"]] },
  knee_raise: { A: { h: [94, 80], l: 0, f: [95, 145], t: 40, a: [96, -9] }, B: { h: [90, 78], l: -8, f: [112, 94], t: 20, a: [96, -9] }, scene: [["l", 60, -9, 136, -9]] },
  ab_wheel: { A: { h: [66, 108], l: 54, f: [32, 144], t: 80, a: [108, 136], kneel: [66, 146] }, B: { h: [88, 124], l: 82, f: [32, 144], t: 80, a: [168, 140], kneel: [66, 146] }, gear: [["wheel", "a", 0, 0]] },
  pallof_press: { A: { h: [84, 81], l: 2, f: [82, 146], a: ["s", 14, 14] }, B: { h: [84, 81], l: 2, f: [82, 146], a: ["s", 45, 10] }, gear: [["grip", "a"], ["cable", 12, 58, "a"]], scene: [["r", 2, 14, 10, 136]] },
  farmers_walk: { A: { h: [90, 82], l: 2, f: [108, 146], f2: [72, 143], t2: 30, a: ["s", 2, 46] }, B: { h: [90, 82], l: 2, f: [72, 143], f2: [108, 146], t: 30, a: ["s", 2, 46] }, gear: [["db", "a"]] },
  cable_overhead_triceps: { A: { h: [84, 81], l: 10, f: [96, 146], f2: [66, 146], a: ["s", -10, -16], flex: true }, B: { h: [84, 81], l: 10, f: [96, 146], f2: [66, 146], a: ["s", 30, -34], flex: true }, scene: stack(18, 14), gear: [["cable", 27, 40, "a"], ["grip", "a"]] },
  triceps_kickback: { A: { h: [72, 86], l: 78, f: [72, 146], f2: [52, 120], a: [92, 102], a2: [122, 112], t2: 60, n: -20 }, B: { h: [72, 86], l: 78, f: [72, 146], f2: [52, 120], a: [69, 80], a2: [122, 112], t2: 60, n: -20 }, scene: [["r", 40, 118, 100, 7], ["l", 52, 125, 52, GROUND], ["l", 128, 125, 128, GROUND]], gear: [["db", "a"]] },
  close_grip_bench: { A: { h: [104, 98], l: -90, f: [128, 146], a: [62, 51] }, B: { h: [104, 98], l: -90, f: [128, 146], a: [76, 84] }, scene: bench, gear: [["bar", "a", 0, 0, 12]] },
  close_push_up: { A: { h: [88, 112], l: 68, f: [28, 138], t: 78, a: [126, 146], n: -20 }, B: { h: [86, 134], l: 86, f: [28, 142], t: 78, a: [122, 148], n: -20 }, scene: [] },
  single_calf_raise: { A: { h: [92, 76], l: 0, f: [92, 142], t: 14, f2: [72, 122], t2: 60, a: ["s", 2, 45], a2: ["s", 36, 14] }, B: { h: [92, 64], l: 0, f: [92, 129], t: 48, f2: [72, 110], t2: 60, a: ["s", 2, 45], a2: ["s", 36, 26] }, scene: [["r", 98, 142, 26, 8], ["l", 132, 30, 132, GROUND]], gear: [["db", "a"]] },
  smith_calf_raise: { A: { h: [92, 76], l: 0, f: [92, 142], t: 14, a: ["s", 6, 8] }, B: { h: [92, 64], l: 0, f: [92, 129], t: 48, a: ["s", 6, 8] }, scene: [["r", 98, 142, 26, 8], ["l", 86, -10, 86, GROUND]], gear: [["bar", "s", -6, 2, 12]] },
  stair_calf_raise: { A: { h: [92, 76], l: 0, f: [92, 142], t: 14, a: ["s", 34, 22] }, B: { h: [92, 64], l: 0, f: [92, 129], t: 48, a: ["s", 34, 34] }, scene: [["r", 98, 142, 70, 8], ["r", 130, 126, 38, 24], ["l", 126, 54, 178, 28], ["l", 126, 54, 126, 142]] },
  bird_dog: { A: { h: [72, 106], l: 82, f: [38, 145], t: 170, a: [116, 146], a2: [116, 146], kneel: [72, 145], free: true, n: -10 }, B: { h: [72, 106], l: 82, f: [8, 98], t: 100, a: [116, 146], a2: [162, 90], f2: [38, 145], kneel: [72, 145], free: true, n: -10 }, scene: [["r", 24, 149, 130, 3]] },
  superman: { A: { h: [92, 140], l: 90, f: [27, 141], t: 170, a: [182, 142], n: -4 }, B: { h: [92, 140], l: 77, f: [29, 124], t: 190, a: [178, 112], n: -4 }, scene: [["r", 14, 149, 172, 3]] },
  good_morning: { A: { ...STAND, a: ["s", 6, 8] }, B: { h: [66, 86], l: 68, f: [88, 146], a: ["s", 10, 4], n: -26 }, gear: [["bar", "s", -5, -5, 12]] },
  single_leg_extension: { A: { h: [76, 104], l: -10, f: [108, 137], f2: [108, 137], a: [76, 110], t: 0 }, B: { h: [76, 104], l: -10, f: [140, 99], f2: [108, 137], t2: 0, a: [76, 110], t: -70 }, scene: [...seat(84, 112), ...back(62, 112, 56, -10)], gear: [["link", 109, 104, "f"], ["roll", "f", -1, -7]] },
  wall_sit: { A: { h: [77, 113], l: 0, f: [110, 146], a: ["s", 24, 38] }, B: { h: [77, 115], l: 0, f: [110, 146], a: ["s", 24, 38] }, scene: [["r", 56, 10, 10, 140]] },
  cable_hip_abduction: { v: "f", one: true, A: { hy: 82, e: [28, 62], a: [12, 80], k: [9, 113], f: [10, 146] }, B: { hy: 82, e: [28, 62], a: [12, 80], k: [23, 110], f: [38, 139] }, scene: [["r", 4, 14, 10, 136]], gear: [["cable", 14, 142, "f"], ["grip", "f"]] },
  side_leg_raise: { A: { h: [92, 140], l: 88, f: [26, 142], t: 20, f2: [26, 145], t2: 10, a: ["s", -22, 4], a2: [180, 146], n: -14 }, B: { h: [92, 140], l: 88, f: [36, 106], t: 50, f2: [26, 145], t2: 10, a: ["s", -22, 4], a2: [180, 146], n: -14 }, scene: [["r", 14, 149, 172, 3]] },
  cable_hip_adduction: { v: "f", one: true, A: { hy: 82, e: [28, 62], a: [12, 80], k: [23, 110], f: [38, 139] }, B: { hy: 82, e: [28, 62], a: [12, 80], k: [7, 113], f: [2, 145] }, scene: [["r", 186, 14, 10, 136]], gear: [["cable", 186, 142, "f"], ["grip", "f"]] },
  side_lying_adduction: { A: { h: [92, 140], l: 88, f: [26, 145], t: 20, f2: [108, 145], t2: 0, a: ["s", -22, 4], a2: [180, 146], n: -14 }, B: { h: [92, 140], l: 88, f: [29, 124], t: 30, f2: [108, 145], t2: 0, a: ["s", -22, 4], a2: [180, 146], n: -14 }, scene: [["r", 14, 149, 172, 3]] },
  cable_lateral_raise: { v: "f", one: true, at: { e: [21, 60], a: [23, 82] }, A: { hy: 82, e: [21, 60], a: [14, 82], k: [9, 113], f: [10, 146] }, B: { hy: 82, e: [36, 40], a: [58, 37], k: [9, 113], f: [10, 146] }, scene: [["r", 4, 14, 10, 136]], gear: [["cable", 14, 140, "a"], ["grip", "a"]] },
  suitcase_carry: { A: { h: [90, 82], l: 0, f: [108, 146], f2: [72, 143], t2: 30, a: ["s", 2, 46], a2: ["s", -14, 40] }, B: { h: [90, 82], l: 0, f: [72, 143], f2: [108, 146], t: 30, a: ["s", 2, 46], a2: ["s", 16, 40] }, gear: [["kb", "a"]] },
  crunch: { A: { h: [104, 138], l: -90, f: [136, 145], a: ["s", -14, -8], n: 6 }, B: { h: [104, 138], l: -64, f: [136, 145], a: ["s", -8, -14], n: 16 }, scene: [["r", 24, 149, 134, 3]] },
  bicycle_crunch: { A: { h: [104, 138], l: -66, f: [168, 126], f2: [122, 104], t: -30, t2: -60, a: ["s", -6, -14], n: 16 }, B: { h: [104, 138], l: -60, f: [122, 104], f2: [168, 126], t: -60, t2: -30, a: ["s", -4, -14], n: 16 }, scene: [["r", 24, 149, 150, 3]] },
  reverse_crunch: { A: { h: [104, 138], l: -90, f: [138, 108], t: -60, a: [104, 146] }, B: { h: [98, 126], l: -106, f: [92, 84], t: -110, a: [100, 146], n: 16 }, scene: [["r", 24, 149, 134, 3]] },
  mountain_climber: { A: { h: [88, 108], l: 66, f: [26, 138], t: 78, f2: [84, 136], t2: 60, a: [130, 146], n: -20 }, B: { h: [88, 108], l: 66, f: [84, 136], t: 60, f2: [26, 138], t2: 78, a: [130, 146], n: -20 }, scene: [["r", 14, 149, 134, 3]] },
  hollow_hold: { A: { h: [104, 140], l: -78, f: [168, 126], t: -24, a: ["s", -42, -12], n: 14 }, B: { h: [104, 140], l: -74, f: [168, 122], t: -24, a: ["s", -42, -14], n: 14 }, scene: [["r", 14, 149, 172, 3]] },
  glute_bridge: { A: { h: [96, 139], l: -90, f: [130, 145], a: [96, 146] }, B: { h: [92, 118], l: -118, f: [130, 145], a: [92, 146], n: 28 }, scene: [["r", 24, 149, 134, 3]] },
  air_squat: { A: { ...STAND, a: ["s", 16, 40] }, B: { h: [66, 114], l: 36, f: [90, 146], a: ["s", 46, -2], n: -24 } },
  bodyweight_lunge: { A: { h: [106, 81], l: 0, f: [108, 146], f2: [106, 146], a: ["s", 10, 38] }, B: { h: [76, 112], l: 6, f: [108, 146], f2: [40, 143], t2: 50, a: ["s", 14, 36] } },
  box_squat: { A: { ...STAND, a: ["s", 15, 14] }, B: { h: [64, 114], l: 26, f: [90, 146], a: ["s", 16, 14], n: -16 }, scene: [["r", 32, 122, 38, 28]], gear: [["db", "a", 0, 4]] },
  box_step_up: { A: { h: [80, 86], l: 12, f: [108, 118], f2: [76, 146], a: ["s", 2, 45] }, B: { h: [106, 54], l: 2, f: [108, 118], f2: [98, 118], a: ["s", 2, 45] }, scene: [["r", 90, 122, 46, 28]], gear: [["db", "a"]] },
  box_split_squat: { A: { h: [92, 86], l: 6, f: [112, 146], f2: [44, 118], t2: 60, a: ["s", 2, 45] }, B: { h: [84, 113], l: 14, f: [112, 146], f2: [44, 118], t2: 60, a: ["s", 2, 45], n: -8 }, scene: [["r", 14, 122, 38, 28]], gear: [["db", "a"]] },
  box_jump: { A: { h: [44, 106], l: 40, f: [62, 146], a: ["s", -26, 32], n: -24 }, B: { h: [122, 84], l: 26, f: [138, 118], a: ["s", 42, 4], n: -16 }, scene: [["r", 114, 122, 50, 28]] },
  squat_jump: { A: { h: [72, 106], l: 36, f: [90, 146], a: ["s", -26, 32], n: -24 }, B: { h: [90, 62], l: 0, f: [90, 126], t: 50, a: ["s", 8, 44] } },
  incline_push_up: { A: { h: [82, 92], l: 50, f: [36, 140], t: 70, a: [138, 104], n: -14 }, B: { h: [88, 104], l: 62, f: [36, 142], t: 70, a: [138, 106], n: -14 }, scene: [["r", 126, 108, 46, 42]] },
  box_dip: { A: { h: [80, 104], l: 0, f: [132, 146], t: -30, a: [66, 106], out: true }, B: { h: [82, 128], l: 4, f: [132, 146], t: -30, a: [66, 106], out: true }, scene: [["r", 24, 108, 44, 42]] },
  db_floor_press: { A: { h: [104, 138], l: -90, f: [136, 145], a: [62, 91] }, B: { h: [104, 138], l: -90, f: [136, 145], a: [74, 121] }, scene: [["r", 24, 149, 134, 3]], gear: [["db", "a"]] },
  bent_db_row: { A: { h: [64, 90], l: 62, f: [86, 146], a: [104, 116], n: -24 }, B: { h: [64, 90], l: 62, f: [86, 146], a: [82, 90], n: -24 }, gear: [["db", "a"]] },
  standing_db_press: { v: "f", A: { hy: 82, e: [30, 56], a: [32, 32], k: [9, 113], f: [12, 146] }, B: { hy: 82, e: [22, 16], a: [12, -5], k: [9, 113], f: [12, 146] }, gear: [["db", "a"]] },
  chin_up: { v: "f", A: { hy: 104, e: [16, 40], a: [16, 18], k: [8, 134], f: [7, 148] }, B: { hy: 70, e: [21, 46], a: [16, 18], k: [8, 102], f: [7, 128] }, scene: [["l", 40, 18, 160, 18]] },
  negative_pull_up: { v: "f", back: true, A: { hy: 70, e: [36, 42], a: [36, 18], k: [8, 102], f: [7, 128] }, B: { hy: 104, e: [30, 40], a: [36, 18], k: [8, 134], f: [7, 148] }, scene: [["l", 40, 18, 160, 18], ["r", 146, 122, 40, 28]] },
  band_pull_up: { v: "f", back: true, A: { hy: 104, e: [30, 40], a: [36, 18], k: [8, 132], f: [7, 146] }, B: { hy: 70, e: [36, 42], a: [36, 18], k: [8, 100], f: [7, 124] }, scene: [["l", 40, 18, 160, 18]], gear: [["cables", 4, 18, "f"]] },
  band_row: { A: { h: [64, 136], l: 4, f: [128, 138], t: -80, a: ["s", 45, 14] }, B: { h: [64, 136], l: -6, f: [128, 138], t: -80, a: ["s", 14, 28] }, scene: [["r", 24, 149, 134, 3]], gear: [["cable", 132, 134, "a"], ["grip", "a"]] },
  band_pulldown: { A: { h: [84, 106], l: 0, f: [50, 146], t: 80, a: ["s", 20, -42], kneel: [84, 140] }, B: { h: [84, 106], l: -4, f: [50, 146], t: 80, a: ["s", 16, 8], kneel: [84, 140] }, scene: [["l", 78, -8, 150, -8], ["l", 150, -8, 150, GROUND]], gear: [["cable", 106, -8, "a"], ["grip", "a"]] },
  band_pull_apart: { v: "f", A: { hy: 82, e: [24, 54], a: [12, 44], k: [9, 113], f: [12, 146] }, B: { hy: 82, e: [36, 44], a: [59, 44], k: [9, 113], f: [12, 146] }, gear: [["cables", 0, 44, "a"], ["grip", "a"]] },
  band_press: { A: { h: [84, 81], l: 4, f: [98, 146], f2: [68, 146], a: ["s", 16, 12] }, B: { h: [84, 81], l: 4, f: [98, 146], f2: [68, 146], a: ["s", 46, 4] }, gear: [["cable", 78, 48, "a"], ["grip", "a"]] },
  band_shoulder_press: { A: { ...STAND, a: ["s", 14, 2] }, B: { ...STAND, a: ["s", 4, -46] }, gear: [["cable", 98, 148, "a"], ["grip", "a"]] },
  band_curl: { A: { ...STAND, a: ["s", 4, 46] }, B: { ...STAND, a: ["s", 17, 4] }, gear: [["cable", 98, 148, "a"], ["grip", "a"]] },
  band_pushdown: { A: { h: [84, 81], l: 8, f: [82, 146], a: ["s", 19, 10] }, B: { h: [84, 81], l: 8, f: [82, 146], a: ["s", 8, 45] }, scene: [["l", 84, -10, 156, -10], ["l", 156, -10, 156, GROUND]], gear: [["cable", 112, -10, "a"], ["grip", "a"]] },
  band_squat: { A: { ...STAND, a: ["s", 13, 6] }, B: { h: [68, 114], l: 30, f: [90, 146], a: ["s", 14, 6], n: -20 }, gear: [["cable", 98, 148, "a"], ["grip", "a"]] },
  band_rdl: { A: { h: [66, 86], l: 76, f: [88, 146], a: [102, 118], n: -30 }, B: { ...STAND, a: [97, 82] }, gear: [["cable", 96, 148, "a"], ["grip", "a"]] },
  band_leg_curl: { A: { h: [92, 140], l: 90, f: [27, 141], t: 170, a: [150, 146], n: -20 }, B: { h: [92, 140], l: 90, f: [50, 106], t: 230, a: [150, 146], n: -20 }, scene: [["r", 24, 149, 150, 3], ["l", 8, 120, 8, GROUND]], gear: [["cable", 8, 142, "f"]] },
  band_side_walk: { v: "f", A: { hy: 90, e: [26, 72], a: [8, 66], k: [14, 116], f: [12, 146] }, B: { hy: 90, e: [26, 72], a: [8, 66], k: [24, 116], f: [30, 146] }, gear: [["cables", 0, 114, "k"]] },
  band_pallof: { A: { h: [84, 81], l: 2, f: [82, 146], a: ["s", 14, 14] }, B: { h: [84, 81], l: 2, f: [82, 146], a: ["s", 45, 10] }, scene: [["l", 12, -10, 12, GROUND]], gear: [["cable", 12, 52, "a"], ["grip", "a"]] },
  rower: { A: { h: [66, 124], l: 20, f: [100, 130], t: -40, a: [128, 96] }, B: { h: [38, 124], l: -18, f: [100, 130], t: -40, a: [44, 96] }, scene: [["l", 14, 138, 140, 138], ["r", 140, 92, 34, 46, 0, 0, 0, 16]], gear: [["cable", 142, 104, "a"], ["shelf", "h", 0, 10]] },
  bike: { A: { h: [70, 80], l: 34, f: [92, 136], f2: [104, 112], a: [128, 72], n: -14 }, B: { h: [70, 80], l: 34, f: [104, 112], f2: [92, 136], a: [128, 72], n: -14 }, scene: [["l", 70, 92, 90, 128], ["l", 132, 74, 126, 128], ["c", 140, 126, 20], ["l", 54, 90, 84, 90], ["l", 56, 148, 160, 148]] },
  treadmill: { A: { h: [88, 78], l: 8, f: [112, 138], f2: [58, 126], t2: 60, a: [104, 58], a2: [80, 66] }, B: { h: [88, 76], l: 8, f: [66, 130], t: 50, f2: [112, 138], a: [80, 66], a2: [104, 58] }, scene: [["r", 36, 143, 124, 7], ["l", 150, 143, 158, 64], ["l", 140, 66, 162, 62]] },
};

const rad = (d) => d * Math.PI / 180;
const mix = (a, b, u) => a + (b - a) * u;
const mixAny = (a, b, u) => Array.isArray(a) ? a.map((v, i) => typeof v === "string" ? v : mix(v, b[i], u)) : typeof a === "number" ? mix(a, b ?? 0, u) : a;

/** Third point of two bones between p and q, on the given side. The target moves closer when it is out of reach. */
function joint(p, q, l1, l2, side) {
  let dx = q[0] - p[0], dy = q[1] - p[1], d = Math.hypot(dx, dy) || .001;
  const reach = Math.min(Math.max(d, Math.abs(l1 - l2) + .5), l1 + l2 - .2);
  dx /= d; dy /= d; d = reach;
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d), out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  return [[p[0] + dx * along + dy * out * side, p[1] + dy * along - dx * out * side], [p[0] + dx * d, p[1] + dy * d]];
}

function solve(fig, u) {
  const p = {};
  for (const k of new Set([...Object.keys(fig.A), ...Object.keys(fig.B)])) p[k] = mixAny(fig.A[k] ?? 0, fig.B[k] ?? 0, u);
  if (fig.v === "f") {
    const s = p.hy - TORSO, still = fig.one ? { e: fig.at?.e ?? p.e, a: fig.at?.a ?? p.a, k: [9, 113], f: [10, 146] } : p;
    const side = (m) => { const q = m < 0 ? still : p; return { s: [100 + m * 13, s + 3], e: [100 + m * q.e[0], q.e[1]], a: [100 + m * q.a[0], q.a[1]],
      h: [100 + m * 7, p.hy], k: [100 + m * q.k[0], q.k[1]], f: [100 + m * q.f[0], q.f[1]] }; };
    return { front: true, L: side(-1), R: side(1), neck: [100, s - 2], head: [100, s - 15], hip: [100, p.hy], sh: [100, s] };
  }
  const L = rad(p.l), sh = [p.h[0] + TORSO * Math.sin(L), p.h[1] - TORSO * Math.cos(L)], H = rad(p.l + (p.n || 0));
  const hand = (a) => a[0] === "s" ? [sh[0] + a[1], sh[1] + a[2]] : a;
  const arm = (a) => { const [e, w] = joint(sh, hand(a), UPPER, FORE, p.flex || p.out ? 1 : -1); return { s: sh, e, a: w }; };
  const leg = (f, t, free) => {
    // Kneeling and lying face down: the knee is on the floor, or bends the other way.
    if (p.kneel && !free) return { h: p.h, k: p.kneel, f, toe: [f[0] - 11 * Math.cos(rad(t)), f[1] + 4] };
    const [k, a] = joint(p.h, f, THIGH, SHIN, p.flip ? -1 : 1);
    return { h: p.h, k, f: a, toe: [a[0] + 12 * Math.cos(rad(t)), a[1] + 12 * Math.sin(rad(t))] };
  };
  const t = p.t || 0;
  return { near: { ...arm(p.a), ...leg(p.f, t, p.free) }, far: { ...arm(p.a2 || p.a), ...leg(p.f2 || p.f, p.t2 ?? t) }, sh, hip: p.h, flip: p.flip,
    neck: [sh[0] + 5 * Math.sin(H), sh[1] - 5 * Math.cos(H)], head: [sh[0] + 16 * Math.sin(H), sh[1] - 16 * Math.cos(H)] };
}

const S = (tag, attrs) => h("svg:" + tag, attrs);
const r1 = (v) => Math.round(v * 10) / 10;
const line = (p, q) => ({ x1: r1(p[0]), y1: r1(p[1]), x2: r1(q[0]), y2: r1(q[1]) });
const put = (el, attrs) => { for (const k in attrs) el.setAttribute(k, attrs[k]); };
/** A stretch of a bone, moved sideways to the front (+) or the back (-) of the body. */
function part(p, q, from, to, off) {
  const dx = q[0] - p[0], dy = q[1] - p[1], d = Math.hypot(dx, dy) || 1, ox = dy / d * off, oy = -dx / d * off;
  return line([p[0] + dx * from + ox, p[1] + dy * from + oy], [p[0] + dx * to + ox, p[1] + dy * to + oy]);
}
/** [start joint, end joint, from, to, offset, width] per muscle; the torso runs from hip to shoulder, so its front is negative. */
const SIDE = {
  quads: ["h", "k", .2, .85, 3, 7], hamstrings: ["h", "k", .25, .85, -3, 7], glutes: ["h", "k", -.02, .16, -5, 10], calves: ["k", "f", .15, .5, -2.5, 6.5],
  biceps: ["s", "e", .3, .8, 2, 5.5], triceps: ["s", "e", .25, .8, -2, 5.5], shoulders: ["s", "e", -.05, .2, 0, 11],
  chest: ["hip", "sh", .62, .86, -4.5, 9], back: ["hip", "sh", .5, .9, 4.5, 8], lower_back: ["hip", "sh", .08, .42, 5, 7], core: ["hip", "sh", .12, .5, -4.5, 8],
  hips: ["h", "k", 0, .3, -4, 9], cardio: ["hip", "sh", .66, .72, -2, 9],
};
const FRONT = {
  quads: ["h", "k", .2, .8, 0, 8], hamstrings: ["h", "k", .2, .8, 0, 8], glutes: ["h", "k", 0, .1, 0, 11], calves: ["k", "f", .15, .5, 0, 7], hips: ["h", "k", .05, .75, 0, 8],
  biceps: ["s", "e", .3, .8, 0, 6], triceps: ["s", "e", .3, .8, 0, 6], shoulders: ["s", "e", -.05, .22, 0, 11], chest: ["c1", "c2", 0, 1, 0, 10],
  back: ["b1", "b2", 0, 1, 0, 9], lower_back: ["l1", "l2", 0, 1, 0, 6], core: ["l1", "l2", 0, 1, 0, 7],
};

/** An animated drawing. `still` fixes it at one point of the movement (0 start, 1 end). */
export function figure(key, muscles = [], { still = null, label = "" } = {}) {
  const fig = FIGURES[key];
  if (!fig) return h("span", { class: "sf sf-none", "aria-hidden": "true" });
  const svg = S("svg", { class: "sf", viewBox: "0 -24 200 178", ...(label ? { role: "img", "aria-label": label } : { "aria-hidden": "true" }) });
  const add = (tag, cls, attrs = {}) => { const el = S(tag, { class: cls, ...attrs }); svg.append(el); return el; };
  add("line", "sf-floor", { x1: 6, y1: 152, x2: 194, y2: 152 });
  for (const [type, ...v] of fig.scene ?? []) {
    if (type === "l") add("line", "sf-prop", { x1: v[0], y1: v[1], x2: v[2], y2: v[3] });
    else if (type === "c") add("circle", "sf-wheel", { cx: v[0], cy: v[1], r: v[2] });
    else add("rect", "sf-box", { x: v[0], y: v[1], width: v[2], height: v[3], rx: v[7] ?? 3, ...(v[4] ? { transform: `rotate(${v[4]} ${v[5]} ${v[6]})` } : {}) });
  }
  const draws = [], bone = (cls, get) => { const el = add("line", cls); draws.push((j) => put(el, line(...get(j)))); };
  const gears = (behind) => {
    for (const [type, ...v] of fig.gear ?? []) {
      const rope = ["cable", "cables", "link", "drop"].includes(type);
      if (rope !== behind) continue;
      const at = (j, name, dx = 0, dy = 0) => { const b = name === "s" ? j.sh : name === "h" ? j.hip : (j.near ?? j.R)[name]; return [b[0] + dx, b[1] + dy]; };
      const sides = fig.v === "f" && !fig.one && !["wide", "shelf", "drop"].includes(type) ? [1, -1] : [1];
      for (const m of sides) {
        const flip = ([x, y]) => m === 1 ? [x, y] : [200 - x, y];
        const move = (el, p, rot) => el.setAttribute("transform", `translate(${r1(p[0])} ${r1(p[1])})${rot ? ` rotate(${rot})` : ""}`);
        if (type === "cable" || type === "link") { const el = add("line", type === "cable" ? "sf-cable" : "sf-prop"); draws.push((j) => put(el, line([v[0], v[1]], at(j, v[2], v[3], v[4])))); }
        else if (type === "cables") { const el = add("line", "sf-cable"); draws.push((j) => put(el, line([100 + m * v[0], v[1]], flip(at(j, v[2]))))); }
        else if (type === "drop") { const el = add("line", "sf-cable"); draws.push((j) => put(el, line([100, v[0]], [100, at(j, v[1])[1]]))); }
        else if (type === "bar") { const el = S("g", {}); el.append(S("circle", { class: "sf-plate", r: v[3] ?? 15 }), S("circle", { class: "sf-hub", r: 3.5 })); svg.append(el); draws.push((j) => move(el, at(j, v[0], v[1], v[2]))); }
        else if (type === "wide") { const el = add("line", "sf-bar"); draws.push((j) => { const p = at(j, v[0]); put(el, line([200 - p[0] - 10, p[1]], [p[0] + 10, p[1]])); }); }
        else {
          const SHAPES = {
            db: () => [S("rect", { class: "sf-plate", x: -10, y: -5, width: 6, height: 10, rx: 2 }), S("rect", { class: "sf-plate", x: 4, y: -5, width: 6, height: 10, rx: 2 }), S("rect", { class: "sf-hub", x: -4, y: -1.5, width: 8, height: 3 })],
            dbv: () => [S("rect", { class: "sf-plate", x: -5, y: -10, width: 10, height: 6, rx: 2 }), S("rect", { class: "sf-plate", x: -5, y: 4, width: 10, height: 6, rx: 2 }), S("rect", { class: "sf-hub", x: -1.5, y: -4, width: 3, height: 8 })],
            kb: () => [S("circle", { class: "sf-plate", cy: 10, r: 8 }), S("rect", { class: "sf-ring", x: -5, y: -3, width: 10, height: 8, rx: 3 })],
            grip: () => [S("circle", { class: "sf-hub", r: 4 })], roll: () => [S("circle", { class: "sf-pad", r: 6 })],
            pad: () => [S("rect", { class: "sf-pad", x: -8, y: -4, width: 16, height: 7, rx: 3 })], shelf: () => [S("rect", { class: "sf-pad", x: -20, y: 0, width: 40, height: 6, rx: 3 })],
            wheel: () => [S("circle", { class: "sf-plate", r: 10 }), S("circle", { class: "sf-hub", r: 3 })],
            plate: () => [S("rect", { class: "sf-pad", x: -22, y: -3, width: 44, height: 6, rx: 3 })],
          };
          const el = S("g", {}); el.append(...SHAPES[type]()); svg.append(el);
          draws.push((j) => move(el, flip(at(j, v[0], v[1], v[2])), v[3]));
        }
      }
    }
  };
  gears(true);
  const muscleLines = (get, map) => muscles.forEach((m, i) => {
    const d = map[m];
    if (!d) return;
    const el = add("line", "sf-muscle" + (i ? " sf-second" : ""), { "stroke-width": d[5] });
    draws.push((j) => { const [p, q] = get(j, d); put(el, part(p, q, d[2], d[3], d[4])); });
  });
  if (fig.v === "f") {
    const torso = add("path", "sf-torso");
    draws.push(({ sh, hip }) => torso.setAttribute("d", `M${sh[0] - 14} ${r1(sh[1] + 2)}L${sh[0] + 14} ${r1(sh[1] + 2)}L${hip[0] + 8} ${r1(hip[1])}L${hip[0] - 8} ${r1(hip[1])}Z`));
    for (const s of ["L", "R"]) {
      bone("sf-thigh", (j) => [j[s].h, j[s].k]); bone("sf-shin", (j) => [j[s].k, j[s].f]);
      const foot = add("ellipse", "sf-fill", { rx: 5, ry: 3.5 }); draws.push((j) => put(foot, { cx: r1(j[s].f[0]), cy: r1(j[s].f[1] + 3) }));
      const m = s === "L" ? -1 : 1;
      const spots = (j) => ({ ...j[s], c1: [100 + m * 5, j.sh[1] + 13], c2: [100 + m * 11, j.sh[1] + 11], b1: [100 + m * 11, j.sh[1] + 12], b2: [100 + m * 6, j.sh[1] + 28], l1: [100 + m * 3.5, j.hip[1] - 6], l2: [100 + m * 3.5, j.hip[1] - 20] });
      const chosen = (names) => names.forEach((name) => { const i = muscles.indexOf(name), d = FRONT[name]; if (i < 0) return; const el = add("line", "sf-muscle" + (i ? " sf-second" : ""), { "stroke-width": d[5] }); draws.push((j) => { const x = spots(j); put(el, part(x[d[0]], x[d[1]], d[2], d[3], d[4])); }); });
      chosen(["quads", "hamstrings", "glutes", "calves", "hips", "chest", "back", "lower_back", "core"]);
      bone("sf-arm", (j) => [j[s].s, j[s].e]); bone("sf-fore", (j) => [j[s].e, j[s].a]);
      chosen(["biceps", "triceps", "shoulders"]);
    }
    bone("sf-neck", (j) => [j.sh, j.neck]);
  } else {
    bone("sf-arm sf-far", (j) => [j.far.s, j.far.e]); bone("sf-fore sf-far", (j) => [j.far.e, j.far.a]);
    bone("sf-thigh sf-far", (j) => [j.far.h, j.far.k]); bone("sf-shin sf-far", (j) => [j.far.k, j.far.f]); bone("sf-foot sf-far", (j) => [j.far.f, j.far.toe]);
    bone("sf-neck", (j) => [j.sh, j.neck]);
    bone("sf-trunk", (j) => [j.hip, j.sh]);
    const get = (j, d) => [d[0] === "hip" ? j.hip : j.near[d[0]], d[1] === "sh" ? j.sh : j.near[d[1]]];
    const only = (names) => muscleLines(get, Object.fromEntries(names.map((x) => [x, SIDE[x]])));
    only(["chest", "back", "lower_back", "core", "cardio"]);
    bone("sf-thigh", (j) => [j.near.h, j.near.k]); bone("sf-shin", (j) => [j.near.k, j.near.f]); bone("sf-foot", (j) => [j.near.f, j.near.toe]);
    only(["quads", "hamstrings", "glutes", "hips", "calves"]);
    bone("sf-arm", (j) => [j.near.s, j.near.e]); bone("sf-fore", (j) => [j.near.e, j.near.a]);
    only(["biceps", "triceps", "shoulders"]);
  }
  const head = add("circle", "sf-fill", { r: 9 });
  draws.push((j) => put(head, { cx: r1(j.head[0]), cy: r1(j.head[1]) }));
  gears(false);
  const at = (u) => { const j = solve(fig, u); for (const d of draws) d(j); };
  at(still ?? 0);
  svg.pose = at;
  return svg;
}

const ease = (x) => x < .5 ? 2 * x * x : 1 - (2 - 2 * x) ** 2 / 2;
/** Position in the movement at time t (ms): up in 1.2 s, hold, back in 1.6 s, hold. */
export function phase(t) {
  const c = t % 3600;
  return c < 1200 ? ease(c / 1200) : c < 1600 ? 1 : c < 3200 ? 1 - ease((c - 1600) / 1600) : 0;
}

/** The drawing with a pause button. Who asked for less motion sees the start and the end next to each other. */
export function movingFigure(key, muscles, { label, play, pause, start, end }) {
  if (!FIGURES[key]) return null;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches)
    return h("div", { class: "sf-pair" }, [[0, start], [1, end]].map(([u, text]) => h("figure", {}, figure(key, muscles, { still: u, label: `${label}: ${text}` }), h("figcaption", {}, text))));
  const svg = figure(key, muscles, { label });
  let on = true, clock = 0, last = null, seen = false;
  const button = h("button", { type: "button", class: "sf-toggle", "aria-label": pause, onclick: () => { on = !on; last = null; button.setAttribute("aria-label", on ? pause : play); button.classList.toggle("paused", !on); if (on) requestAnimationFrame(tick); } });
  const box = h("div", { class: "sf-box-wrap" }, svg, button);
  function tick(now) {
    // Leaving the page ends the loop; the first frames can come before the box is placed.
    if (!on || (seen && !box.isConnected)) return;
    seen ||= box.isConnected;
    if (last !== null) clock += Math.min(now - last, 100);
    last = now;
    svg.pose(phase(clock));
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  return box;
}
