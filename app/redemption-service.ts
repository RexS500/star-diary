import { childStarTotal, isCompletedStarRedemption, redemptionStarCost, type StarBalanceRedemptionLike } from "./star-balance.ts";

export class RedemptionError extends Error {
    status: number;
    constructor(message: string, status = 400) {
        super(message);
        this.status = status;
    }
}

type Snapshot = { revision: number; passwordHash: string; entries: string; redemptions: string; children: string; specialRewards: string };
type Saved = { state: string; revision: number };
type Input = {
    db: D1Database;
    familyId: string;
    childId: string;
    recordId: string;
    password: string;
    verifyPassword: (password: string, hash: string) => Promise<boolean>;
};

const snapshotSql = `SELECT updated_at AS revision,
    json_extract(data, '$.passwordHash') AS passwordHash,
    (SELECT json_group_array(json_object(
        'childId', json_extract(value, '$.childId'), 'amount', json_extract(value, '$.amount'),
        'type', json_extract(value, '$.type'), 'status', COALESCE(json_extract(value, '$.status'), 'completed'),
        'revokedAt', json_extract(value, '$.revokedAt'), 'deletedAt', json_extract(value, '$.deletedAt'),
        'deleteFlag', json_extract(value, '$.deleteFlag'), 'deleted', json_extract(value, '$.deleted'),
        'isDeleted', json_extract(value, '$.isDeleted'),
        'isCompleted', json(CASE WHEN json_type(value, '$.isCompleted') = 'false' THEN 'false' ELSE 'true' END)
    )) FROM json_each(data, '$.entries') WHERE json_extract(value, '$.childId') = ?) AS entries,
    COALESCE(json_extract(data, '$.redemptions'), '[]') AS redemptions,
    (SELECT json_group_array(json_object('id', json_extract(value, '$.id')))
        FROM json_each(data, '$.children')) AS children,
    COALESCE(json_extract(data, '$.specialRewards'), '[]') AS specialRewards
    FROM family_state WHERE family_id = ?`;
const safeStateSql = `SELECT json_remove(data,
    '$.preparedDateV1', '$.passwordHash', '$.securityAnswerHash', '$.securityFailedAttempts',
    '$.securityLockedUntil', '$.securityResetTokenHash', '$.securityResetTokenExpiresAt'
    ) AS state, updated_at AS revision FROM family_state WHERE family_id = ?`;
export async function confirmStoredRedemption(input: Input) {
    const { db, familyId, childId, recordId } = input;
    let verifiedHash: string | undefined;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const row = await db.prepare(snapshotSql).bind(childId, familyId).first<Snapshot>();
        if (!row) throw new RedemptionError("找不到家庭資料", 404);
        const hash = row.passwordHash || "";
        if (verifiedHash !== hash) {
            if (hash && !await input.verifyPassword(input.password, hash)) throw new RedemptionError("密碼錯誤", 403);
            verifiedHash = hash;
        }
        const redemptions: StarBalanceRedemptionLike[] = JSON.parse(row.redemptions);
        const index = redemptions.findIndex((item) => item.id === recordId && item.childId === childId);
        if (index < 0) throw new RedemptionError("找不到這筆兌換申請，請重新整理後再試", 404);
        const redemption = redemptions[index];
        const childIndex = JSON.parse(row.children).findIndex((child: {id: string}) => child.id === childId);
        if (childIndex < 0) throw new RedemptionError("找不到孩子資料", 404);
        if (isCompletedStarRedemption(redemption)) {
            const saved = await db.prepare(safeStateSql).bind(familyId).first<Saved>();
            if (!saved) throw new RedemptionError("找不到家庭資料", 404);
            return {
                ...saved,
                redemption,
                alreadyCompleted: true
            };
        }
        if (redemption.status !== "pending" || redemption.deletedAt || redemption.deleted || redemption.isDeleted || redemption.deleteFlag) throw new RedemptionError("只有待確認的申請可以兌換", 409);
        const cost = redemptionStarCost(redemption);
        const balance = childStarTotal(JSON.parse(row.entries), redemptions, childId);
        const special = redemption.source === "special";
        const stock: {name: string; stock: number}[] = JSON.parse(row.specialRewards);
        const stockIndex = stock.findIndex((item) => item.name === redemption.reward);
        if (special && (stockIndex < 0 || !Number.isFinite(Number(stock[stockIndex].stock)) || Number(stock[stockIndex].stock) < 1)) throw new RedemptionError("特殊獎勵庫存不足", 409);
        if (!special && (cost <= 0 || balance < cost)) throw new RedemptionError("星星不足，無法確認", 409);
        const completed = {
            ...redemption,
            status: "completed",
            cost,
            completedAt: new Date().toISOString()
        };
        const revision = Math.max(Date.now(), Number(row.revision) + 1);
        const args = [
            `$.redemptions[${index}]`,
            JSON.stringify(completed),
            `$.children[${childIndex}].stars`,
            balance - cost
        ];
        if (special) args.push(`$.specialRewards[${stockIndex}].stock`, Number(stock[stockIndex].stock) - 1);
        const update = await db.prepare(`UPDATE family_state
            SET data = json_set(data, ?, json(?), ?, ?${special ? ", ?, ?" : ""}), updated_at = ?
            WHERE family_id = ? AND updated_at = ?`).bind(...args, revision, familyId, row.revision).run();
        if (Number(update.meta.changes) !== 1) continue;
        const saved = await db.prepare(safeStateSql).bind(familyId).first<Saved>();
        if (!saved) throw new RedemptionError("找不到家庭資料", 404);
        return {
            ...saved,
            redemption: completed,
            alreadyCompleted: false
        };
    }
    throw new RedemptionError("資料正在更新，請稍後再次確認", 409);
}
