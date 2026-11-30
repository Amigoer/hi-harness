# hi harness website

The landing page is maintained in `index.html` with English and Simplified Chinese text in `copy.json`. Its illustrations, font, styles and interactive demo are in `assets/`. The homepage and docs share the product mark in `assets/brand.png`. Demo avatars and desktop companion illustrations use the poster, working and waiting frames from the [default companion](../plugins/pets/xiaohai/pet.json). The Inter font license is included in the stylesheet. The header controls in `controls/` are shared with both editions of the [documentation](../docs/README.md).

## Preview or publish manually

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm site:build
python3 -m http.server 8080 --directory dist/site
```

Open [the English homepage](http://localhost:8080/), [中文首页](http://localhost:8080/zh/), [English docs](http://localhost:8080/docs/) or [中文文档](http://localhost:8080/docs/zh/). The language menu switches the current homepage or documentation article and keeps its section. The homepage and docs link to each other in the current language.

For a manual release, upload the contents of `dist/site/` as one static site at the web root. It includes the homepage, its assets and both documentation editions. Keep the server's connection details and credentials outside this repository.
