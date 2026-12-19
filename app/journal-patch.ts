// New records are prepended just like the server. Existing requests keep their position.
export function mergeJournalRows<T extends {id:string}>(current:T[], updates:T[], removed?:string):T[] {
    if (!updates.length && !removed) return current;
    const incoming=new Map(updates.map(row=>[row.id,row]));
    const kept:T[]=[];
    for (const row of current) {
        if (row.id===removed) continue;
        kept.push(incoming.get(row.id) ?? row);
        incoming.delete(row.id);
    }
    return [...incoming.values(), ...kept];
}
