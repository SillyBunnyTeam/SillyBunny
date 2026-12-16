import { t } from '../i18n.js';
import { createArtIntro } from '../sillybunny-home/art-intro.js';
import { createPrefGroup, createRow } from '../sillybunny-editor/rows.js';
import { createStatusPage } from '../sillybunny-editor/status-page.js';
import { renderTemplateAsync } from '../templates.js';
import { getTargetPageName } from './help-targets.js';
import { findHelpTopic, getFeaturedTopics } from './topics.js';

let titleCount = 0;

/**
 * What the Help window shows. The front page is the top of a tree: a section sits under it and a topic under
 * its section.
 * @typedef {{ kind: 'index' } | { kind: 'section', section: import('./topics.js').HelpSection } | { kind: 'topic', section: import('./topics.js').HelpSection, topic: import('./topics.js').HelpTopic }} HelpView
 */

/**
 * How a move relates to the page it leaves. `down` goes to a child, `up` to an ancestor, `side` to a related page.
 * @typedef {'down' | 'up' | 'side'} HelpRelation
 */

/**
 * @typedef {object} ViewContext
 * @property {import('./topics.js').HelpSection[]} sections
 * @property {boolean} heading Whether the page names itself. A pushed page already shows its title in its header.
 * @property {(target: HelpView, relation: HelpRelation) => void} navigate
 * @property {(topic: import('./topics.js').HelpTopic) => void} openPage Closes Help and opens the place that the topic's open-page button names.
 * @property {TopicBodies} bodies The bodies that `loadViewBody` has loaded.
 */

export const OVERVIEW_KEY = 'overview';

/** @type {HelpView} */
export const INDEX_VIEW = Object.freeze({ kind: 'index' });

/** @returns {HelpView} */
export const sectionView = section => ({ kind: 'section', section });

/** @returns {HelpView} */
export const topicView = (section, topic) => ({ kind: 'topic', section, topic });

/**
 * @param {HelpView} left
 * @param {HelpView} right
 */
export function isSameView(left, right) {
    if (left.kind !== right.kind) {
        return false;
    }
    if (left.kind === 'index') {
        return true;
    }
    if (left.kind === 'section') {
        return left.section.id === right.section.id;
    }
    return left.topic.id === right.topic.id;
}

/**
 * The sidebar entry that stands for a view: Overview for the front page, otherwise the section it belongs to.
 * @param {HelpView} view
 * @returns {string}
 */
export function getNavigationKey(view) {
    return view.kind === 'index' ? OVERVIEW_KEY : view.section.id;
}

/** @param {HelpView} view */
export function getViewTitle(view) {
    if (view.kind === 'index') {
        return t`Overview`;
    }
    return view.kind === 'section' ? view.section.title : view.topic.title;
}

/**
 * The pages a narrow window stacks to show a view, bottom first.
 * @param {HelpView} view
 * @returns {HelpView[]}
 */
export function getViewAncestry(view) {
    return view.kind === 'topic' ? [sectionView(view.section), view] : [view];
}

/**
 * @param {string} name Font Awesome icon name without the fa- prefix.
 * @returns {HTMLElement}
 */
export function createRowIcon(name) {
    const icon = document.createElement('i');
    icon.className = `sbHelpRowIcon fa-solid fa-${name}`;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
}

/**
 * A page is a region named after its title, so assistive technology announces it when focus moves in. The name
 * comes from the heading when the page shows one, and from the title otherwise.
 * @param {object} options
 * @param {string} options.kind
 * @param {string} [options.id]
 * @param {string} options.title
 * @param {boolean} options.heading Whether the page shows its title as a heading.
 */
function createPage({ kind, id = '', title, heading }) {
    const root = document.createElement('div');
    root.className = 'sbHelpPage';
    root.tabIndex = -1;
    root.setAttribute('role', 'region');
    root.dataset.sbHelpView = kind;
    root.dataset.sbHelpId = id;
    if (!heading) {
        root.setAttribute('aria-label', title);
        return root;
    }
    const titleNode = document.createElement('h3');
    titleNode.className = 'sbHelpPageTitle';
    titleNode.id = `sb-help-title-${++titleCount}`;
    titleNode.tabIndex = -1;
    titleNode.textContent = title;
    root.setAttribute('aria-labelledby', titleNode.id);
    root.append(titleNode);
    return root;
}

