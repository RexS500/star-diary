export type RewardOrder = "custom" | "costAsc" | "costDesc" | "newest";
type RewardItem = { id: string; name: string; cost: number; createdAt?: string; legacyOrder?: number };

const searchKey = (text: string) => text.normalize("NFKC").trim().toLocaleLowerCase("zh-TW");

export function visibleRewards<T extends RewardItem>(
    rewards: T[], query: string, order: RewardOrder, editing?: RewardItem,
): T[] {
    const term = searchKey(query);
    // Use the initial name and price until the editor closes, so typing can't hide or move it.
    const rows = rewards.map((reward, index) => ({
        reward, index, key: reward.id === editing?.id ? editing : reward,
    })).filter(row => !term || searchKey(row.key.name).includes(term));
    if (order === "costAsc" || order === "costDesc") {
        const sign = order === "costAsc" ? 1 : -1;
        rows.sort((a,b) => sign * (a.key.cost - b.key.cost));
    } else if (order === "newest") {
        rows.sort((a,b) => (b.key.createdAt || "").localeCompare(a.key.createdAt || "") ||
            (b.key.legacyOrder ?? b.index) - (a.key.legacyOrder ?? a.index));
    }
    return rows.map(row => row.reward);
}

export function moveReward<T extends RewardItem>(rewards: T[], id: string, step: -1 | 1): T[] {
    const index = rewards.findIndex(item => item.id === id), target = index + step;
    if (index < 0 || target < 0 || target >= rewards.length) return rewards;
    // Earlier versions appended prizes without saving their creation time.
    const ordered = rewards.map((item, i) => item.createdAt || item.legacyOrder !== undefined
        ? item : { ...item, legacyOrder: i });
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    return ordered;
}
