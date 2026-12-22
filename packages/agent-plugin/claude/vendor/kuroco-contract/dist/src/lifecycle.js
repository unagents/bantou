export const RUN_STATES = ['starting', 'running', 'terminal', 'closed'];
const NEXT = {
    starting: ['running', 'terminal'], // 開始失敗は starting から直接終端
    running: ['terminal'],
    terminal: ['closed'],
    closed: [],
};
export function canTransition(from, to) {
    return NEXT[from].includes(to);
}