/**
 * Shows the text of a generated entry in an element and, when the entry is not written yet, tags the element with its
 * slot, so every missing text can be found. The generated module holds the placeholder text for an unwritten entry.
 * @param {HTMLElement} element
 * @param {import('./topics.js').HelpDescription} description
 * @param {string} slot
 * @returns {HTMLElement}
 */
function showDescription(element, description, slot) {
    element.textContent = description.text;
    if (!description.written) {
        element.dataset.sbCopyPlaceholder = 'true';
        element.dataset.sbCopySlot = slot;
    }
    return element;
}

/**
 * A boxed row with a title and a one-line description, and an arrow at the end. The description of a row is
 * always there, so the row always has a subtitle to show it in.
 * @param {object} options
 * @param {import('./topics.js').HelpDescription} options.description
 */
export function createLinkRow({ label, description, slot, field, prefix, onActivate }) {
    const row = createRow({ label, subtitle: description.text, field, prefix, activatable: true, onActivate });
    const subtitle = row.row.querySelector('.ds-row-subtitle');
    if (!(subtitle instanceof HTMLElement)) {
        throw new Error(`The row for slot ${slot} has no subtitle to show its description in.`);
    }
    showDescription(subtitle, description, slot);
    return row;
}

/** A group with no visible heading needs a name for assistive technology, which it takes from `label`. */
function createGroup({ title, label, field, rows, headingLevel }) {
    const group = createPrefGroup({ title, field, rows, headingLevel });
    if (!title) {
        group.group.setAttribute('aria-label', label);
    }
    return group.section;
}

function createIndexView({ sections, navigate }) {
    const root = createPage({ kind: 'index', title: t`Overview`, heading: false });
    root.append(createArtIntro({ art: 'help-reisen', text: t`Welcome to our handbook. …I know I'm not the greatest at explaining things in simple terms, but I'll try my best to make this as easy as possible for you! Please select a category.` }).intro);

    const featured = getFeaturedTopics(sections);
    if (featured.length > 0) {
        const rows = featured.map(({ section, topic }) => createLinkRow({
            label: topic.title,
            description: topic.description,
            slot: topic.descriptionSlot,
            field: `help-featured-${topic.id}`,
            onActivate: () => navigate(topicView(section, topic), 'down'),
        }));
        root.append(createGroup({ title: t`Featured Topics`, field: 'help-featured-group', rows, headingLevel: 3 }));
    }

    const rows = sections.map(section => createLinkRow({
        label: section.title,
        description: section.description,
        slot: section.descriptionSlot,
        field: `help-index-section-${section.id}`,
        prefix: createRowIcon(section.icon),
        onActivate: () => navigate(sectionView(section), 'down'),
    }));
    root.append(createGroup({ title: t`All Sections`, field: 'help-sections-group', rows, headingLevel: 3 }));
    return root;
}

function createSectionView(section, { heading, navigate }) {
    const root = createPage({ kind: 'section', id: section.id, title: section.title, heading });
    root.append(showDescription(document.createElement('p'), section.description, section.descriptionSlot));
    const createTopicRows = topics => topics.map(topic => createLinkRow({
        label: topic.title,
        description: topic.description,
        slot: topic.descriptionSlot,
        field: `help-section-topic-${topic.id}`,
        onActivate: () => navigate(topicView(section, topic), 'down'),
    }));
    // A group heading is a label inside the page and not a level of the tree, so the groups share the page's one list level.
    const groups = section.groups ?? [{ title: '', topics: section.topics }];
    root.append(...groups.map((group, index) => createGroup({
        title: group.title,
        label: section.title,
        field: group.title ? `help-section-group-${section.id}-${index}` : `help-section-topics-${section.id}`,
        rows: createTopicRows(group.topics),
        headingLevel: 3,
    })));
    return root;
}

