# ui/

Visual layer for the WebView. All Lit components, CSS, DOM/HTML helpers.

Layout:

- **components/**: Lit web components (`<cv-icon>`, `<cv-menu>`, …)
  - **cv-transcript.ts**: the one place a list of entries is drawn (bindings, view mode, Focus
    folds): `<cv-transcript>` for a transcript beside the chat (agent detail), and
    `renderEntry`/`renderSteps`/`layoutView` for cv-app's own exchange list
- **helpers/**
  - **format.ts**: display formatting (truncate, formatDate)
- **icons.ts**: SVG icon registry (imports from `icons/*.svg`)
- **icons/**: one `.svg` file per icon (loaded by esbuild via
  `loader: { '.svg': 'text' }`)
- **styles/** *(coming next)*: global CSS files reused across components

## Rule

`ui/` may freely import from `core/`. The reverse is forbidden: see
`eslint.config.js`. The architectural direction is `ui → core`.
