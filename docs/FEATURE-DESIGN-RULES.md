# Feature-Specific Design Rules

Design rules that apply to one named feature of SillyBunny. [DESIGN.md](DESIGN.md) states the patterns and [PRODUCT.md](PRODUCT.md) describes the shell; this page adds only what is particular to a feature, so a rule that a pattern already gives is not repeated here. Where a rule here differs from `DESIGN.md`, `DESIGN.md` is right.

## Roleplay Transcript

Pattern: [Chat Transcript](DESIGN.md#chat-transcript).

- **Action row:** A coarse pointer shows Edit, then the menu button; a fine pointer shows Copy, Edit, then the menu button. Targets, the swipe arrows included, use `--sb-message-hit-size`, and icons use `--sb-message-glyph-size`; both derive from `--sb-message-icon-size`. Every chat style keeps the contract of the pattern; the mirrored user rows of Echo and Tide anchor the actions and menu to their start edge.
- **Expanded row (fine pointer):** Holding Shift while the pointer or focus is in a message expands its row to every menu action as icons, in menu section order. It stays expanded until the pointer or focus leaves the message or Escape is pressed; Shift does nothing while focus is in a text field. The menu button tooltip carries the hint "Hold shift to expand." The Expand Message Actions setting keeps every row expanded and drops the hint.
- **Keys:** The keys of the [Chat Transcript](DESIGN.md#chat-transcript) apply to `#chat`. Left and Right open and close the reasoning of the focused message and never swipe the last message; the swipe moves are the menu items Previous Swipe and Next Swipe, shown for a message that has swipes. Up from the first message drawn reaches Show More, and a load that a key started focuses the message just above the old first one. The Show More buttons answer a key as they answer a release of the pointer.
- **Message menu:** Every action that is not in the row, extension buttons included, is a menu item under the action's existing title. Sections, in order: reply actions (Delete + Add Swipe, swipe history, Narrate, Translate, image generation), copy (Copy, Screenshot, and View Avatar, which opens the zoomed picture that a click on the message's avatar opens; the avatar itself is not a Tab stop, and the item is left out where the avatar is not shown), chat structure (branch, checkpoint, hide or include), tools (Prompt, agent changes, trackers, companions, card scripts, Embed, media display), other extension buttons, then Delete alone.
- **Menu surface:** The popover stays inside the chat width. Besides the triggers of the pattern, the menu closes when a generation starts and when the chat changes.
- **Edit row:** The edit actions, in sections: Copy this message and Add a reasoning block; Move up and Move down; then Delete this message alone. Of the actions that the pattern colours with Accent, Add a reasoning block takes the soft accent (`--sb-accent-soft`), and Move up and Move down take the body colour mixed with Accent.
- **Sprite slot:** In Echo, Whisper and Ripple, the large picture slot of a character's message shows an expression sprite of the character: the current expression, or else the fallback expression, or else `neutral`. It shows the profile picture when none of the three has a sprite. The small round avatar in the name row stays the profile picture, and user, system and narrator messages keep theirs.
- **Reasoning:** The header is a libadwaita expander row: neutral raised fill, the Control radius, no border, inset focus ring. The body keeps the upstream thin left rule in the reasoning ink colour. Every message's thought-token count sits in the avatar metadata column, with the brain icon above the centred count; in Echo, Whisper, Hush and Tide above 768px, where the metadata is one line, the brain stands before the number. Its accessible name and tooltip include the count and "Thought Tokens".

## Conversation Mode

Patterns: [Chat Transcript](DESIGN.md#chat-transcript), [Pages and Sidebars](DESIGN.md#pages-and-sidebars) and [Chips](DESIGN.md#chips).

- **Layout:** A Fractal-style split view of two columns: the conversation list, an opaque sidebar (`220–280px`, `--sb-conv-sidebar-bg`: `#2e2e32` in Libadwaita dark, `#ebebed` in light), and a content column of header bar, search bar, full-width timeline (`20px` gutters) on `--sb-layer-view`, and composer on `--sb-layer-bottombar`. The list and the chat share `#sheld` from `670px` of its width. Below that, or in the mobile layout, they are full pages (`data-sb-conversation-layout="pages"`), and the list is the first page.
- **Conversation list:** Its header bar has the persona button at the start, whose menu has Switch Persona… for the [quick switcher](#quick-switcher), then New and the primary menu at the end, with no title; a search bar sits below it. Its rows sit in sections: Favorites (hidden while empty, collapsible), the folders of the persona (collapsible, each remembering whether it is open), and Conversations.
- **Conversation header and Details:** The header bar holds the avatar stack and a title button, which opens Details, then search and one menu. Details is a modal window at the Dialog tier (`640px` wide, content height) that pushes its pages (Details, Members, Chats, Media, Files, Pinned, Behaviour, Advanced, and the character profile); in the mobile layout it is a bottom sheet with the same pages. Preferences is the same window with one page. The timeline has no filter tabs: Media, Files and Pinned are pages of Details, and search is in the header bar.
- **Messages:** A group breaks on a 20-minute gap. A member of a group shows its own avatar and name. Own bubbles have no avatar (`--sb-conv-bubble-own-bg`); others have a reserved `36px` avatar slot (`--sb-conv-bubble-other-bg`). Outer corners are `18px`, attached corners `6px`. Receipts sit under the last own message of a group.
- **Pins:** A pinned message carries the Pinned mark, and the event line "You pinned a message." has Show Message and See All Pinned, which opens Details on the Pinned page. A pin made before the time was kept has the mark and no line; unpinning takes both away.
- **Reactions:** A chip shows its count from two reactions. A secondary click, Shift+F10, the Menu key or a long press on a chip lists who reacted, the user first. A message holds up to `20` distinct emoji; the user may add several, and a character adds one.
- **Toolbar:** With a pointer that can hover, a toolbar on the OSD fill (`--sb-osd-bg`) with the Control radius appears on hover or on keyboard focus (`:focus-visible` on the message or inside it, so that a tap shows nothing new), overlapping the top-end corner of the bubble of a message that has a name row, own or not (a message that continues a group has the bubble of its sender 2px above it, so its toolbar rests beside its own bubble instead, at the bubble's top, on the side away from the avatar column, and where the bubble leaves no room beside it, it overlaps the top corner of its own bubble and never the bubble above): quick reactions (the user's two latest reactions, topped up from the default six, then More Reactions, which opens the emoji chooser for the message), a divider, Reply, Edit, Copy, and the menu button. It hides the name and time it would reach. In a timeline narrower than `512px` its secondary actions leave it for the menu, and below `340px` the reactions too. Shift and Expand Message Actions expand it to every menu action. On a coarse pointer, a vertical-ellipsis trigger beside that corner (`44px` hit area) opens the menu. Compact mode shrinks the toolbar's icons on a fine pointer; its targets keep their floor.
- **Keys:** The keys of the [Chat Transcript](DESIGN.md#chat-transcript) apply to the timeline, whose messages and event lines are its items. An event line is a group, and its two buttons are Tab stops while it is the current item. The ring of a focused message is round its bubble.
- **Message menu:** Sections, in order: quick reactions (six, then More Reactions; the row in a bottom sheet never wraps, so it drops emoji from the end while a cell would be under `40px`); Reply, Edit Conversation Message, and Polish Character Message (only with the prose polisher on, and never on a user message); Copy Message, View Avatar (on a message that shows an avatar; the menu is its route for a key), Select Message, Pin Message or Unpin Message, and Branch From Here; Speak and Regenerate Message (on a character's message); then Delete Message alone.
- **Other menus:** A row of the list opens its own menu with a right-click, a long press, Shift+F10, or the Menu key (Mark as Read or Unread, Add to or Remove From Favorites, Move to Folder, Mute or Unmute, Details, then Delete alone), and the heading of a folder opens its own with Rename, Colour and Delete. The header menu holds Details, Pinned Messages (only while the open chat has a pinned message; it opens Details on the Pinned page), New Chat, Add Member, Mute or Unmute, Select Messages, then Delete Chat and Delete Conversation.
- **Selection mode:** Select Message and Select Messages start it. It replaces the header bar with the selection header and the composer with the action bar, and turns the toolbar and the message menu off. Every message row takes a `44px` gutter for its check, the whole row is the target, and the text of a row cannot be selected, so that a Shift-click extends a range of messages and not of text. Its one action is Delete. With Select Following Messages on Delete on (Customize ▸ Messages ▸ Chat History; on by default), picking a message selects it and every message after it (and Select Message starts with that range); picking the active start again clears the selection. Turning that setting off switches to manual picking with Shift-click ranges and a touch-only Select to End button.
- **Deleting:** Delete Chat keeps the user in the conversation, and Delete Conversation returns to the list.

## Shell

The layers and the order of the top bar are in [The Layered Shell](PRODUCT.md#the-layered-shell); the patterns are in [Shell](DESIGN.md#shell).

- **Settings pages:** The backend chosen in Connections decides which controls Sampling, Presets, and Formatting show. This is the case behind the deviation that the Settings pattern states: upstream SillyTavern behaviour depends on it.
- **Optional bars:** The bottom chat bar starts on and the Guided Generations bar starts off. Each has a switch in Customize ▸ Bars & Panels ▸ Bottom Bar (Show Bottom Chat Bar, Show Guided Generations Bar) and a Show or Hide item in the composer's Chat Actions menu. The Input History buttons follow the Guided Generations bar, but Quick Replies do not. On a phone the Extension Actions tray appears only when it has controls to show.
- **The Single Shell Rule:** There is no Shell Style picker, and stored legacy `sb-theme` values are ignored.

### Settings Pages

Customize has at most 13 pages, at most 5 in each category. A separator divides the categories on desktop and phone. The categories have no headings and the separators hide during a search.

- **App:** Appearance, Backgrounds & Effects, Interface, Bars & Panels.
- **Chat:** Chat Style, Messages, Replies, Characters & Prompts.
- **System:** Extensions, Data, Thumbnails, Server, Logs.

A preference page has at most 25 visible rows, a group at most 10. A wrapper that holds several settings counts each. Editors, lists of data and logs do not count, so the row limits do not apply to Extensions, Logs, the Prompt Editor or the Agents dashboard.

Backend keeps these page limits. The Sampling group has a limit of 13 rows for Chat Completion and 14 for Text Completion. The other groups keep the limit of 10.

| Page | Chat Completion (OpenAI) | Text Completion (ooba) |
|---|---:|---:|
| Connections | 15 | 10 |
| Sampling | 31 | 48 |
| Presets | 32 | 30 |
| Formatting | 14 | 19 |

At a limit, in order:

1. Put a new setting on the page of its subject while that page has room.
2. If the page is full, move a group used only occasionally to a subpage, as GNOME Settings does with Night Light in Displays. The subpage opens in the content pane, one level deep, with a Back button. It has no subpage of its own. The sidebar stays as it is.
3. A new page needs a new subject. If Customize is full, merge two short pages of one category first.
4. If none of these fits, the maintainers decide whether System becomes a section of its own beside Backend and Customize.

Only the maintainers raise a limit. A change to a limit changes this document and its test together.

## Notification Centre

Patterns: [In-app notifications](DESIGN.md#in-app-notifications), [Header Bars and Toolbars](DESIGN.md#header-bars-and-toolbars) and [Menus and Popovers](DESIGN.md#menus-and-popovers). The reference is GNOME Shell's notification list, at the version that [DESIGN.md](DESIGN.md) records.

- **Purpose:** The list of the in-app notifications that the user has not dismissed. A banner can leave by itself because the list keeps its message. The list lasts as long as the page and is not a record.
- **Title:** The top bar's title opens the list on every page and in every chat mode, as Shell's clock does. Its text stays the open item's name, and its accessible name adds what it opens. While the list holds an entry that it has not yet drawn for the user, a dot of `8px` in the bar's ink stands beside the title. While Do Not Disturb is on, a struck bell takes the dot's place, as in Shell until version 48. A title that does not fit becomes a bell with the dot at its corner, and Do Not Disturb strikes the bell itself. **Deviation:** Shell's dot stands only for messages whose banner never showed; SillyBunny's stands for every entry that the user has not seen in the list, because an error's banner leaves after 4 seconds, and without a dot nothing says that the list has it. Review when Shell changes its indicator.
- **What it keeps:** Every in-app notification, from the moment the application raises it, also when its banner never shows. Four kinds never enter: a toast, running work, a message that asks something and stays on screen, and a message that its sender hides. A routine message (see [Toasts](DESIGN.md#toasts)) goes with its banner and enters only when its banner never showed, as Shell's transient notifications.
- **Running work:** An info message with a `timeOut` of 0 stands for work that its caller ends, in either form. Its banner takes its turn and leaves after its time as any other; the work goes on, and its card stands in the centre, in an element apart from the list. The card has the work's own controls. It has Dismiss only when nobody knows whether its caller ends it, which is the case for a third-party extension and for a loader that a user's script shows: an X beside running work reads as its Stop. SillyBunny ends its own work on every path, after an error and an abort too. Dismiss on the banner takes the banner away and not the work. Clear, the limit of 50 and a message that says the same never take running work. The caller's end takes the card at every moment, also while the banner leaves or a control in the card has the focus.
- **Work without a message:** A reply that is being written, a character that writes in Conversation mode, a narration and Vectorize All raise no message and have a card for as long as they run. Stop is the word in every card, also beside the Pause of a narration. The ring shows such work only when the user started it and nothing in view shows it: a reply while a page covers the chat, and Vectorize All.
- **Way back to the chat:** While a page of the shell, Conversation mode or the character drawer covers the open Roleplay chat, a button with an arrow and the chat's name closes them. The title did this before it opened the list. On Home, and with no chat open, there is none.
- **Banners that running work keeps:** Work that starts while a modal dialog is open keeps its banner until the dialog closes, because the dialog lies over the title. A loader that covers the page keeps its banner for the same reason. These show under Do Not Disturb too.
- **Ring:** While work runs, a ring stands still around the place of the dot, as Nautilus marks its file operations: `12px`, `16px` around the dot and `20px` around the struck bell, with a line of `2px`. The part that is done is in full ink and the rest at 35%. The whole ring has one strength of 74% when the work does not say how far it is, or when one of several does not. It comes `200ms` after its cause, so that work which ends at once leaves no trace, and the title's accessible name adds "In Progress".
- **Entries of the server:** The server keeps up to 20 events for each account, and 20 for its administrators, until the user dismisses them, they no longer hold or the server restarts. The session ping, every 10 minutes, brings only their number, which lights the dot. The entries load when the list opens, which then puts the dot out, show no banner, and stand at the time when they happened. A press on an entry does what the card says, or leaves everything as it is and keeps the card. The server sends kinds and values, and the page has the words.
- **When an entry goes:** The user presses Dismiss, the entry or one of its buttons, or Clear; the application withdraws the message; or a new entry comes into a list of 50, and the oldest entry that is not critical goes. **Deviation:** Shell keeps 10 messages for each application; SillyBunny keeps 50 in all, because one application is the source of every entry. Review when Shell changes its limit.
- **Order:** One flat list, newest first. A repeated message moves its entry to the top, a critical one too. An ordinary message with the same words never takes the place of a critical one; only a message that says it is about the same does. **Deviation:** Shell groups messages by application and puts urgent ones first; SillyBunny does not group them, because every entry would be in one group. **Deviation:** Shell updates a repeated message in its place; SillyBunny moves it to the top, because an entry marked "Just now" below an older one reads as an error. Review both when Shell changes its list.
- **Entries:** An entry is the notification's card, with the Card radius and `12px` between two entries. The time stands at the end of the title's row, before Dismiss, and the title wraps. The fill is the ink at 15% over the list's surface in the dark tone, and the View with the Card Shadow in the light tone, as Shell's.
- **Time (`formatTimeSpan()`):** "Just now" under five minutes, then minutes, hours, "Yesterday", days, weeks, months and years, in the Caption role with tabular figures. The list writes it when it opens, as Shell does. Its ink is at 74%, because Shell's strength falls under `4.5:1` on an entry's fill (see the Contrast Rule in [DESIGN.md](DESIGN.md)).
- **Pressing an entry:** A press outside a control runs the message's default action. The entry then goes and the list closes, as after a press on one of its buttons. An entry with no default action does nothing. **Deviation:** Shell removes such an entry and brings its application's window forward; SillyBunny leaves it, because the window is already in front and a stray press would delete the message. Review when Shell changes this behaviour.
- **Banners while the list is open:** No banner shows. Opening the list moves the banner on screen and the ones that wait into it, running work to its place, and a new message appears at its top. A message that asks something hides and shows again when the list closes. **Deviation:** Shell shows a critical banner again when its list closes; SillyBunny leaves the message in the list, because the user has just seen it there in full. Review when Shell changes this behaviour.
- **Toasts over the list:** The footer is a bar for a toast that the list reaches, as a bottom bar is in an `AdwToastOverlay`: the toast lies over the end of the list, `24px` above the footer, and never over it. A toast at the top shows below the list, and above the footer where the window has no room below it. A toast that is on screen eases to its new place when the list opens, closes or changes its height. A toast beside the list stays.
- **Surface:** Centred under the title, `29em` wide (Shell's list width) and `6px` below the bar. A list that scrolls fades over up to `68px` at an edge that hides more (Shell's `-st-vfade-offset`). On a phone it is the panel under the top bar that the pattern describes.
- **Hover and press:** One layer of the ink lies over a card and carries its states, as a banner and as an entry: `6%` under the pointer, `12%` while it is pressed and until the press acts, each over `200ms`. An entry without an action gets `3%` under the pointer and does not answer a press. Dismiss rests as a glyph at `74%` of the ink and comes forward in a circle of `15%` when the pointer or the focus is on the card, `25%` under the pointer and `35%` pressed. On a banner these two are also the sign that its time stands still. Without a hover, an entry's circle always shows. **Deviation:** Shell expands a banner under the pointer and changes its fill by 2 to 4%, which hardly shows in the dark tone; SillyBunny's banner is always expanded, so the fill and Dismiss answer the pointer. Review when a banner hides something that the pointer shows.
- **Motion:** An entry that comes or goes scales from or to nothing over `200ms` with `--sb-ease-out-quad`, and the entries below it move with it. An entry that comes lights up once (`16%` of the ink to nothing in `900ms`), and so does a banner that is repeated, and an entry that the dot stood for when the list opens, unless all of them are new. The last entry goes in its place, and the empty page fades in while the list takes its height. Clear slides several entries out to the end edge, one after the other, and scales a single one. The dot grows from nothing over `250ms` with `--sb-ease-out-back`, and the strike crosses the bell over `300ms`. Under reduced motion nothing moves, and a light lasts `200ms`. **Deviation:** Shell's `MESSAGE_ANIMATION_TIME` is `100ms`, and it lights nothing; at that time an entry of this size reads as a cut. Review when Shell changes its list's motion.
- **Footer:** The Do Not Disturb switch at the start and Clear, a pill button, at the end. Clear hides while the list is empty. **Deviation:** Shell has Do Not Disturb in its quick settings since version 49; SillyBunny keeps it in the list's footer, its place until version 48, because the switch governs only these banners. Review when Do Not Disturb governs more than banners.
- **Do Not Disturb:** While it is on, only a critical message shows its banner, and every other one goes straight to the list, or to its place for running work, whose ring stays. When it comes on, in this tab or another one, the banners that show and wait go to the list, except critical ones and one that the user is using. It does not change toasts or sounds, and it is separate from Conversation mode's mute and quiet hours. The browser remembers it, not the account.
- **Empty list:** A bell and "No Notifications" in the compact form of a [status page](DESIGN.md#banners-status-pages-and-progress), with no action.
- **Keys:** Ctrl+Shift+M, or Command+Shift+M, opens and closes the list, also from the message box, and gives the focus back to where it was; GNOME's Super+V and Super+M belong to the operating system. A list that a key opened puts the focus on its newest entry, or on the Do Not Disturb switch when it is empty. The entries are one Tab stop: Up, Down, Home and End move between them, and Tab goes through the current entry's controls and then to the footer. Return and Space press the entry; Delete and Backspace dismiss it. When an entry goes, the focus moves to the next one, or to the one before it (Shell's rule).
- **Announcements:** Assistive technology reads a banner when it appears. A message that has no banner because the list is open or Do Not Disturb is on is announced as its kind asks: an error or a warning interrupts, and the others wait. A message beyond a full queue is not announced; the title's accessible name carries the state.

## Quick Switcher

Patterns: [Menus and Popovers](DESIGN.md#menus-and-popovers), [Tabs and View Switchers](DESIGN.md#tabs-and-view-switchers) and [Search](DESIGN.md#search).

- **Purpose:** It changes who the chat is with, or who the user is in it, without a page: personas, characters and groups in Roleplay, and personas only in Conversation mode, which has a list of its own for the rest. Editing, sorting and filing stay in the lists.
- **Surface:** A popover of `360px`, at most `640px` or 66% of the window high, on the persona button of the bottom chat bar; a bottom sheet where menus are sheets. Where that button cannot be reached (Home, a settings page, a hidden chat bar), it is centred under the title of the top bar. While a search runs it keeps its height, so that no row moves under the pointer. **Deviation:** the HIG keeps a popover to about a third of the window; this one may be twice as high, because it lists a whole library and a short list would scroll for almost every choice. Review when libadwaita has a pattern for a switcher.
- **Order:** The view switcher, the search field, the list, then Manage Folders. The list has Favorites, the folders and the rest, each in the order of its own page, and a section shares the open state of its folder with that page. It opens with the current item in the middle, and the folder of that item is open for the visit only.
- **Rows:** A `32px` round picture, the name and the subtitle of the full list; the current item ends in a check mark. The row of the persona in use opens its Scenario Notes, when it has any, as check rows below it. Its subtitle line then says how many are on.
- **Keys:** `Ctrl+J`, or `Command+J`, opens and closes it, also from the message box, which gets the focus back. The focus stays in the search field; Up, Down, Page Up and Page Down move the active row, Enter runs it, and Left and Right close and open a folder or the notes while the field is empty. On a touch device the field takes no focus on opening, so no keyboard covers the list.

## Side Panels

Pattern: [Side Panels](DESIGN.md#side-panels).

- **Layering:** Docked panels sit over expression sprites and zoomed avatars. While a panel is docked, the sprite area takes the position and width of the chat column; in Visual Novel mode it keeps the `60dvh` above the chat.

## Prompt List

Pattern: [Boxed Lists and Rows](DESIGN.md#boxed-lists-and-rows).

- **Upstream list:** The prompt editor replaces upstream's Prompt Manager list. The upstream list is built and kept hidden, because code and extensions read it, so what an extension draws into it (Bunny Preset Tools' prompt sections, extra row buttons) does not show. The maintainer accepted this compromise on 2026-11-20: do not show the upstream list to bring that content back.
- **Rows:** A prompt row has a grip, a switch and a ⋮. It is the row behind the three-control deviation that the List rows pattern states. Its menu offers Move Up, Move Down, Move to Top and Move to Bottom.

## Bulk Management

Patterns: [Selection Mode](DESIGN.md#selection-mode) and [Manage Window](DESIGN.md#manage-window).

- **Collections with a Manage window:** Each collection that is chosen from a drop-down and has no list of its own gets the Manage window of the pattern, opened from the last footer item of its drop-down. The table gives what differs; the rows, the search, the selection and the confirmation are the pattern's.

  | Collection | Footer item | Window title | Actions | Cannot be selected |
  |---|---|---|---|---|
  | Lorebooks (the book switcher of the World Info editor) | Manage World Info | Worlds/Lorebooks | Delete, Export | None |
  | Chat Completion presets | Manage Presets | Chat Completion Presets | Delete | The built-in Default (`gui`), where the kind has one |
  | Text Completion presets | Manage Presets | Text Completion Presets | Delete, Export | The built-in Default (`gui`), where the kind has one |
  | Kobold presets | Manage Presets | Kobold Presets | Delete, Export | The built-in Default (`gui`), where the kind has one |
  | NovelAI presets | Manage Presets | NovelAI Presets | Delete, Export | The built-in Default (`gui`), where the kind has one |
  | System prompts | Manage Presets | System Prompt | Delete, Export | The built-in Default (`gui`), where the kind has one |
  | Instruct templates | Manage Templates | Instruct Template | Delete, Export | The built-in Default (`gui`), where the kind has one |
  | Context templates | Manage Templates | Context Template | Delete, Export | The built-in Default (`gui`), where the kind has one |
  | Reasoning templates | Manage Templates | Reasoning Template | Delete, Export | The built-in Default (`gui`), where the kind has one |
  | Connection profiles | Manage Profiles | Connection Profiles | Delete, Move to Folder… | None |
  | Quick Reply sets | Manage Quick Reply Sets | Quick Reply Sets | Delete, Export | None |
  | Regex presets | Manage Regex Presets | Regex Presets | Delete | None |

- **The item in use stays selectable:** The open lorebook, the active preset, template, profile or set and the selected regex preset are deletable like any other, and a delete takes them as the single Delete of their own editor does.
- **Chat Completion presets:** Delete only, because exporting one asks about proxy and secret fields, which a batch cannot answer once.
- **Export of several:** Several items export as one ZIP with one JSON file for each item, as it is saved. The preset in use is exported with its live settings, as its single Export does. The single Export of a lorebook or of another preset can hold more fields, because the editor fills in defaults and a chosen preset takes live values.
- **Header menu:** The lorebook window's header ⋮ holds New and Import World Info, the two whole-collection commands of the book switcher's footer. A window whose footer offers none has no header ⋮.
- **Confirmation:** One alert for the whole batch, in the wording the lorebooks use, with the noun of the collection and no item names: "Delete this lorebook? This cannot be undone." for one, "Delete N lorebooks? This cannot be undone." for several. A lorebook that characters, personas or the open chat link to is deletable, and the alert adds one counted sentence after the two above, the same for the rows' remove button and the action bar: "It is linked to a character, persona or chat." for one lorebook, and "N of them are linked to a character, persona or chat." ("1 of them is linked …") for several. The count is of the selected lorebooks that are linked; the sentence never names one, and it is left out when none is linked.
- **Rename:** Rename stays in the lorebook's own editor menu; a Manage window has none.

### Chat History

Pattern: [Selection Mode](DESIGN.md#selection-mode).

- **Inline mode:** Chat History has Selection Mode in its own list, not a Manage window. A row menu has the Select item, so a row shows no check on hover, and the header menu has Select. The bottom bar's button that deletes chats opens Chat History in Selection Mode, with the tooltip "Select Chats".
- **Rules:** The header menu also has "Select Older Than…" and "Keep Newest…". The first opens a popover with the "Older Than" spin row in days, with shortcuts for 7, 30, 90 and 180 days, and selects the chats past that age. The second opens a popover with a spin row for how many chats to keep, and selects all the others; the open chat counts among those it keeps. Both go by the date of the last message and skip the open chat and a chat whose date cannot be read. While a search filters the list, they take only the chats that it shows.
- **Actions:** Delete and Export. Export gives a ZIP of the chats' JSONL files.
- **Cannot be selected:** The open chat.

### Regex Scripts

Pattern: [Selection Mode](DESIGN.md#selection-mode), where rows come from upstream markup ([Reordering](DESIGN.md#boxed-lists-and-rows)).

- **Inline mode:** The global, scoped and preset script lists share one Selection Mode, with a Select button where upstream's Bulk Edit toggle was. A secondary click on a row opens no menu, because the row's ⋮ opens only from its button, so a secondary click, a long press, the Menu key or Shift+F10 on a row also starts it.
- **Actions:** Enable, Disable, Move…, Export and Delete. Move… opens a picker of the lists that the selected scripts may go to.
- **Upstream controls:** Upstream's Bulk Edit toggle, its checkboxes and its buttons stay in the page, hidden. An action marks the hidden checkboxes of the selection and presses the matching hidden button, so upstream's logic, confirmations and saves run as before. The bulk delete confirmation states the count.

## Colour, Type and Shape

- **Content surface:** The content surface of the [Layer Ladder](DESIGN.md#layer-ladder) is the chat column, `#sheld`.
- **Background image:** The background image of the Layer Ladder is the chat background.
- **Composer:** The composer stack takes the Overlay radius (`--sb-radius-overlay`). While a reply is generating it keeps its accent border and progress bar and has no outer glow.
- **Mono Font:** Logs, prompt fragments, regex, token diagnostics, and structured output use it.
- **Display:** Home and the first-run welcome are the welcome pages whose title uses Display.
- **Radius:** The welcome surface may use `20px`.

## Menus and Chips

- **Menu names:** The menu button of a message is named "Message Actions".
- **Chips:** In-chat agent controls and metadata are chips; do not turn the bottom bar into a chip collection.
