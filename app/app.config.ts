export default defineAppConfig({
  ui: {
    colors: {
      primary: 'green',
      neutral: 'zinc'
    },
    // Hook class for the Themes → Loader "skeletons" setting: useAppearance stills
    // every `.nexow-skeleton` when the user picks Static (see emitStructuralRules).
    skeleton: {
      base: 'nexow-skeleton'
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
    },
    // Stacking above UiModal (overlay z-[120] / content z-[130]):
    //   popover/menu/tooltip/select → z-[140]
    //   toaster                     → z-[150]
    // Nuxt UI's defaults sit far below the modal layer, so a menu opened from
    // inside a modal rendered BENEATH it (invisible; dismiss layer ate clicks —
    // found by the headless verify run on the Explore post modal's overflow
    // menu), and toasts from modal actions were covered by the modal itself.
    // The same trap hit USelect in ShareAssetModal (category "Monitoring" never
    // appeared to open). Menus close on outside interaction anyway, so a global
    // raise is safe.
    dropdownMenu: {
      slots: {
        content: 'z-[140]'
      }
    },
    popover: {
      slots: {
        content: 'z-[140]'
      }
    },
    tooltip: {
      slots: {
        content: 'z-[140]'
      }
    },
    select: {
      slots: {
        content: 'z-[140]'
      }
    },
    selectMenu: {
      slots: {
        content: 'z-[140]'
      }
    },
    toaster: {
      slots: {
        // Above modal content (130) and the popover layer (140).
        viewport: 'z-[150]'
      },
      variants: {
        position: {
          'bottom-left': {
            viewport: 'left-5 sm:left-15'
          }
        }
      }
    },
    // Glassy toasts — translucent panel matching modal-glass (see main.css).
    toast: {
      slots: {
        root: 'toast-glass nexow-toast-root relative group overflow-hidden bg-transparent shadow-none ring-0 rounded-xl p-4 flex gap-2.5'
      },
      variants: {
        color: {
          primary: { icon: 'text-primary' },
          secondary: { icon: 'text-secondary' },
          success: { icon: 'text-success' },
          info: { icon: 'text-info' },
          warning: { icon: 'text-warning' },
          error: { icon: 'text-error' },
          neutral: { icon: 'text-highlighted' }
        }
      }
    },
    // Glassy modals — translucent panel + soft blurred backdrop, matching AuthModal.
    modal: {
      slots: {
        overlay: 'nexow-modal-overlay fixed inset-0',
        content: 'modal-glass bg-transparent divide-y divide-default/50 flex flex-col focus:outline-none',
        header: 'flex items-center gap-1.5 p-4 sm:px-6 min-h-(--ui-header-height)',
        wrapper: '',
        body: 'flex-1 p-4 sm:p-6',
        footer: 'flex items-center gap-1.5 p-4 sm:px-6',
        title: 'text-highlighted font-semibold',
        description: 'mt-1 text-muted text-sm',
        close: 'absolute top-4 end-4'
      },
      variants: {
        transition: {
          true: {
            overlay: 'data-[state=open]:animate-[fade-in_200ms_ease-out] data-[state=closed]:animate-[fade-out_200ms_ease-in]',
            content: 'data-[state=open]:animate-[scale-in_200ms_ease-out] data-[state=closed]:animate-[scale-out_200ms_ease-in]'
          }
        },
        fullscreen: {
          true: {
            content: 'inset-0 rounded-none border-0 shadow-none'
          },
          false: {
            content: 'w-[calc(100vw-2rem)] max-w-lg rounded-2xl ring-0 shadow-none overflow-hidden'
          }
        },
        overlay: {
          true: {
            overlay: 'bg-black/80 sm:bg-black/50 backdrop-blur-md'
          }
        },
        scrollable: {
          true: {
            overlay: 'overflow-y-auto',
            content: 'relative'
          },
          false: {
            content: 'fixed',
            body: 'overflow-y-auto'
          }
        }
      },
      compoundVariants: [
        {
          scrollable: true,
          fullscreen: false,
          class: {
            overlay: 'grid place-items-center p-4 sm:py-8'
          }
        },
        {
          scrollable: false,
          fullscreen: false,
          class: {
            content: 'top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 max-h-[calc(100dvh-2rem)] sm:max-h-[calc(100dvh-4rem)] overflow-hidden'
          }
        }
      ]
    }
  }
})
