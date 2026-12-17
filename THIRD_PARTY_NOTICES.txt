# Third-party notices

## User-requested local character preview (0.1.1)

DeepSeek character art: Betterlol/dafeiyu-sprites, linked by the user through https://www.bilibili.com/opus/1256007518701748240 . Upstream https://github.com/Betterlol/dafeiyu-sprites currently states that no explicit asset license is provided. Source attribution is retained. This update uses the assets for the requested local preview, with no claim of MIT licensing or permission for public redistribution; these assets have not been publicly published by this update.

The 0.6.0 local build also includes `actions-v1.webp`, a user-approved four-pose derivative generated from that local reference (sleep/read/grab/touch). Provenance and exact hashes are recorded in `assets/characters/action-study.json` and `source-hashes.json`. It has the same local-only distribution boundary; the public code installer contains no character bitmap data.

This package is a private coursework extension (`UNLICENSED`); that package metadata does not change the licenses of third-party components. The SVG implementation is reused from this repository. The production JavaScript bundles contain code from the following MIT-licensed dependencies.

## @xmldom/xmldom 0.9.12 — MIT

Used by the existing SVG codec and by RSS/Atom source parsing.

Copyright 2019 - present Christopher J. Brody and other contributors, as listed in: https://github.com/xmldom/xmldom/graphs/contributors
Copyright 2012 - 2017 @jindw <jindw@xidea.org> and other contributors, as listed in: https://github.com/jindw/xmldom/graphs/contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## zod 4.6.7 — MIT

Used for the native Typert wire schemas.

MIT License

Copyright (c) 2025 Colin McDonnell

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

## Runtime dependencies supplied separately

- **TypeScript 7.0.2** is a development-only build/type-check dependency under Apache License 2.0; it is not shipped as a Whale Haven runtime dependency.
- **DSH / Cordis SDK packages** and **React** are external host/peer dependencies. They are not included in these JavaScript bundles and retain their upstream licenses and notices in the Desktop installation or installed packages.

Build and test tools, including esbuild and type declaration packages, are development dependencies rather than bundled runtime implementations. Refer to the lockfile and the individual installed packages for their complete dependency versions and notices.

## Three.js 0.187.0 — MIT

Bundled only into the lazy scene chunk; original geometric room/furniture are authored in this repository, not copied from the reference template.

The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## Open-Meteo forecast data

Automatic Shanghai tomorrow forecasts are fetched from [Open-Meteo](https://open-meteo.com/) at runtime; no forecast dataset or API implementation is bundled. The UI attributes the data to Open-Meteo and links [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Scene mapping and reminders are local adaptations, not official alerts. See the provider's [licence](https://open-meteo.com/en/licence), [terms](https://open-meteo.com/en/terms) and [API documentation](https://open-meteo.com/en/docs). The free endpoint is for non-commercial use; this course/local demonstration uses at most three attempts per Shanghai date per installation and stops after one saved success. Commercial deployments must arrange the provider's appropriate service.

## PDF 文字提取

unpdf 2.2.3（MIT，https://github.com/unjs/unpdf）封装 PDF.js 6.5.438（Apache-2.0，https://github.com/mozilla/pdf.js）。本插件仅在本机独立 worker 提取文字；不执行文档动作、不访问远端字体资源。许可证全文随安装包的 `lib/licenses/` 提供。PDF 图片及扫描文字尚不提供 OCR。
