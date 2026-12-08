// Formula on a slide: LaTeX → SVG by MathJax 4 (New Computer Modern font, Cyrillic included).
// Glyphs become paths, so the picture looks the same everywhere without fonts. On the slide a
// formula is a plain image (media `formula-<hash>.svg`); the LaTeX and color ride along in the
// object (`formula`) so the editor can reopen it. The lesson clients need nothing special.
// No DOM here: the lesson generator (node) can use renderFormula too.
import { mathjax } from '@mathjax/src/js/mathjax.js'
import { TeX } from '@mathjax/src/js/input/tex.js'
import { SVG } from '@mathjax/src/js/output/svg.js'
import { liteAdaptor } from '@mathjax/src/js/adaptors/liteAdaptor.js'
import { RegisterHTMLHandler } from '@mathjax/src/js/handlers/html.js'
import { MathJaxNewcmFont } from '@mathjax/mathjax-newcm-font/js/svg.js'
import '@mathjax/src/js/input/tex/base/BaseConfiguration.js'
import '@mathjax/src/js/input/tex/ams/AmsConfiguration.js'
import '@mathjax/src/js/input/tex/newcommand/NewcommandConfiguration.js'
import '@mathjax/src/js/input/tex/textmacros/TextMacrosConfiguration.js'
import '@mathjax/src/js/input/tex/gensymb/GensymbConfiguration.js'
import '@mathjax/src/js/input/tex/cancel/CancelConfiguration.js'
import '@mathjax/src/js/input/tex/color/ColorConfiguration.js'
import '@mathjax/src/js/input/tex/mathtools/MathtoolsConfiguration.js'
import '@mathjax/src/js/input/tex/cases/CasesConfiguration.js'
import '@mathjax/src/js/input/tex/upgreek/UpgreekConfiguration.js'

export interface FormulaSpec { tex: string; color: string }
export interface RenderedFormula { svg: string; width: number; height: number }

/** px per MathJax ex: a formula comes out about as tall as the editor's default 56px text */
const EX = 26

/**
 * The font keeps rarer glyphs (Cyrillic, arrows, shapes…) in separate files, loaded when a formula
 * needs them. Node can import them by name; the editor sets a loader its bundler understands.
 */
export function setFontLoader(load: (name: string) => Promise<unknown>) {
  mathjax.asyncLoad = load
}
mathjax.asyncLoad ??= (name: string) => import(/* @vite-ignore */ name)

const adaptor = liteAdaptor()
RegisterHTMLHandler(adaptor)
const doc = mathjax.document('', {
  // no 'noerrors'/'noundefined': a mistake must surface as an error, not as red text in the picture
  InputJax: new TeX({ packages: ['base', 'ams', 'newcommand', 'textmacros', 'gensymb', 'cancel', 'color', 'mathtools', 'cases', 'upgreek'] }),
  OutputJax: new SVG({ fontCache: 'none', fontData: MathJaxNewcmFont }),
})

/** Rejects with MathJax's message on a TeX mistake */
export async function renderFormula({ tex, color }: FormulaSpec): Promise<RenderedFormula> {
  if (!tex.trim()) throw new Error('Пустая формула')
  const node = await mathjax.handleRetriesFor(() => doc.convert(tex, { display: true }))
  let svg = adaptor.outerHTML(adaptor.firstChild(node) as never)
  const err = svg.match(/data-mjx-error="([^"]*)"/)
  if (err) throw new Error(err[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'))
  const ex = (name: string) => parseFloat(svg.match(new RegExp(` ${name}="([\\d.]+)ex"`))?.[1] ?? '0')
  const width = Math.max(1, Math.round(ex('width') * EX))
  const height = Math.max(1, Math.round(ex('height') * EX))
  // fixed pixel size (an <img> needs it), color for currentColor
  svg = svg
    .replace(/ width="[\d.]+ex"/, ` width="${width}"`)
    .replace(/ height="[\d.]+ex"/, ` height="${height}"`)
    .replace(/ style="[^"]*"/, ` style="color:${color}"`)
  if (!svg.includes('xmlns="http://www.w3.org/2000/svg"')) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
  return { svg: `<?xml version="1.0" encoding="UTF-8"?>\n${svg}`, width, height }
}

/** Media name for a rendered formula: same picture → same name (identical formulas share a file) */
export async function formulaMediaName(svg: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(svg))
  return 'formula-' + [...new Uint8Array(hash).slice(0, 6)].map(b => b.toString(16).padStart(2, '0')).join('') + '.svg'
}
