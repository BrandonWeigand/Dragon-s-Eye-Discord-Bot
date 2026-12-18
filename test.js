/**
 * @file test.js
 * @summary Aggregates and runs the repository Node test suites.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

/**
 * ApplicationTestRunner application class.
 */
class ApplicationTestRunner {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.testFiles = [
            'tests/app.test.js',
            'projects/admin-commands/test.js',
            'projects/meetup/test.js',
            'projects/WouldYouRather/test.js',
            'projects/skillTree/test.js'
        ];
    }

/**
 * Executes run.
 * @returns {*|Promise<*>} Operation result.
 */
    run() {
        let failed = false;
        for (const testFile of this.testFiles) {
            const result = spawnSync(process.execPath, ['--test', path.resolve(__dirname, testFile)], {
                cwd: __dirname,
                stdio: 'inherit'
            });
            if (result.error) {
                console.error(`Unable to run ${testFile}: ${result.error.message}`);
                failed = true;
            } else if (result.status !== 0) {
                failed = true;
            }
        }

        if (failed) process.exitCode = 1;
    }
}

module.exports = new ApplicationTestRunner();

if (require.main === module) {
    module.exports.run();
}
