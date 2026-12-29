# SillyBunny Project Direction

## Table of Contents

- [What Is SillyBunny?](#what-is-sillybunny)
- [Vision](#vision)
- [Project Goals](#project-goals)
- [Design Philosophies](#design-philosophies)
- [Core Principles](#core-principles)
- [The Layered Shell](#the-layered-shell)
- [Program Structure](#program-structure)
- [Anti-patterns](#anti-patterns)
- [Anti-references](#anti-references)
- [Accessibility & Inclusion](#accessibility--inclusion)
- [Non-goals](#non-goals)
- [Direction](#direction)

---

## What Is SillyBunny?

SillyBunny is an AI roleplay and storywriting client forked from SillyTavern, with an improved desktop and mobile UI and UX, dedicated human interface guidelines based on GNOME and Libadwaita, improved performance from Bun and database optimisations, and various modern features that take advantage of agentic pipelines. It is an unofficial fork of SillyTavern, and inherits upstream's features and modularity, alongside its vast extension ecosystem.

## Vision

The main content surrounding a character card and its interactions is SillyBunny's primary focus. We keep distractions from this content to a minimum so the user can focus purely on what's important - direct access to their roleplay or story. Powerful configuration and customisation are readily available to the end user; they simply stay out of the way in easy-to-navigate menus unless the user explicitly requests them.

This distraction-free environment is a high priority for the project. We design the UI and UX to serve it through a strictly defined layered shell (see [The Layered Shell](#the-layered-shell)), where each layer shows the next only when the user asks for it.

---

## Project Goals

We've developed SillyBunny with a few primary goals in mind:

1. **Intuitive by default; powerful when needed.** We designed SillyBunny to be simple to understand and intuitive to use by default, and we hide most of the complex settings away from the default workspace. We implement sane defaults following curated human interface guidelines (HIG) inspired by the GNOME project to keep your focus on the main chat window. Our graphical shell best embodies this philosophy by staying out of your way until you need to access something.
2. **A focus on roleplay and storytelling.** SillyBunny has a more opinionated purpose than upstream SillyTavern. Our goals align closely with the creative writing scene for models, and the fork's general direction aims at that use case. We facilitate this with pre-bundled tutorials, presets, extensions, and character cards designed to get you started with LLM creative writing in fun ways.
3. **Modernised features.** We aim to constantly implement new and interesting features that can take advantage of modern models and a strong, agentic pipeline. We focus the program on new features that would otherwise be unfeasible to implement as an upstream extension, alongside extension-friendly features that would be better built into the default UX.
4. **Better performance.** SillyBunny uses Bun as its primary runtime, which generally offers better performance and faster startup times than Node.js. Additionally, SillyBunny has many performance and database optimisations that scale strongly with larger character libraries. Node.js is still supported for redundancy and compatibility, and the launchers choose it on the devices where Bun performs worse.
5. **Upstream compatibility.** We try to remain as backward-compatible with upstream SillyTavern as possible, using its solid backend work. This facilitates easy transitions and migrations from upstream. In addition, we aim to make all our new features as broadly compatible as possible with models of all sizes, not just frontier, state-of-the-art models. We fully account for smaller local models.

---

## Design Philosophies

SillyBunny embodies two distinct design philosophies:

**Simple and intuitive** — SillyBunny prioritises simplicity and a focused experience, teaching a user muscle memory through consistent effort. This means anticipating user mistakes, having a consistent design flow that a user can memorise, and eliminating unnecessary interruptions. Each view has at most one suggested or destructive action, and reveals more through progressive disclosure. This provides an intuitive environment for the user while remaining distraction-free. A user should not need to rely on tutorials or easy mode toggles to navigate the shell and do their work.

**Powerful when called for** — If a user wishes to, they can open vast configuration that's just an easy click away. This allows for maximum flexibility and malleability for the power user, without removing established features. Configuration exists only if the user requests it. Upstream compatibility with the vast SillyTavern extension ecosystem allows a user further customisation and feature sets that are outside the main experience.

Interface patterns follow the [GNOME Human Interface Guidelines](https://developer.gnome.org/hig/guidelines.html). [DESIGN.md](DESIGN.md) holds more detailed rules and records every place SillyBunny deviates from them.

---

## Core Principles

### 1. Main content is the focus
The main interactive window must remain uninterrupted during active use. Configuration panels, extra toolbars, and utility panes never compete for the user's attention unless the user opens them. Navigation sidebars and split views follow the GNOME HIG. The shell recedes while the user is interacting with the main window.

### 2. Progressive disclosure
The default state is minimal, themeable, and legible. We layer complexity across four defined navigation levels (see [The Layered Shell](#the-layered-shell)). Each layer reveals the next only on deliberate user input. Configuration opens from the top bar, stays open only while the user wants it, and remains out of the primary view at all other times.

### 3. Hidden by default, not buried
All configuration must be discoverable on intent. Every power feature must have a clear, learnable entry point. If a user must already know a feature exists to find it, it is buried, not hidden.

### 4. Desktop and mobile cross-compatibility
All gestures, placements, and patterns throughout the app should remain consistent across desktop and mobile. Touch-first affordances must not degrade the desktop experience, and vice versa.

### 5. Distraction-free environment
The shell is a neutral and distraction-free environment. We express UI identity through typography, spacing, SillyBunny branding, and encouraging wording in onboarding, tutorials, and the built-in assistants — not through visual noise or decorative motion. Controls and settings use short, neutral wording, as the GNOME HIG asks. The end user can customise this default shell (colours, CSS, layout) as they see fit.

### 6. Respect the user's setup
Non-destructive and reversible. SillyTavern-compatible config, extensions, presets, and character data must survive by default. An action that destroys something offers Undo where it can, and asks for confirmation where it cannot.

---

## The Layered Shell
**Layer 1:** The main chat window, where configuration stays hidden from the user. The main content takes up the majority of the screen. A bottom bar exists for quick and easy access to interface with the main window, no matter the selected mode.

**Layer 2:** Top bar, always visible. Navigation buttons, accessible through buttons located in a top bar element. They are in order:
Left:
- Backend - for interfacing with the connected model backend and configuration. Settings here should belong to a global preset.
- Customize - for changing the graphical shell and SillyBunny configuration. User-created extensions also reside here. Settings here are independent of each other.
- Global search - allows the user to find any setting, agent, character, group, World Info entry, or persona without needing to hunt through menus. Every word of the query must match.
- User configurable quick access buttons, up to three. Desktop only.

Middle:
- Title display - defaults to showing the current character name, and reads "SillyBunny" while no chat is open. The user can change what it shows. Opens the notification centre.

Right:
- Extension buttons - a slot where extensions place their own buttons.
- User configurable quick access buttons, up to three. Desktop only. Quick access buttons that do not fit the bar move into a menu.
- Mode switcher - allows the user to switch between the different interaction modes for their character cards, Roleplay and Conversation. This toggle affects the main output's current goal.
- Home - for accessing the program's home menu, launchpad guidance, and tutorials.
- Characters - for interfacing with the character cards you use in the program.

**Layer 3:** A full-screen page that corresponds to the chosen top bar button. Backend and Customize share one consistent settings view, with a settings-specific search, header and title descriptions, and a sidebar of organised sub-tabs for each category. On mobile, the sidebar becomes a list that opens each sub-tab as its own page with a Back button. Home and Characters open pages of their own.

**Layer 4:** Main settings content that takes up most of the settings page. The focus shifts here when the user selects a specific sub-tab from the sidebar.

---

## Program Structure

**Runtime** — Bun is the primary runtime, and SillyBunny supports Node.js with full parity: no feature may depend on a Bun-only API without a Node.js fallback. The launchers choose the runtime for the device. They use Node.js on macOS, ARM devices, and Termux, where Bun uses more CPU while idle, and you can force either runtime. The Android app bundles both runtimes and uses Bun by default.

**Server and browser** — The server lives in `src/` and the browser code in `public/`. Maintenance scripts are in `scripts/`, bundled content and install-time defaults in `default/`, the unit and end-to-end tests in `tests/`, and the Android app in `android/`.

**SillyBunny and upstream code** — SillyBunny's own behaviour lives in self-contained files beside upstream SillyTavern's code. We mark every change to an upstream file in the code and record it in the [upstream touch ledger](UPSTREAM-TOUCH-LEDGER.md), so that syncs with upstream stay manageable (see [UPSTREAM-SYNC.md](UPSTREAM-SYNC.md)).

**Modes** — You can use a character card in two modes. Roleplay is the default, classic character-driven chat. Conversation is a messenger-style workspace with its own conversation list. Switching modes deletes nothing.

**In-chat agents** — Smaller model tasks that complement the main generation. An agent runs before a reply, after it, or beside it as a companion. You configure agents under Backend, and bundled templates provide a starting point.

**Extensions** — A set of extensions ships with the program. Third-party extensions, including those written for SillyTavern, install through git from Customize.

**Bundled content** — Presets, themes, and character cards ship with a fresh install. The built-in assistants, Assistant Reisen and Assistant Tewi, answer questions about the program from the SillyBunny Lexicon, a lorebook that describes its features and settings (see [LEXICON.md](LEXICON.md)).

**Installs** — SillyBunny installs as a git checkout through the bootstrap installer, as a container image, or as the Android app (see [INSTALLATION.md](INSTALLATION.md)).

---

## Anti-patterns

These are explicit violations of the principles above, and of the GNOME HIG guidance named beside each. Revise any contribution that introduces one before merge.

**UI creep** — Configuration panels, extra toolbars, or utility panes in the primary viewport during active use. The HIG asks an app not to overwhelm people with too many elements at once (HIG Design Principles), so we should not show any config element that the user did not explicitly open. Navigation sidebars and split views that follow the GNOME HIG are not UI creep.

**Configuration sprawl** — Presenting a wall of options to a new or returning user. Each view has one clear subject and an amount of content that is easy to digest (HIG Navigation). Further options should only appear because the user explicitly seeks them out.

**Nested menu spiral** — Sub-menus that spawn further sub-menus, or pages nested more than one level deep below a view (HIG Menus, Navigation). If something cannot fit within four layers, we must find a different solution.

**Bottom bar bloat** — Defaulting new quick-access actions into the bottom bar without justification for their inclusion. Frequently used actions stay close at hand and less important ones further away (HIG Design Principles), so the bar has a finite default budget. Keep a careful constraint on additions, while not removing anything established unless we explicitly call for it.

**Needless interruption** — Dialogs, notifications, or prompts that the user did not ask for and that need no decision from them. The HIG asks an app to respect people's time and attention (HIG Design Principles). A destructive action offers Undo where the user can undo it, and asks for confirmation only where they cannot (HIG Dialogs).

**Decorative motion** — Motion that has no navigational purpose and is not user-controllable. Motion should orient the user through disclosure and state changes; an illustration may move in place, because the art is content. Nothing flashes or blinks (HIG UI Styling), and all motion must be reducible by user preference.

**Inconsistent patterns across contexts** — Different gestures, placements, wording, or flows for the same action in different parts of the app, mobile and desktop included. Consistency is what lets a user build muscle memory, and it reduces what they need to remember (HIG Design Principles).

**Silent breaking changes** — Defaults or migrations that overwrite or invalidate an existing user's SillyTavern-compatible config, extensions, or presets without warning and a clear recovery path.

## Anti-references

These are aesthetic and behavioural traps to avoid. Revise any contribution that leans into one before merge.

**Generic SaaS polish** — Interchangeable, algorithmically-safe styling with no established character. Neutral design is the goal, but not at the expense of removing character.

**Sterile upstream-clone blandness** — Inheriting SillyTavern's look wholesale with no intentional identity of our own.

**GNOME in looks only** — Borrowing Libadwaita's colours, corners, and spacing without the behaviour the HIG describes: its navigation, keyboard model, feedback patterns, and writing style. A surface that looks like GNOME and behaves differently breaks the muscle memory the shell is meant to teach.

**Mystery meat navigation** — Hiding essential main-content controls behind unlabelled icons or unexplained affordances. Every top bar control has a tooltip, and a tooltip never carries essential information on its own (HIG Tooltips). Configuration may be hidden; the controls a user needs to interact with the main window may not be.

**Desktop-only assumptions** — Layouts, inputs, or interactions that presume a mouse, a keyboard, or a large viewport. A design must be easy to use with the full range of pointing devices (HIG Pointer & Touch): nothing surfaces exclusively on hover, which is unreachable on touch, and a control that only some devices have is never the only way to do something.

**iOS WebKit fragility** — Relying on browser behaviour that breaks on Safari/WebKit, including unsafe viewport assumptions and fragile fixed-position layering.

## Accessibility & Inclusion

Accessibility is a baseline expectation, not an afterthought. The GNOME HIG treats good design and accessibility as mutually reinforcing, and asks an app to accommodate different physical abilities, cultures, and devices (HIG Design Principles, Accessibility). Revise any contribution that fails one of these before merge. [DESIGN.md](DESIGN.md) holds the exact values.

**Accessible names** — Every control carries a short, descriptive accessible name that a screen reader can read aloud, not a visual-only cue.

**Keyboard** — Every action is possible with the keyboard alone, using the standard navigation keys, and focus states are always visible.

**Pointer and touch** — Every target is large enough to work comfortably with a finger and with low pointer precision. Nothing essential depends on hover.

**Contrast** — Text targets WCAG AA contrast, and every surface stays usable in a high-contrast or forced-colours mode.

**Colour is never the only signal** — Any information that colour carries also appears as text, an icon, shape, or position.

**No flashing or blinking** — Flashing and blinking elements can harm people who are susceptible to visually-induced seizures.

**Purposeful, reducible motion** — Motion should be purposeful, lightweight, and respect reduced-motion settings.

**Resilient layouts** — Tolerate large text, long labels, localisation, zoom, and narrow windows.

**Translatable wording** — Interface text is short and neutral, and each sentence is one string, so that translators can translate it whole.

**Mobile and WebKit parity** — Mobile compatibility, including iOS WebKit, is a first-class concern. Avoid fragile fixed-position layering, unsafe viewport assumptions, and scroll/focus patterns known to misbehave on Safari.

**HIG accessibility tests** — Test with a high-contrast or forced-colours mode, large text, the keyboard alone, a screen reader, and an on-screen keyboard, as the GNOME HIG asks.

---

## Non-goals

- Replacing or fully diverging from SillyTavern's data formats, extension APIs, or character/preset schemas.
- Using any runtime other than Bun or Node.js. The program must support SillyTavern's extensive extension ecosystem.
- Reducing user customisation; the shell ships with defaults but customisation is a first-class feature.
- Reducing option count in the name of simplicity. We achieve simplicity through organisation and disclosure, not removal, unless we provide a direct alternative.

## Direction

We judge new work against the goals and principles above before anything else. A feature belongs in SillyBunny when it serves roleplay or storywriting, keeps the main content uninterrupted, fits within the layered shell, works on desktop and mobile alike, stays compatible with SillyTavern data and extensions, and remains usable with smaller local models.

SillyBunny keeps following upstream SillyTavern through upstream syncs, and we review its design documents whenever the GNOME project updates its HIG or Libadwaita.
