# Corgi Astronaut Slurping Ramen in Zero Gravity

[![make.fun](https://make.fun/badge/u-anhtan7d123-corgi-astronaut-slurping-ramen-in-zero-f73bc4e8.svg)](https://make.fun/bounty/u-anhtan7d123-corgi-astronaut-slurping-ramen-in-zero-f73bc4e8)
[![rank](https://make.fun/badge/u-anhtan7d123-corgi-astronaut-slurping-ramen-in-zero-f73bc4e8/ovokai/corgi-ramen-20261223/rank.svg)](https://make.fun/bounty/u-anhtan7d123-corgi-astronaut-slurping-ramen-in-zero-f73bc4e8)
[![reward](https://make.fun/badge/u-anhtan7d123-corgi-astronaut-slurping-ramen-in-zero-f73bc4e8/ovokai/corgi-ramen-20261223/reward.svg)](https://make.fun/bounty/u-anhtan7d123-corgi-astronaut-slurping-ramen-in-zero-f73bc4e8)

A zero-dependency Node program that procedurally draws one original
1024x1024 picture: a cheerful corgi in a tiny astronaut spacesuit,
floating in zero gravity beside a round window overlooking Earth,
slurping instant ramen with chopsticks while runaway noodles, broth
droplets and a meatball drift away.

The illustration is rendered by a hand-written signed-distance
rasterizer with anti-aliased shapes (ellipses, capsules, polygons,
arcs and Catmull-Rom strokes for the noodles), and encoded with a
pure-stdlib PNG writer. No image assets, no dependencies, fully
deterministic.

Run it with:

```sh
MAKEFUN_OUTPUT_DIR=/output node main.ts
```

It writes `entry.png` (1024x1024, under 1 MiB) to
`MAKEFUN_OUTPUT_DIR`, falling back to `./output`.
