/**
 * The agents that run or wait for their turn. Cancel on the card of one of them ends them all, so its label follows this number.
 * @param {() => void} onChange
 */
export function createAgentLine(onChange) {
    /** Each pass, by the ids of its agents that have not ended. @type {Set<Set<string>>} */
    const passes = new Set();

    /**
     * Names the agents of a pass before the first one runs.
     * @param {{ id: string }[]} agents
     * @returns {() => void} Ends the pass, also when some of its agents never ran.
     */
    function expect(agents) {
        const pass = new Set(agents.map(({ id }) => id));
        passes.add(pass);
        onChange();
        return () => {
            passes.delete(pass);
            onChange();
        };
    }

    /**
     * @param {{ id: string }} agent One that no pass expects stands for itself.
     * @returns {() => void} Ends its run.
     */
    function start({ id }) {
        const pass = [...passes].find(ids => ids.has(id));
        if (!pass) {
            const self = new Set([Symbol(id)]);
            passes.add(self);
            onChange();
            return () => {
                passes.delete(self);
                onChange();
            };
        }
        return () => {
            pass.delete(id);
            onChange();
        };
    }

    return {
        expect,
        start,
        get size() {
            return [...passes].reduce((sum, { size }) => sum + size, 0);
        },
    };
}
