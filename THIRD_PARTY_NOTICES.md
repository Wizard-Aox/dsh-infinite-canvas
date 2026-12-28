# Third-Party Notices

## Upstream project

`dsh-infinite-canvas` is a community-modified fork of
[dickpy/dsh-imagegen](https://github.com/dickpy/dsh-imagegen) v1.27.2
(commit `90a2fce`), licensed under the Apache License 2.0. The upstream
license text is retained in [LICENSE](LICENSE). See [NOTICE](NOTICE) for a
summary of modifications made by this fork.

## Bundled prompt snapshots

Earlier upstream snapshots bundled prompt-example datasets under
`src/templates/` (yang0/handraw-style, andy7076/image_prompt and
EvoLinkAI/awesome-gpt-image-2-prompts). This fork has removed that template
subsystem and its bundled datasets; no third-party prompt snapshots are
distributed in this package.

## Runtime dependencies

Third-party packages declared in `package.json` (for example
`@deepseek-ai/schemastery` and `lucide-react`) remain under their respective
licenses and are not relicensed by this project.

## Toolbox icon

The canvas dock's toolbox glyph is derived from the white transparent
`toolbox.png` icon by **delapouite** on
[game-icons.net](https://game-icons.net/), licensed under
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). The plugin uses its
alpha silhouette as a `currentColor` mask so the icon follows the active theme.
