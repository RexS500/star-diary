export type Release = { version: string; build: string; notes: string[] };

export function releaseKey(release: Pick<Release, "version" | "build">) {
  return release.version + ":" + release.build;
}

// A waiting worker may belong to the page we just loaded. Only the live version
// endpoint can tell us whether the running UI actually needs an update.
export function availableRelease(value: unknown, current: Pick<Release, "version" | "build">): Release | null {
  if (!value || typeof value !== "object") return null;
  const { version, build, notes } = value as Partial<Release>;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) return null;
  const remoteBuild = typeof build === "string" ? build : "";
  if (version === current.version) {
    if (!remoteBuild || remoteBuild === current.build) return null;
  } else {
    const local = current.version.split(".").map(Number);
    const delta = version.split(".").map((v,i) => Number(v) - local[i]).find(n => n !== 0);
    if (!delta || delta < 0) return null;
  }
  return {
    version, build: remoteBuild,
    notes: Array.isArray(notes) ? notes.filter((note): note is string => typeof note === "string" && !!note.trim()) : [],
  };
}

export function updateBlockReason(page: Pick<Document, "querySelector">) {
  if (page.querySelector('[data-update-busy="true"]')) return "正在處理資料，請等操作完成後再更新。";
  if (page.querySelector('[data-update-dirty="true"]')) return "還有未儲存的內容，請先儲存或取消變更，再按「立即更新」。";
  if (page.querySelector('.modal-back, [role="dialog"], dialog[open]')) return "請先完成或關閉目前的操作視窗，再更新。";
  return "";
}
