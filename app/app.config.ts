export default defineAppConfig({
  ui: {
    colors: {
      primary: 'indigo',
      neutral: 'zinc'
    },
    // A genuine sub-`xs` button size for the tiny inline icon affordances (the
    // Appearance section resets, ColorPopover's clear button, the Shortcuts
    // reset). Nuxt UI's built-in size scale stops at `xs`; this merges a real
    // `3xs` into the button theme's `size` variant at build, so those call sites
    // use a typed `size="3xs"` instead of casting an off-scale value. The
    // compound variant gives the icon-only `square` form its tight padding.
    button: {
      variants: {
        size: {
          '3xs': {
            base: 'px-1.5 py-0.5 text-xs gap-1',
            leadingIcon: 'size-3',
            trailingIcon: 'size-3'
          }
        }
      },
      compoundVariants: [
        { size: '3xs', square: true, class: 'p-0.5' }
      ]
    }
  }
})
