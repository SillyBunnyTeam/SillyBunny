import { describe, expect, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SKILLS_FOLDER = '.agents/skills';
const UPSTREAM_FOLDER = '.agents/sillytavern-skills';

const SKILL_NAME = /^sb-[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Claude Code cuts a skill's listing at 1,536 characters.
const MAX_DESCRIPTION = 1536;
// OpenCode and Claude Code both read these two fields; a field that only one tool reads changes behaviour in one tool alone.
const FRONTMATTER_FIELDS = ['name', 'description'];
const DROPPED_UPSTREAM_SKILLS = ['st-documentation', 'st-testing', 'st-ui-text'];
const KEPT_UPSTREAM_SKILLS = ['st-generation', 'st-macros', 'st-stscript', 'st-world-info', 'st-writing-extensions'];

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n/;
const LINK = /\[[^\]]*\]\(([^)\s]+)\)/g;
const BACKTICKED = /`([^`\n]+)`/g;
const NPM_RUN = /^npm run ([\w:-]+)/;
const FILE_EXTENSION = /\.[A-Za-z0-9]+$/;
// Patterns, routes and URLs are not repository paths, as in devin-wiki-config.test.js.
const NOT_A_PATH = /[<>*{}]|^\/|:\/\/|\s/;
const COMMIT = /\b[0-9a-f]{40}\b/;

/** GitHub's heading anchor: lower case, punctuation removed, each space a hyphen, and -1, -2 for a repeated anchor. */
function headingAnchors(markdown) {
    const anchors = new Set();
    const counts = new Map();
    let inFence = false;
    for (const line of markdown.split('\n')) {
        if (/^\s*(?:```|~~~)/.test(line)) {
            inFence = !inFence;
            continue;
        }
        const heading = inFence ? null : /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
        if (!heading) {
            continue;
        }
        const base = heading[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-');
        const seen = counts.get(base) ?? 0;
        counts.set(base, seen + 1);
        anchors.add(seen ? `${base}-${seen}` : base);
    }
    return anchors;
}

const looksLikePath = token => !NOT_A_PATH.test(token) && (token.includes('/') || FILE_EXTENSION.test(token));

/**
 * @param {{ folder: string, text: string }} skill A folder of .agents/skills/ and the text of its SKILL.md.
 * @param {{ exists: (repoPath: string) => boolean, read: (repoPath: string) => string, scripts: Set<string> }} repo
 * @returns {string[]} One message for each problem, each naming the skill.
 */
function findSkillProblems({ folder, text }, repo) {
    const where = `${SKILLS_FOLDER}/${folder}/SKILL.md`;
    const problems = [];

    const frontmatter = FRONTMATTER.exec(text);
    if (!frontmatter) {
        return [`${where}: the file must start with frontmatter between two --- lines`];
    }
    let fields;
    try {
        fields = parseYaml(frontmatter[1]);
    } catch (error) {
        return [`${where}: the frontmatter is not valid YAML (${error.message})`];
    }
    if (!fields || typeof fields !== 'object') {
        return [`${where}: the frontmatter must hold name and description`];
    }
    for (const field of Object.keys(fields).filter(name => !FRONTMATTER_FIELDS.includes(name))) {
        problems.push(`${where}: the frontmatter field \`${field}\` is not read by both OpenCode and Claude Code; use only ${FRONTMATTER_FIELDS.join(' and ')}`);
    }
    if (!SKILL_NAME.test(folder)) {
        problems.push(`${where}: the folder name must be sb-<topic> in lowercase kebab-case`);
    }
    if (fields.name !== folder) {
        problems.push(`${where}: name must be the folder name \`${folder}\`, not ${JSON.stringify(fields.name)}`);
    }
    if (typeof fields.description !== 'string' || !fields.description.trim()) {
        problems.push(`${where}: description must be a non-empty string`);
    } else if (fields.description.length > MAX_DESCRIPTION) {
        problems.push(`${where}: description has ${fields.description.length} characters, the limit is ${MAX_DESCRIPTION}`);
    }

    const body = text.slice(frontmatter[0].length);
    const skillFolder = path.posix.join(SKILLS_FOLDER, folder);
    for (const [, target] of body.matchAll(LINK)) {
        if (/^[a-z]+:/i.test(target)) {
            continue;
        }
        const [file, anchor] = target.split('#');
        const linked = file ? path.posix.normalize(path.posix.join(skillFolder, file)) : `${skillFolder}/SKILL.md`;
        if (linked.startsWith('..')) {
            problems.push(`${where}: the link \`${target}\` leaves the repository`);
        } else if (!repo.exists(linked)) {
            problems.push(`${where}: the link \`${target}\` names \`${linked}\`, which does not exist`);
        } else if (anchor !== undefined && !headingAnchors(repo.read(linked)).has(anchor)) {
            problems.push(`${where}: the link \`${target}\` names the anchor #${anchor}, which no heading of \`${linked}\` has`);
        }
    }

    for (const [, token] of body.matchAll(BACKTICKED)) {
        const script = NPM_RUN.exec(token);
        if (script) {
            if (!repo.scripts.has(script[1])) {
                problems.push(`${where}: \`${token}\` names the npm script ${script[1]}, which neither package.json nor tests/package.json has`);
            }
        } else if (looksLikePath(token) && !repo.exists(token.replace(/\/$/, ''))) {
            problems.push(`${where}: the path \`${token}\` does not exist in the repository`);
        }
    }
    return problems;
}

