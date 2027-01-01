import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

import { CheckRepoActions } from 'simple-git';

function getManifestRepoUrl(manifest) {
    const candidate = manifest?.homepage || manifest?.homePage;

    if (typeof candidate !== 'string' || !candidate) {
        return '';
    }

    try {
        const url = new URL(candidate);
        if (!['http:', 'https:'].includes(url.protocol)) {
            return '';
        }

        return url.href;
    } catch {
        return '';
    }
}

function clearDirectoryContents(directoryPath, keep = new Set()) {
    for (const entry of fs.readdirSync(directoryPath)) {
        if (keep.has(entry)) {
            continue;
        }

        fs.rmSync(path.join(directoryPath, entry), { recursive: true, force: true });
    }
}

function copyDirectoryContents(sourcePath, destinationPath) {
    for (const entry of fs.readdirSync(sourcePath)) {
        if (entry === '.git') {
            continue;
        }

        fs.cpSync(path.join(sourcePath, entry), path.join(destinationPath, entry), { recursive: true, force: true });
    }
}

async function getRemoteDefaultBranch(git) {
    try {
        await git.raw(['remote', 'set-head', 'origin', '-a']);
    } catch {
        // Fall through to the branch-list fallback below.
    }

    try {
        const symbolicRef = (await git.raw(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim();
        if (symbolicRef.startsWith('origin/')) {
            return symbolicRef.replace(/^origin\//, '');
        }
    } catch {
        // Fall through to the branch-list fallback below.
    }

    const remoteBranches = await git.branch(['-r']);
    const preferredBranch = ['main', 'master'].find(branch => remoteBranches.all.includes(`origin/${branch}`));
    if (preferredBranch) {
        return preferredBranch;
    }

    const firstRemoteBranch = remoteBranches.all.find(branch => branch.startsWith('origin/') && branch !== 'origin/HEAD');
    if (!firstRemoteBranch) {
        throw new Error('Could not determine the default remote branch.');
    }

    return firstRemoteBranch.replace(/^origin\//, '');
}

// A global extension can ship without `.git`. Make it a shallow checkout of its manifest homepage
// and commit the shipped files on top, so that the git routes can read it.
export async function ensureExtensionRepo({ openRepository, getManifest, prepareOriginRemote }, extensionPath, isGlobal = false) {
    const git = openRepository(extensionPath);
    try {
        const isRepo = await git.checkIsRepo(CheckRepoActions.IS_REPO_ROOT);
        if (isRepo) {
            return true;
        }
    } catch {
        // Continue into the bootstrap path below.
    }

    if (!isGlobal) {
        return false;
    }

    const manifest = await getManifest(extensionPath).catch(() => null);
    const repoUrl = getManifestRepoUrl(manifest);
    if (!repoUrl) {
        return false;
    }

    const snapshotPath = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-ext-'));

    try {
        copyDirectoryContents(extensionPath, snapshotPath);

        await git.init();
        await git.addRemote('origin', repoUrl);
        clearDirectoryContents(extensionPath, new Set(['.git']));
        await prepareOriginRemote(git);
        await git.raw(['fetch', '--depth', '1', 'origin']);

        const defaultBranch = await getRemoteDefaultBranch(git);
        await git.checkout(['-B', defaultBranch, `origin/${defaultBranch}`]);

        copyDirectoryContents(snapshotPath, extensionPath);
        await git.raw(['config', 'user.name', 'SillyBunny']);
        await git.raw(['config', 'user.email', 'sillybunny@local']);
        await git.add('.');

        const status = await git.status();
        if (status.files.length > 0) {
            await git.commit('SillyBunny bundled adjustments');
        }

        console.info(`Bootstrapped bundled extension repo at ${extensionPath} from ${repoUrl}`);
        return true;
    } catch (error) {
        clearDirectoryContents(extensionPath, new Set(['.git']));
        copyDirectoryContents(snapshotPath, extensionPath);
        fs.rmSync(path.join(extensionPath, '.git'), { recursive: true, force: true });
        console.error(`Failed to bootstrap bundled extension repo at ${extensionPath}`, error);
        return false;
    } finally {
        fs.rmSync(snapshotPath, { recursive: true, force: true });
    }
}
