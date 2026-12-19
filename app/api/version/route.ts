const releaseNotes: Record<string, string[]> = {
  "1.2.1": [
    "有新版本時，打開星星日記就能在上方看到通知，並查看本次更新內容。",
    "選擇「稍後提醒」後，這次使用期間不再提醒同一版。",
    "還有未儲存的變更時，會先提醒你儲存，再進行更新。",
  ],
};

export async function GET() {
  return Response.json(
    {
      version: __STAR_DIARY_VERSION__,
      build: __STAR_DIARY_BUILD_ID__,
      notes: releaseNotes[__STAR_DIARY_VERSION__] ?? [],
    },
    { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } },
  );
}