/**
 * @param {{ readme: string | null, folders: string[], rootFiles: string[] }} upstream The README of .agents/sillytavern-skills/ and its folders.
 * @param {{ skillsFolders: string[], skillsRootFiles: string[] }} skills The folders and loose files of .agents/skills/.
 * @returns {string[]}
 */
function findLayoutProblems(upstream, skills) {
    const problems = [];
    for (const file of skills.skillsRootFiles.filter(name => name.toLowerCase() === 'readme.md')) {
        problems.push(`${SKILLS_FOLDER}/${file}: OpenCode reads a Markdown file at the root of a skill folder as a skill; put notes about the skills in docs/ or ${UPSTREAM_FOLDER}/README.md`);
    }
    for (const folder of skills.skillsFolders.filter(name => name.startsWith('st-'))) {
        problems.push(`${SKILLS_FOLDER}/${folder}: SillyTavern's skills stay out of ${SKILLS_FOLDER}/. ${DROPPED_UPSTREAM_SKILLS.includes(folder) ? 'This one is dropped; keep it deleted.' : `Keep it in ${UPSTREAM_FOLDER}/.`}`);
    }
    if (upstream.readme === null) {
        problems.push(`${UPSTREAM_FOLDER}/README.md is missing; it records why the SillyTavern skills are kept and the commit they come from`);
    } else if (!COMMIT.test(upstream.readme)) {
        problems.push(`${UPSTREAM_FOLDER}/README.md names no full source commit`);
    }
    for (const name of KEPT_UPSTREAM_SKILLS.filter(name => !upstream.folders.includes(name))) {
        problems.push(`${UPSTREAM_FOLDER}/${name}/SKILL.md is missing`);
    }
    for (const name of upstream.folders.filter(name => !KEPT_UPSTREAM_SKILLS.includes(name))) {
        problems.push(`${UPSTREAM_FOLDER}/${name}: not a kept SillyTavern skill; the list in tests/unit/ci/agent-skills.test.js changes only with a maintainer's decision`);
    }
    for (const name of upstream.folders.filter(name => upstream.readme !== null && !upstream.readme.includes(`${name}/SKILL.md`))) {
        problems.push(`${UPSTREAM_FOLDER}/README.md does not list ${name}/SKILL.md`);
    }
    for (const file of upstream.rootFiles.filter(file => file !== 'README.md')) {
        problems.push(`${UPSTREAM_FOLDER}/${file}: the folder holds README.md and one folder for each skill`);
    }
    return problems;
}

/**
 * Claude Code does not discover .agents/skills/, so a skill without a row in AGENTS.md is out of its reach.
 * @param {string} agentsText The text of AGENTS.md.
 * @param {string[]} skillNames The folders of the SillyBunny skills.
 * @returns {string[]}
 */
