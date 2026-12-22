---
name: sb-ui
description: Build, change or review SillyBunny's interface - layout, CSS, markup, components, lists and editors, settings pages, dialogs, menus, sheets, side panels, toasts, motion, theme colours, keyboard use, accessibility and the phone layout. Use for any visible change in core or in a bundled extension, also a small style fix. Not for wording alone (sb-ui-text).
---

# Interface Design

Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. Where a control may live: [docs/PRODUCT.md § Core Principles](../../../docs/PRODUCT.md#core-principles), [The Layered Shell](../../../docs/PRODUCT.md#the-layered-shell), [Anti-patterns](../../../docs/PRODUCT.md#anti-patterns) and [Accessibility & Inclusion](../../../docs/PRODUCT.md#accessibility--inclusion).
2. The pattern: the section of [docs/DESIGN.md § 8. Components](../../../docs/DESIGN.md#8-components) for each surface and control that you change, for example [Dialogs](../../../docs/DESIGN.md#dialogs), [Menus and Popovers](../../../docs/DESIGN.md#menus-and-popovers), [Boxed Lists and Rows](../../../docs/DESIGN.md#boxed-lists-and-rows), [Pages and Sidebars](../../../docs/DESIGN.md#pages-and-sidebars) or [Toasts](../../../docs/DESIGN.md#toasts).
3. The values: [Colours](../../../docs/DESIGN.md#2-colours), [Typography](../../../docs/DESIGN.md#3-typography), [Layout](../../../docs/DESIGN.md#4-layout), [Elevation](../../../docs/DESIGN.md#5-elevation), [Shapes](../../../docs/DESIGN.md#6-shapes) and [Motion](../../../docs/DESIGN.md#7-motion), then [Do's and Don'ts](../../../docs/DESIGN.md#9-dos-and-donts). [docs/DESIGN.json](../../../docs/DESIGN.json) is the companion of `docs/DESIGN.md` and follows it.
4. For a feature that has its own rules: its section of [docs/FEATURE-DESIGN-RULES.md](../../../docs/FEATURE-DESIGN-RULES.md).
5. For a dialog, a menu, a sheet or a side panel: [docs/DIALOGS.md § Choosing a Tier](../../../docs/DIALOGS.md#choosing-a-tier), the section for that surface, and [Breakpoints](../../../docs/DIALOGS.md#breakpoints).
6. For a stylesheet: [docs/FRONTEND-BUILD.md § Stylesheet Cache Keys](../../../docs/FRONTEND-BUILD.md#stylesheet-cache-keys) and [Composed Stylesheets](../../../docs/FRONTEND-BUILD.md#composed-stylesheets).
7. [docs/CONTRIBUTING.md § Code Rules](../../../docs/CONTRIBUTING.md#code-rules): markup and styles in an upstream-origin file, `-webkit-` companions, desktop and mobile. For the ledger entries of such a file, search [docs/UPSTREAM-TOUCH-LEDGER.md](../../../docs/UPSTREAM-TOUCH-LEDGER.md) for its path.
8. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then the lesson files that its table names for your paths.
9. For visible text: `sb-ui-text`.

## Steps

1. Name each surface and control that you change. Find its pattern (Read 2) and its feature rules (Read 4).
2. Check its place in the shell (Read 1).
3. Build it from the pattern (Read 2) with the documented values (Read 3). For a dialog, a menu, a sheet or a side panel, use the shared code that Read 5 names.
4. For a stylesheet, edit the part and not the composed sheet, then run `npm run stamp:css` (Read 6).
5. Check the change against the lessons (Read 8).
6. Test it as `sb-testing` says, then do the checks for a UI change in [docs/CONTRIBUTING.md § Checks Before You Open It](../../../docs/CONTRIBUTING.md#checks-before-you-open-it): widths, themes and screenshots.
7. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish).
