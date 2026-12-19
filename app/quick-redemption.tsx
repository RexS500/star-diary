"use client";

import { useEffect, useRef, useState } from "react";

type Props = {
    childName: string;
    balance: number;
    pending: boolean;
    busy: boolean;
    onClose: () => void;
    onSubmit: (name: string, cost: number, reportError: (message: string) => void) => Promise<void>;
};

export function QuickRedemption({ childName, balance, pending, busy, onClose, onSubmit }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const submitting = useRef(false);
    const [name, setName] = useState("");
    const [stars, setStars] = useState("");
    const [error, setError] = useState("");
    const cost = Number(stars);
    const validCost = /^[0-9]+$/.test(stars) && Number.isSafeInteger(cost) && cost > 0;
    const remaining = balance - cost;
    const valid = Boolean(name.trim()) && validCost && remaining >= 0;

    useEffect(() => {
        const node = dialog.current!;
        const trigger = document.activeElement;
        if (node.showModal) node.showModal();
        else node.setAttribute("open", "");
        node.querySelector("input")?.focus();
        return () => {
            node.close?.();
            if (trigger instanceof HTMLElement) trigger.focus({preventScroll:true});
        };
    }, []);

    async function submit() {
        if (busy || submitting.current || !valid) return;
        submitting.current = true;
        setError("");
        try { await onSubmit(name.trim(), cost, setError); }
        finally { submitting.current = false; }
    }
    return <dialog className="quick-redemption" ref={dialog} data-no-pull-refresh aria-labelledby="quick-title"
        onCancel={event => { event.preventDefault(); if (!busy && !submitting.current) onClose(); }}>
        <form onSubmit={event => {event.preventDefault(); void submit()}}>
            <h2 id="quick-title">⚡ 快速兌換</h2>
            <p><strong>{childName}</strong> 目前有 <strong>{balance}</strong> 顆星星</p>
            <label>換什麼？
                <input required maxLength={80} value={name} disabled={busy} placeholder="例如，冰淇淋" autoComplete="off"
                    onChange={e => {setName(e.target.value); setError("")}} />
            </label>
            <label>使用幾顆星？
                <input required type="text" inputMode="numeric" pattern="[0-9]*" value={stars} placeholder="輸入星星數量"
                    disabled={busy} aria-describedby="quick-balance" aria-invalid={!!stars && (!validCost || remaining < 0)}
                    onChange={e => {setStars(e.target.value.normalize("NFKC")); setError("")}} />
            </label>
            <div id="quick-balance" role="status" className={stars && (!validCost || remaining < 0) ? "invalid" : ""}>
                {!stars ? "這次的獎品不會加入星星寶庫" : !validCost ? "請輸入大於 0 的整數" :
                    remaining < 0 ? "星星不足，還差 " + -remaining + " 顆" :
                    (pending ? "家長確認後預計剩下 " : "兌換後剩下 ") + remaining + " 顆星星"}
            </div>
            {pending && <small>送出申請時不扣星，等家長確認後才會扣除。</small>}
            {error && <p role="alert" className="invalid">{error}</p>}
            <footer>
                <button type="button" onClick={onClose} disabled={busy}>取消</button>
                <button type="submit" disabled={busy || !valid}>{busy ? "處理中…" : pending ? "送出申請" : "確認兌換"}</button>
            </footer>
        </form>
    </dialog>;
}
