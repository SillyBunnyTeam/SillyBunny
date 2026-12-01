import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const readWorkflow = name => readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');

describe('release pipeline workflows', () => {
    test('calls the reusable shard workflow without a staging SHA, so it tests the pull request merge ref', () => {
        const caller = parse(readWorkflow('release-e2e.yml')).jobs['e2e-shards'];
        expect(caller.with).not.toHaveProperty('staging-sha');
        expect(caller.with).not.toHaveProperty('ref');
    });

    test('draft release is tag-triggered, verified against package.json, and never publishes', () => {
        const source = readWorkflow('release.yml');
        expect(source).toContain('- \'v[0-9]+.[0-9]+.[0-9]+\'');
        expect(source).toContain('- \'v[0-9]+.[0-9]+.[0-9]+-rc.[0-9]+\'');
        expect(source).toContain('node scripts/bump-version.js --check');
        expect(source).toContain('--draft --verify-tag --generate-notes');
        expect(source).toContain('Release candidate $TAG must be tagged on staging or release.');
        expect(source).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/release');
        // The approval gate sits on publishing (docker-publish.yml), not on drafting.
        expect(source).not.toContain('environment:');
    });

    test('prepare-release branches from staging into a release/v* branch that pr-metadata accepts', () => {
        const source = readWorkflow('prepare-release.yml');
        const prMetadata = readWorkflow('pr-metadata.yml');
        expect(source).toContain('ref: staging');
        expect(source).toContain('echo "branch=release/v$version"');
        expect(source).toContain('--base release');
        expect(source).toContain('--title "chore: release v$VERSION"');
        expect(prMetadata).toContain('release/v* | hotfix/* | rollback/v*');
    });

    test('post-release stacks the -dev bump on the back-merge and skips prereleases', () => {
        const source = readWorkflow('post-release.yml');
        expect(source).toContain('if: ${{ !github.event.release.prerelease }}');
        const merge = source.indexOf('git merge --no-ff');
        const bump = source.indexOf('node scripts/bump-version.js');
        expect(merge).toBeGreaterThan(-1);
        expect(bump).toBeGreaterThan(merge);
        expect(source).toContain('gh pr create --base staging --head release');
        expect(source).toContain('sort -V');
    });

    test('docker publishing gates release images behind the release environment', () => {
        const source = readWorkflow('docker-publish.yml');
        const releaseJob = source.slice(source.indexOf('publish-release:'), source.indexOf('publish-staging:'));
        const stagingJob = source.slice(source.indexOf('publish-staging:'));
        expect(releaseJob).toContain('environment: release');
        expect(releaseJob).toContain('type=raw,value=latest,enable=${{ !github.event.release.prerelease }}');
        expect(stagingJob).not.toContain('environment:');
        expect(stagingJob).toContain('type=raw,value=staging');
        expect(source).toContain('platforms: linux/amd64,linux/arm64');
    });

    test('release-e2e runs on every PR into release so it can be a required check', () => {
        const source = readWorkflow('release-e2e.yml');
        const workflow = parse(source);
        const pullRequestBlock = source.slice(source.indexOf('  pull_request:'), source.indexOf('  push:'));
        expect(pullRequestBlock).toContain('- release');
        expect(pullRequestBlock).not.toContain('paths-ignore');

        // Branch protection names this job, and a skipped required job would count as a pass.
        const required = workflow.jobs['run-release-e2e'];
        expect(required.name).toBe('Run Chromium E2E suite');
        expect(required.needs).toBe('e2e-shards');
        expect(required.if).toBe('always()');
        expect(required.steps[0].env.SHARDS_RESULT).toBe('${{ needs.e2e-shards.result }}');
        expect(required.steps[0].run).toContain('[ "$SHARDS_RESULT" != "success" ]');
        expect(required.steps[0].run).toContain('exit 1');
    });

    test('release-e2e shards the suite over managed servers instead of one hand-started server', () => {
        const source = readWorkflow('release-e2e.yml');
        const shards = parse(source).jobs['e2e-shards'];
        expect(shards.uses).toBe('./.github/workflows/e2e-chromium-shards.yml');
        expect(shards.with.shards).toBeGreaterThan(1);
        expect(shards.with.coverage).toBeUndefined();
        expect(source).not.toContain('SILLYBUNNY_TEST_BASE_URL');
        expect(source).not.toContain('server.js');
    });

    test('every third-party action in the new workflows is pinned to a full commit SHA', () => {
        for (const name of ['release.yml', 'prepare-release.yml', 'post-release.yml', 'docker-publish.yml', 'release-checks.yml']) {
            const uses = [...readWorkflow(name).matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)].map(match => match[1]);
            expect(uses.length).toBeGreaterThan(0);
            for (const reference of uses) {
                expect(reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
            }
        }
    });
});