function findSkillTableProblems(agentsText, skillNames) {
    const rowsOf = (heading) => {
        const section = agentsText.split(/^## /m).find(part => part.startsWith(`${heading}\n`)) ?? '';
        return section.split('\n').filter(line => line.startsWith('|'));
    };
    const listed = rowsOf('Skills').flatMap(row => [...row.matchAll(/`\.agents\/skills\/([^/`]+)\/SKILL\.md`/g)].map(match => match[1]));
    return [
        ...rowsOf('Required reading').filter(row => row.includes('.agents/')).map(row => `AGENTS.md § Required reading lists documents only; move this row to § Skills: ${row}`),
        ...skillNames.filter(name => !listed.includes(name)).map(name => `AGENTS.md § Skills has no row for ${SKILLS_FOLDER}/${name}/SKILL.md`),
        ...listed.filter(name => !skillNames.includes(name)).map(name => `AGENTS.md § Skills names ${SKILLS_FOLDER}/${name}/SKILL.md, which does not exist`),
    ];
}

const listEntries = folder => {
    const full = path.join(repoRoot, folder);
    return fs.existsSync(full) ? fs.readdirSync(full, { withFileTypes: true }) : [];
};
const repo = {
    exists: repoPath => fs.existsSync(path.join(repoRoot, repoPath)),
    read: repoPath => fs.readFileSync(path.join(repoRoot, repoPath), 'utf8'),
    scripts: new Set(['package.json', 'tests/package.json'].flatMap(file => Object.keys(JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8')).scripts ?? {}))),
};

/** The commit's copy of an upstream file, or null when git or the commit is not there (a shallow CI clone). */
function readAtCommit(commit, repoPath) {
    try {
        execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: repoRoot, stdio: 'ignore' });
    } catch {
        return null;
    }
    return execFileSync('git', ['show', `${commit}:${repoPath}`], { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 });
}

describe('agent skills', () => {
    const skillsFolders = listEntries(SKILLS_FOLDER).filter(entry => entry.isDirectory()).map(entry => entry.name);
    const upstreamReadmePath = path.join(repoRoot, UPSTREAM_FOLDER, 'README.md');
    const upstreamReadme = fs.existsSync(upstreamReadmePath) ? fs.readFileSync(upstreamReadmePath, 'utf8') : null;
    const upstreamFolders = listEntries(UPSTREAM_FOLDER).filter(entry => entry.isDirectory()).map(entry => entry.name);

    test('the skill folders and the SillyTavern copies keep their layout', () => {
        const problems = findLayoutProblems(
            { readme: upstreamReadme, folders: upstreamFolders, rootFiles: listEntries(UPSTREAM_FOLDER).filter(entry => entry.isFile()).map(entry => entry.name) },
            { skillsFolders, skillsRootFiles: listEntries(SKILLS_FOLDER).filter(entry => entry.isFile()).map(entry => entry.name) },
        );

        expect(problems).toEqual([]);
    });

    test('every SillyBunny skill has valid frontmatter, and every path, anchor and npm script it names exists', () => {
        // .gitignore tracks only the sb-* folders, so another folder is a skill that someone installed for themselves.
        const sillyBunnySkills = skillsFolders.filter(name => name.startsWith('sb-'));
        expect(sillyBunnySkills.length).toBeGreaterThan(0);
        const problems = sillyBunnySkills.flatMap((folder) => {
            const file = path.join(repoRoot, SKILLS_FOLDER, folder, 'SKILL.md');
            if (!fs.existsSync(file)) {
                return [`${SKILLS_FOLDER}/${folder}: the folder has no SKILL.md`];
            }
            return findSkillProblems({ folder, text: fs.readFileSync(file, 'utf8') }, repo);
        });

        expect(problems).toEqual([]);
    });

    test('AGENTS.md lists every SillyBunny skill under Skills, and none under Required reading', () => {
        expect(findSkillTableProblems(repo.read('AGENTS.md'), skillsFolders.filter(name => name.startsWith('sb-')))).toEqual([]);
    });

    test('the SillyTavern copies are equal to the source commit that their README names, when the clone has it', () => {
        const commit = COMMIT.exec(upstreamReadme ?? '')?.[0];
        expect(commit).toBeDefined();
        const changed = [];
        for (const name of upstreamFolders) {
            const source = readAtCommit(commit, `.agents/skills/${name}/SKILL.md`);
            if (source === null) {
                return;
            }
            if (!source.equals(fs.readFileSync(path.join(repoRoot, UPSTREAM_FOLDER, name, 'SKILL.md')))) {
                changed.push(`${UPSTREAM_FOLDER}/${name}/SKILL.md differs from .agents/skills/${name}/SKILL.md at ${commit.slice(0, 9)}`);
            }
        }

        expect(changed).toEqual([]);
    });
});

const skillText = (body, frontmatter = 'name: sb-demo\ndescription: Do a demo task.') => `---\n${frontmatter}\n---\n${body}`;
const fakeRepo = (files = {}, scripts = ['lint']) => ({
    exists: repoPath => repoPath in files || Object.keys(files).some(file => file.startsWith(`${repoPath}/`)),
    read: repoPath => files[repoPath],
    scripts: new Set(scripts),
});
const check = (body, files, options = {}) => findSkillProblems({ folder: options.folder ?? 'sb-demo', text: skillText(body, options.frontmatter) }, fakeRepo(files, options.scripts));

describe('the agent skill checks', () => {
    test('a skill whose links, paths and scripts exist has no problems', () => {
        const files = { 'docs/GUIDE.md': '# Guide\n\n## Run the Tests\n', 'tests/support/app/boot.js': '' };
        const body = 'Read [the guide](../../../docs/GUIDE.md#run-the-tests), `tests/support/app/boot.js`, `tests/`, and run `npm run lint`. See [SillyTavern](https://docs.sillytavern.app/).';

        expect(check(body, files)).toEqual([]);
    });

    test('a link to a file that does not exist is a problem', () => {
        expect(check('Read [it](../../../docs/GONE.md).', {})).toEqual([expect.stringContaining('docs/GONE.md')]);
    });

    test('a link to an anchor that no heading has is a problem', () => {
        const problems = check('Read [it](../../../docs/GUIDE.md#write-a-spec).', { 'docs/GUIDE.md': '## Write a Unit Test\n' });

        expect(problems).toEqual([expect.stringContaining('#write-a-spec')]);
    });

    test('a backticked path that does not exist is a problem, and a pattern or a name is not a path', () => {
        const problems = check('`tests/gone.js` `sillybunny-world-info-*` `getContext()` `{{user}}` `data-i18n`', {});

        expect(problems).toEqual([expect.stringContaining('tests/gone.js')]);
    });

    test('an npm script that neither package has is a problem', () => {
        expect(check('Run `npm run help:chek`.', {}, { scripts: ['help:check'] })).toEqual([expect.stringContaining('help:chek')]);
    });

    test('a name that is not the folder, a field that one tool alone reads, and a long description are problems', () => {
        const frontmatter = `name: sb-other\ndescription: ${'x'.repeat(MAX_DESCRIPTION + 1)}\nallowed-tools: Read`;

        expect(check('', {}, { frontmatter })).toEqual([
            expect.stringContaining('allowed-tools'),
            expect.stringContaining('sb-other'),
            expect.stringContaining(`${MAX_DESCRIPTION + 1} characters`),
        ]);
    });

    test('a repeated heading takes -1, and a heading in a code fence has no anchor', () => {
        expect([...headingAnchors('## Named Rules\n## Named Rules\n```\n## Not a Heading\n```\n## List → Split Editor\n')])
            .toEqual(['named-rules', 'named-rules-1', 'list--split-editor']);
    });

    test('a skill path in Required reading, a skill without a row, and a row without a skill are problems', () => {
        const agentsText = '## Required reading\n\n| A test | `docs/TESTING.md`, `.agents/skills/sb-demo/SKILL.md` |\n\n## Skills\n\n| Old work | `.agents/skills/sb-gone/SKILL.md` |\n\n## Hard rules\n';

        expect(findSkillTableProblems(agentsText, ['sb-demo'])).toEqual([
            expect.stringContaining('move this row to § Skills'),
            expect.stringMatching(/no row for .*sb-demo/),
            expect.stringMatching(/sb-gone.*does not exist/),
        ]);
    });

    test('a README at the root of .agents/skills/, a SillyTavern skill there, and a missing kept copy are problems', () => {
        const problems = findLayoutProblems(
            { readme: `Source \`${'a'.repeat(40)}\`. ${KEPT_UPSTREAM_SKILLS.slice(1).map(name => `${name}/SKILL.md`).join(' ')}`, folders: KEPT_UPSTREAM_SKILLS.slice(1), rootFiles: ['README.md'] },
            { skillsFolders: ['sb-demo', 'st-testing'], skillsRootFiles: ['README.md'] },
        );

        expect(problems).toEqual([
            expect.stringContaining(`${SKILLS_FOLDER}/README.md`),
            expect.stringMatching(/st-testing.*dropped/),
            expect.stringContaining(`${KEPT_UPSTREAM_SKILLS[0]}/SKILL.md is missing`),
        ]);
    });
});
