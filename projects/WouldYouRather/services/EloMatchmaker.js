/**
 * @file projects/WouldYouRather/services/EloMatchmaker.js
 * @summary Project implementation module for DiscordBot v2.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

/**
 * EloMatchmaker application class.
 */
class EloMatchmaker {
/**
 * Initializes a new instance.
 */
    constructor(random = Math.random) {
        this.random = random;
    }

/**
 * Executes choosePair.
 * @returns {*|Promise<*>} Operation result.
 */
    choosePair(scenarios, scenarioAId, scenarioBId, poolSize = 5) {
        const active = scenarios.filter(scenario => scenario.status === 'active');
        if (active.length < 2) throw new Error('At least two active scenarios are required to start a poll.');

        const selectedB = scenarioBId
            ? active.find(scenario => scenario.scenario_id === scenarioBId)
            : null;
        if (scenarioBId && !selectedB) throw new Error('Scenario B must be an active scenario.');
        const scenarioA = scenarioAId
            ? active.find(scenario => scenario.scenario_id === scenarioAId)
            : this.pick(active.filter(scenario => scenario.scenario_id !== selectedB?.scenario_id));
        if (!scenarioA) throw new Error('Scenario A must be an active scenario.');

        let scenarioB;
        if (scenarioBId) {
            scenarioB = selectedB;
        } else {
            const candidates = active
                .filter(scenario => scenario.scenario_id !== scenarioA.scenario_id)
                .sort((left, right) =>
                    Math.abs(left.elo_rating - scenarioA.elo_rating) -
                        Math.abs(right.elo_rating - scenarioA.elo_rating) ||
                    left.scenario_id.localeCompare(right.scenario_id)
                )
                .slice(0, Math.max(1, poolSize));
            scenarioB = this.pick(candidates);
        }

        if (scenarioA.scenario_id === scenarioB.scenario_id) {
            throw new Error('A poll must use two different scenarios.');
        }
        return { scenarioA, scenarioB };
    }

/**
 * Executes calculateRatings.
 * @returns {*|Promise<*>} Operation result.
 */
    calculateRatings(ratingA, ratingB, votesA, votesB, kFactor = 32) {
        const expectedA = 1 / (1 + (10 ** ((ratingB - ratingA) / 400)));
        const actualA = votesA === votesB ? 0.5 : votesA > votesB ? 1 : 0;
        const actualB = 1 - actualA;
        const newRatingA = Math.round(ratingA + kFactor * (actualA - expectedA));
        const newRatingB = Math.round(ratingB + kFactor * (actualB - (1 - expectedA)));
        return {
            ratingA: newRatingA,
            ratingB: newRatingB,
            deltaA: newRatingA - ratingA,
            deltaB: newRatingB - ratingB,
            winner: votesA === votesB ? null : votesA > votesB ? 'A' : 'B'
        };
    }

/**
 * Executes pick.
 * @returns {*|Promise<*>} Operation result.
 */
    pick(items) {
        if (items.length === 0) throw new Error('No scenarios are available for matchmaking.');
        return items[Math.floor(this.random() * items.length)];
    }
}

module.exports = EloMatchmaker;
