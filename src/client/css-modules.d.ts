/** CSS Modules type shim (the bundle inlines the compiled class map). */
declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

/** Bundled PNG assets are inlined as data URLs by tsdown (toolbox glyph). */
declare module '*.png' {
  const source: string
  export default source
}
