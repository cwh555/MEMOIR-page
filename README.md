# MEMOIR: Region-Level Graph Memory for Long-Term Video Object Segmentation

**Project page: <https://cwh555.github.io/MEMOIR-page/>**

Wu Hsueh Chen<sup>1</sup>, Bor-Jiun Lin<sup>1</sup>, Chien-Yao Wang<sup>2</sup>, Chun-Yi Lee<sup>1</sup>
<br><sup>1</sup>National Taiwan University, <sup>2</sup>Institute of Information Science, Academia Sinica
<br>ICLR 2027 · Code: <https://github.com/cwh555/MEMOIR>

This repository holds the project page. The method itself lives in the
[code repository](https://github.com/cwh555/MEMOIR).

## In short

- **Problem.** SAM 3 reads only its first frame and a few recent ones, so a target that stays away long enough is
  gone from its memory when it returns.
- **Idea.** MEMOIR keeps SAM 3's own memory tokens as region nodes in a spatio-temporal graph and reads them back
  only where recent memory fails, within fixed node and token budgets.
- **Result.** +8.9 reappearance J&F after more than 8 s away, and better than SAM 3 on all four reappearance splits.
  No training; the base model is unchanged.

## What is on the page

- **Video results**: SAM 3 and SAM 3 + MEMOIR side by side on the same videos, with the per-frame score and the
  spans where the target is out of view.
- **How it works**: the three parts of MEMOIR (store regions, route-retrieve-read, keep it bounded), with
  interactive panels on why regions make better memory nodes, what each method can still reach after a long
  absence, and how memory stays bounded on the longest LVOSv2 video.
- **Inside the memory**: a 3D replay of MEMOIR's graph memory, recorded while it tracked the dancer of the paper's
  Fig. 1. Play it, scrub to any frame, or follow the guided tour through the moment she returns.
- **Results**: benchmark tables and charts, including ablations and other long-term memory designs on SAM 3.

The page works in current desktop and mobile browsers; the 3D replay needs WebGL.

## Viewing it offline

Clone the repository and serve the folder with any static server that supports HTTP range requests, for example:

```bash
npx http-server .
```

then open the address it prints. (Opening `index.html` directly works too, except for the 3D replay.)

## Citation

```bibtex
@inproceedings{chen2027memoir,
  title     = {{MEMOIR}: Region-Level Graph Memory for Long-Term Video Object Segmentation},
  author    = {Chen, Wu Hsueh and Lin, Bor-Jiun and Wang, Chien-Yao and Lee, Chun-Yi},
  booktitle = {International Conference on Learning Representations (ICLR)},
  year      = {2027}
}
```

## Acknowledgements

Video frames come from the SA-V and LVOSv2 benchmarks and are shown for research purposes. The 3D replay uses
[three.js](https://threejs.org/) (MIT). Page layout inspired by the
[Nerfies](https://github.com/nerfies/nerfies.github.io) project page.

Maintaining the page (adding videos, regenerating data, cache busting): see [tools/README.md](tools/README.md).
