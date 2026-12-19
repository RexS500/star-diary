import { childStarTotal, redemptionStarCost } from "./star-balance.ts";
import type { DailyTaskRecord } from "./daily-task-logic.ts";

export type Selection = { kind: "task" | "entry" | "redemption"; id: string; childId: string };
type Item = Record<string, unknown>;
type Family = {
    children: Item[]; entries: Item[]; redemptions: Item[]; dailyTaskRecords: DailyTaskRecord[];
    rewards: Item[]; specialRewards: Item[];
};
export class OperationError extends Error {
    status: number;
    constructor(message: string, status = 409) { super(message); this.status = status; }
}
function ensure(value: unknown, message: string): asserts value {
    if (!value) throw new OperationError(message);
}
function requireChild(state: Family, childId: unknown) {
    const child = state.children.find(c => c.id === childId);
    ensure(child && typeof childId === "string" && childId, "找不到孩子，請重新整理");
    return childId;
}
function identifier(id: unknown) {
    ensure(typeof id === "string" && id.trim() && id.length <= 128, "紀錄編號不完整");
    return id;
}
function amount(value: unknown) {
    ensure(typeof value === "number" && Number.isSafeInteger(value) && value > 0, "數量必須是正整數");
    return value;
}
function stockChange(state: Family, name: unknown, delta: number) {
    const reward = state.specialRewards.find(r => r.name === name);
    const stock = Number(reward?.stock ?? 0) + delta;
    ensure(Number.isSafeInteger(stock) && stock >= 0, `「${name}」庫存不足，請核對已兌換的數量`);
    if (reward) reward.stock = stock;
    else state.specialRewards.push({ id:crypto.randomUUID(), name, icon:"🎁", stock, cost:0, source:"special" });
}
function localTime(iso: string) {
    return new Date(iso).toLocaleString("zh-TW", { timeZone:"Asia/Taipei", hour12:false });
}
function active(item: Item) {
    return !(item.deletedAt || item.deleted || item.isDeleted || item.deleteFlag || item.revokedAt);
}
function fulfill(state: Family, item: Item, now: string, balances: Map<string, number>) {
    const childId = requireChild(state, item.childId);
    ensure(item.status === "pending" && active(item), "有申請已被處理，請更新後再選取");
    const cost = redemptionStarCost(item);
    if (item.source === "special") stockChange(state, item.reward, -1);
    else {
        const balance = balances.get(childId) ?? childStarTotal(state.entries, state.redemptions, childId);
        ensure(cost > 0 && balance >= cost, `「${item.reward}」星星不足，尚未扣星`);
        balances.set(childId, balance - cost);
    }
    Object.assign(item, {status:"completed", cost, completedAt:now});
}

// Build a fresh, allowlisted snapshot. In particular the phone cannot supply a cheaper total.
export function redeemReward(state: Family, record: Item, direct: boolean, now: string) {
    const id = identifier(record.id), childId = requireChild(state, record.childId);
    const quick = record.quick === true, special = record.source === "special";
    const name = quick && typeof record.reward === "string" ? record.reward.trim() : record.reward;
    if (quick) {
        ensure(record.source === "star" && record.rewardId == null, "快速兌換只能使用星星");
        ensure(typeof name === "string" && name.length > 0 && name.length <= 80, "請填寫 1 至 80 字的獎品名稱");
    }
    const prior = state.redemptions.find(item => item.id === id);
    if (prior) {
        ensure(prior.childId === childId && prior.reward === name && prior.cost === record.cost &&
            (prior.quick === true) === quick && (prior.source === "special") === special &&
            (!direct || prior.status === "completed"), "申請編號衝突，請重新整理");
        return false;
    }
    let cost: number;
    if (quick) {
        cost = amount(record.cost);
    } else {
        const reward = (special ? state.specialRewards : state.rewards).find(r =>
            (record.rewardId ? r.id === record.rewardId : r.name === name) && r.name === name);
        ensure(reward, "獎勵已變更，請重新選擇");
        cost = special ? 0 : amount(reward.cost);
        ensure(record.cost === cost, "獎勵所需的星星已變更，請重新確認");
        if (special) ensure(Number(reward.stock) > 0, "特殊獎勵已無庫存");
    }
    if (!special && !direct) ensure(childStarTotal(state.entries, state.redemptions, childId) >= cost, "星星不足，請重新整理");
    const item = {id, childId, reward:name, cost, date:localTime(now), createdAt:now, status:"pending",
        source:special?"special":"star", ...(quick ? {quick:true} : {})};
    if (direct) fulfill(state, item, now, new Map());
    state.redemptions.unshift(item);
    return true;
}

