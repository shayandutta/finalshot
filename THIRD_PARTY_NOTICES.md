# Third-party notices

## ViMax (HKUDS/ViMax)

Parts of frameloop's planner prompts and agent structure are adapted from ViMax
(https://github.com/HKUDS/ViMax), used under the MIT licence. Files carrying adapted text say so in
their header comment (currently `packages/llm/src/prompts/shotlist.ts`).

```
MIT License

Copyright (c) 2025

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Finishing models (A7, `modal/frameloop_finish.py`, off by default)

Run server-side on the user's own Modal account; weights are downloaded from their official release
links into a Modal Volume, not redistributed with frameloop. See `docs/A7_FINISHING.md`.

- **Real-ESRGAN** (https://github.com/xinntao/Real-ESRGAN), weights `RealESRGAN_x2plus.pth` (v0.2.1
  release) and `realesr-general-x4v3.pth` / `realesr-general-wdn-x4v3.pth` (v0.2.5.0 release): BSD
  3-Clause, Copyright (c) 2021, Xintao Wang. `modal/finish_core.py` rewrites the `SRVGGNetCompact`
  architecture (Real-ESRGAN, BSD-3) and basicsr's `RRDBNet` (https://github.com/XPixelGroup/BasicSR,
  Apache-2.0). Upscaling is off by default.
- **Practical-RIFE** (https://github.com/hzwer/Practical-RIFE), code at commit bbfd2ea and the 4.26
  weights from its README: MIT, Copyright (c) 2021 hzwer ("The content of these links is under the
  same MIT license as this project").

## Studied, not shipped

OpenMontage (AGPL-3.0) and HoloCine (CC BY-NC-SA 4.0) are studied in `vendor-study/` (gitignored)
for internal research and bake-off experiments only. None of their code, prompts or weights is in
`apps/` or `packages/`.
