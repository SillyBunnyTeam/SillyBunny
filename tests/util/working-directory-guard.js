import process from 'node:process';

/**
 * Runs one test file and fails it when the file leaves the process working
 * directory changed. Jest runs many files one after another in one worker and
 * never resets the directory, so a leak moves every later file in that worker.
 *
 * This wraps the runner and is not a `setupFilesAfterEnv` file because a hook
 * registered there runs before the test file's own `afterAll` restore, so it
 * would flag every file that restores correctly.
 * @template T
 * @param {string} testPath Path of the test file, for the message.
 * @param {() => Promise<T>} runTestFile Runs the file and resolves to its Jest result.
 * @returns {Promise<T>} The result, marked as failed on a leak.
 */
export async function failOnWorkingDirectoryLeak(testPath, runTestFile) {
    const startDirectory = process.cwd();
    const result = await runTestFile();
    const endDirectory = process.cwd();
    if (endDirectory === startDirectory) {
        return result;
    }

    // Undo the leak so the next file in this worker starts where this one did and fails alone.
    process.chdir(startDirectory);
    const message = [
        `${testPath} changed the working directory and did not restore it.`,
        `  at start: ${startDirectory}`,
        `  at end:   ${endDirectory}`,
        'Capture process.cwd() before process.chdir() and restore it in afterAll (or in a finally block).',
        'Never derive the repository root from process.cwd(); use path.dirname(fileURLToPath(import.meta.url)).',
    ].join('\n');
    const failed = /** @type {any} */ (result);
    failed.testExecError = { message, stack: message };
    failed.failureMessage = `${failed.failureMessage ?? ''}\n  ● Test suite failed to run\n\n${message}\n`;
    return failed;
}