export function editEntry(state: Family, record: Item, remove: boolean, now: string) {
    const id = identifier(record.id), childId = requireChild(state, record.childId);
    const prior = state.entries.find(item => item.id === id);
    if (remove) {
        ensure(prior && prior.childId === childId, "這筆紀錄已不存在");
        ensure(prior.sourceType !== "daily_task", "請到任務頁撤銷每日任務");
        if (prior.type === "special" && (prior.status ?? "completed") === "completed" && active(prior)) {
            stockChange(state, prior.title, -amount(prior.amount));
        }
        state.entries = state.entries.filter(item => item !== prior);
        return true;
    }
    if (prior) {
        ensure(prior.childId === childId && prior.type === record.type && prior.amount === record.amount && prior.title === record.title, "紀錄編號衝突，請重試");
        return false;
    }
    const {type, title} = record;
    ensure((type === "star" || type === "deduct" || type === "special") && typeof title === "string" && title.trim(), "請填寫紀錄內容");
    const count = amount(record.amount);
    const occurredAt = record.occurredAt ?? now;
    ensure(typeof occurredAt === "string" && Date.parse(occurredAt) <= Date.parse(now), "紀錄時間不可晚於現在");
    const sourceType = type === "special" ? "special_reward" : record.sourceType === "quick_add" && type === "star" ? "quick_add" : record.sourceType === "quick_deduct" && type === "deduct" ? "quick_deduct" : "manual";
    if (type === "special") stockChange(state, title.trim(), count);
    state.entries.unshift({id, childId, title:title.trim(), amount:count, type, date:localTime(occurredAt), occurredAt, createdAt:now, status:"completed", sourceType});
    return true;
}

// Operate on a private snapshot. The caller commits once, only if every selection still matches.
export function approveSelection(state: Family, items: Selection[], complete: (task: DailyTaskRecord) => void, now: string) {
    ensure(Array.isArray(items) && items.length > 0 && items.length <= 50, "一次請選擇 1 到 50 筆");
    const seen = new Set<string>(), redemptions: Item[] = [];
    for (const item of items) {
        const id = identifier(item?.id), childId = requireChild(state, item.childId);
        const key = item.kind + "/" + id;
        ensure(!seen.has(key), "選取項目重複");
        seen.add(key);
        const matches = (row: {id?: unknown; childId?: unknown}) => row.id === id && row.childId === childId;
        if (item.kind === "task") {
            const task = state.dailyTaskRecords.find(matches);
            ensure(task?.status === "pending_approval", "任務狀態已變更，請更新後再試");
            complete(task);
        } else if (item.kind === "entry") {
            const entry = state.entries.find(matches);
            ensure(entry?.status === "pending" && active(entry) && entry.sourceType !== "daily_task", "星星紀錄狀態已變更");
            if (entry.type === "special") stockChange(state, entry.title, amount(entry.amount));
            entry.status = "completed";
        } else {
            ensure(item.kind === "redemption", "無法識別的待辦項目");
            const red = state.redemptions.find(matches);
            ensure(red, "找不到這筆兌換申請");
            redemptions.push(red);
        }
    }
    const balances = new Map<string, number>();
    for (const red of redemptions) fulfill(state, red, now, balances);
    return true;
}
