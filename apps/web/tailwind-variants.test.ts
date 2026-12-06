// @vitest-environment node
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import { describe, expect, it } from 'vitest'

/**
 * group-* and peer-* variants go through Tailwind's `:merge` placeholder. The hardened
 * postcss-selector-parser pinned in the root overrides made Tailwind drop those rules without an
 * error, so every such class silently did nothing (patches/tailwindcss@3.4.17.patch fixes it).
 */
async function css(classes: string): Promise<string> {
  const result = await postcss([
    tailwind({ content: [{ raw: `<div class="${classes}"></div>`, extension: 'html' }] }),
  ]).process('@tailwind utilities;', { from: undefined })
  return result.css
}

describe('Tailwind relational variants', () => {
  it('generates group and peer variants', async () => {
    const output = await css('group-open:rotate-180 group-hover:underline peer-checked:block')
    expect(output).toContain(String.raw`.group[open] .group-open\:rotate-180`)
    expect(output).toContain(String.raw`.group:hover .group-hover\:underline`)
    expect(output).toContain(String.raw`.peer:checked ~ .peer-checked\:block`)
  })
})
