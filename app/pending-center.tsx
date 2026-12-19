"use client";

import { useMemo, useState } from "react";
import type { Selection } from "./journal-operations";
import { redemptionStarCost, type StarBalanceRedemptionLike } from "./star-balance";
import type { DailyTaskRecord } from "./daily-task-logic";

type QueueRow = Selection & { title: string; time: string; delta: number; stock: number };
type Source = {
    children: { id:string; name:string }[];
    entries: { id:string; childId:string; status?:string; type:string; title:string; date:string; amount:number }[];
    dailyTaskRecords: DailyTaskRecord[];
    redemptions: (StarBalanceRedemptionLike & { id:string; childId:string; reward:string; date:string })[];
};
const keyOf = (row: Selection) => JSON.stringify([row.kind,row.childId,row.id]);
const sign = (value: number) => value > 0 ? "+" + value : String(value);
const labels = {task:"任務",entry:"紀錄",redemption:"兌換"};
export function pendingRows(data: Source) {
    const valid = new Set(data.children.map(child=>child.id));
    const rows: QueueRow[] = [];
    for (const t of data.dailyTaskRecords) if (t.status==="pending_approval" && valid.has(t.childId)) {
        rows.push({kind:"task",id:t.id,childId:t.childId,title:t.titleSnapshot,time:t.date,delta:t.rewardStarsSnapshot,stock:0});
    }
    for (const e of data.entries) if (e.status==="pending" && valid.has(e.childId)) {
        rows.push({kind:"entry",id:e.id,childId:e.childId,title:e.title,time:e.date,delta:e.type==="special"?0:e.type==="star"?e.amount:-e.amount,stock:e.type==="special"?e.amount:0});
    }
    for (const r of data.redemptions) if (r.status==="pending" && valid.has(r.childId)) {
        rows.push({kind:"redemption",id:r.id,childId:r.childId,title:r.reward,time:r.date,delta:-redemptionStarCost(r),stock:r.source==="special"?-1:0});
    }
    return rows;
}

export function PendingCenter({data, busy, approve}:{
    data: Source; busy: boolean; approve:(rows:Selection[])=>Promise<boolean>;
}) {
    const rows = useMemo(()=>pendingRows(data),[data]);
    const [filter,setFilter] = useState("");
    const [picked,setPicked] = useState<string[]>([]);
    const visible = filter ? rows.filter(row=>row.childId===filter) : rows;
    const selected = visible.filter(row=>picked.includes(keyOf(row)));
    const subtotal = data.children.flatMap(child=>{
        const items = selected.filter(row=>row.childId===child.id);
        if (!items.length) return [];
        const stars = items.reduce((sum,row)=>sum+row.delta,0);
        const stock = items.filter(row=>row.stock).map(row=>row.title+" "+sign(row.stock)+" 個");
        return [[child.name+" "+sign(stars)+" ★",...stock].join("、")];
    });
    async function confirmPicked() {
        const details = selected.map(row=>[data.children.find(c=>c.id===row.childId)?.name, row.title, row.stock?sign(row.stock)+" 個":sign(row.delta)+" ★"].join(" · "));
        if (!selected.length || busy || !window.confirm(["確認這 "+selected.length+" 筆？",...subtotal,"",...details,"","若有兌換，請確認獎品已交付。"].join("\n"))) return;
        if (await approve(selected.map(({kind,id,childId})=>({kind,id,childId})))) setPicked([]);
    }
    if (!rows.length) return <p className="pending-clear">✓ 全家待辦都處理好了</p>;
    return <section className="pending-center" aria-label="全家待辦">
        <header><h2>待辦中心 <span>{rows.length}</span></h2>
            <select aria-label="篩選待辦孩子" value={filter} onChange={e=>{setFilter(e.target.value);setPicked([])}} disabled={busy}>
                <option value="">全部孩子</option>{data.children.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button type="button" disabled={busy||!visible.length} onClick={()=>setPicked(selected.length?[]:visible.slice(0,50).map(keyOf))}>{selected.length?"取消全選":visible.length>50?"選前 50 筆":"全選"}</button>
        </header>
        <div className="pending-list">
            {visible.map(row=>{
                const key=keyOf(row), checked=picked.includes(key);
                return <label key={key}>
                    <input type="checkbox" disabled={busy||(!checked&&selected.length>=50)} checked={checked} onChange={()=>setPicked(current=>checked?current.filter(k=>k!==key):[...current,key])}/>
                    <span><strong>{data.children.find(c=>c.id===row.childId)?.name} · {row.title}</strong><small>{labels[row.kind]} · {row.time}</small></span>
                    <b className={row.delta<0||row.stock<0?"red":""}>{row.stock?sign(row.stock)+" 個":sign(row.delta)+" ★"}</b>
                </label>;
            })}
            {!visible.length && <p>這位孩子沒有待辦事項</p>}
        </div>
        <footer><span aria-live="polite">{subtotal.join(" ｜ ")||"勾選後可一起確認，每次最多 50 筆"}</span>
            <button type="button" className="primary" disabled={busy||!selected.length} onClick={()=>void confirmPicked()}>{busy?"處理中…":"確認 "+selected.length+" 筆"}</button>
        </footer>
    </section>;
}