/** Help › Section, each part a button that goes up to that page. */
function createTrail(section, navigate) {
    const trail = document.createElement('nav');
    trail.className = 'sbHelpTrail';
    trail.setAttribute('aria-label', t`Breadcrumb`);
    const list = document.createElement('ol');
    const steps = [{ label: t`Help`, target: INDEX_VIEW }, { label: section.title, target: sectionView(section) }];
    steps.forEach(({ label, target }, index) => {
        const item = document.createElement('li');
        if (index > 0) {
            const separator = document.createElement('span');
            separator.setAttribute('aria-hidden', 'true');
            separator.textContent = '›';
            item.append(separator);
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sbHelpTrailLink';
        button.textContent = label;
        button.addEventListener('click', () => navigate(target, 'up'));
        item.append(button);
        list.append(item);
    });
    trail.append(list);
    return trail;
}

/**
 * The loaded body markup of topics, by topic id. A topic whose template failed to load is stored as null, so a
 * failure is reported once per window and the topic page shows Topic Not Loaded.
 * @typedef {Map<string, string | null>} TopicBodies
 */

/** @type {WeakMap<TopicBodies, Map<string, Promise<void>>>} */
const inFlightLoads = new WeakMap();

/**
 * Loads the template of a topic. A topic with no template, or one that is loaded already, returns null: there is
 * nothing to wait for. Concurrent requests for the same topic share one in-flight promise.
 * @param {import('./topics.js').HelpTopic} topic
 * @param {TopicBodies} bodies Filled by this call.
 * @returns {Promise<void> | null}
 */
function loadTopicBody(topic, bodies) {
    if (!topic.template || bodies.has(topic.id)) {
        return null;
    }
    let pending = inFlightLoads.get(bodies);
    if (!pending) {
        pending = new Map();
        inFlightLoads.set(bodies, pending);
    }
    const existing = pending.get(topic.id);
    if (existing) {
        return existing;
    }
    const { id, template } = topic;
    const promise = renderTemplateAsync(template).then((markup) => {
        if (typeof markup !== 'string') {
            console.error(`The Help topic "${id}" could not load its template "${template}"; its page shows Topic Not Loaded.`);
        }
        bodies.set(id, typeof markup === 'string' ? markup : null);
    }).finally(() => {
        if (pending.get(id) === promise) {
            pending.delete(id);
        }
    });
    pending.set(id, promise);
    return promise;
}

/**
 * Loads the template of a topic page before the page is built, so the page has its body in place when it first
 * shows. A view that needs no template, or whose body is loaded already, returns null: there is nothing to wait for.
 * @param {HelpView} view
 * @param {TopicBodies} bodies Filled by this call.
 * @returns {Promise<void> | null}
 */
export function loadViewBody(view, bodies) {
    return view.kind === 'topic' ? loadTopicBody(view.topic, bodies) : null;
}

/**
 * The button that opens the place a topic is about. The wrapper keeps the button its own width, because the page lays
 * its children out as a column that stretches them.
 * @param {import('./topics.js').HelpTopic} topic
 * @param {(topic: import('./topics.js').HelpTopic) => void} openPage
 * @returns {HTMLElement}
 */
function createOpenPageButton(topic, openPage) {
    const wrapper = document.createElement('div');
    wrapper.className = 'sbHelpOpenPage';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sbHomeFlatButton';
    const name = getTargetPageName(topic.target);
    button.textContent = t`Open ${name}`;
    button.addEventListener('click', () => openPage(topic));
    wrapper.append(button);
    return wrapper;
}

/**
 * The generated bodies write their sub-headings as `h4`, one level under the page title. A page with no title heading
 * (a pushed page on a phone) has the window title as its `h2` and its own groups as `h3`, so an `h4` would skip a level.
 * @param {Node} node
 * @returns {Node}
 */
function retagBodyHeading(node) {
    if (!(node instanceof HTMLElement) || node.localName !== 'h4') {
        return node;
    }
    const retagged = document.createElement('h3');
    for (const { name, value } of node.attributes) {
        retagged.setAttribute(name, value);
    }
    retagged.append(...node.childNodes);
    return retagged;
}

/**
 * What a topic page shows in place of its body when the template did not load. Try Again loads the template once
 * more and puts the body where this page was, so the page around it keeps its place, its scroll and its focus target.
 * @param {import('./topics.js').HelpTopic} topic
 * @param {TopicBodyContext} context
 * @returns {HTMLElement}
 */
function createBodyFailedPage(topic, context) {
    let retrying = false;
    const { element } = createStatusPage({
        state: 'error',
        title: t`Topic Not Loaded`,
        description: t`The topic could not be loaded.`,
        actions: [{ label: t`Try Again`, primary: true, onActivate: () => void retry() }],
        compact: true,
    });

    async function retry() {
        if (retrying) {
            return;
        }
        retrying = true;
        // A failed body is stored as null, which `loadViewBody` treats as loaded, so it has to go first.
        context.bodies.delete(topic.id);
        try {
            await loadTopicBody(topic, context.bodies);
        } finally {
            retrying = false;
        }
        if (!element.isConnected) {
            return;
        }
        const page = element.closest('.sbHelpPage');
        const nodes = createTopicBody(topic, context);
        element.replaceWith(...nodes);
        // The button that had the focus is gone, so the focus moves to the new status page's button or to the page.
        const again = nodes[0] instanceof HTMLElement ? nodes[0].querySelector('button') : null;
        (again ?? page)?.focus({ preventScroll: true });
    }
    return element;
}

/**
 * @typedef {object} TopicBodyContext
 * @property {TopicBodies} bodies
 * @property {(topic: import('./topics.js').HelpTopic) => void} openPage
 * @property {boolean} heading Whether the page shows its title as a heading.
 */

/**
 * The body of a topic: its template when it has loaded, and the Topic Not Loaded page otherwise. The template stays in
 * the page as direct children of the topic page, which is where the page styles its text. A topic with a target gets
 * its open-page button after the first paragraph.
 * @param {import('./topics.js').HelpTopic} topic
 * @param {TopicBodyContext} context
 * @returns {Node[]}
 */
function createTopicBody(topic, { bodies, openPage, heading }) {
    const markup = bodies.get(topic.id);
    let nodes = [];
    if (markup) {
        const body = document.createElement('template');
        body.innerHTML = markup;
        if (body.content.childElementCount > 0) {
            nodes = [...body.content.childNodes].map(node => (heading ? node : retagBodyHeading(node)));
        }
    }
    if (nodes.length === 0) {
        return [createBodyFailedPage(topic, { bodies, openPage, heading })];
    }
    if (topic.target) {
        // Every body starts with its one paragraph that has no heading, so the first element is that paragraph.
        const first = nodes.find(node => node instanceof HTMLElement);
        nodes.splice(nodes.indexOf(first) + 1, 0, createOpenPageButton(topic, openPage));
    }
    return nodes;
}

function createTopicView(section, topic, { sections, heading, navigate, openPage, bodies }) {
    const root = createPage({ kind: 'topic', id: topic.id, title: topic.title, heading });
    // The trail sits above the title.
    root.prepend(createTrail(section, navigate));
    // Groups sit one level under a page heading, and directly under the window title when the page has none.
    const headingLevel = heading ? 4 : 3;
    root.append(...createTopicBody(topic, { bodies, openPage, heading }));

    const parent = createLinkRow({
        label: section.title,
        description: section.description,
        slot: section.descriptionSlot,
        field: `help-more-${section.id}`,
        prefix: createRowIcon(section.icon),
        onActivate: () => navigate(sectionView(section), 'up'),
    });
    root.append(createGroup({ title: t`More Information`, field: `help-more-information-${topic.id}`, rows: [parent], headingLevel }));

    const related = topic.seeAlso.map(id => findHelpTopic(sections, id));
    if (related.length > 0) {
        const rows = related.map(({ section: other, topic: relatedTopic }) => createLinkRow({
            label: relatedTopic.title,
            description: relatedTopic.description,
            slot: relatedTopic.descriptionSlot,
            field: `help-see-also-${relatedTopic.id}`,
            onActivate: () => navigate(topicView(other, relatedTopic), 'side'),
        }));
        root.append(createGroup({ title: t`See Also`, field: `help-see-also-${topic.id}`, rows, headingLevel }));
    }
    return root;
}

/**
 * @param {HelpView} view
 * @param {ViewContext} context
 * @returns {HTMLElement} A focusable page. Its title, when it has one, is focusable too.
 */
export function createView(view, context) {
    if (view.kind === 'index') {
        return createIndexView(context);
    }
    return view.kind === 'section' ? createSectionView(view.section, context) : createTopicView(view.section, view.topic, context);
}

/**
 * Where focus goes after the window moved to a new page by the keyboard or pointer inside it.
 * @param {HTMLElement} root A page made by `createView`.
 * @returns {HTMLElement}
 */
export function getViewFocusTarget(root) {
    return root.querySelector('.sbHelpPageTitle') ?? root;
}

export function createNoMatchPage() {
    const { element } = createStatusPage({ state: 'no-results', title: t`No Results Found`, description: t`Try a different search`, compact: true });
    // The search announces "No results" itself, so the page must not announce a second time.
    element.removeAttribute('role');
    return element;
}
