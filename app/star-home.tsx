"use client";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { mergeJournalRows } from "./journal-patch";
import { SettingsSummary, revealEditor } from "./settings-summary";
import { moveReward, visibleRewards, type RewardOrder } from "./reward-list";
import { QuickRedemption } from "./quick-redemption";
import { signOut } from "next-auth/react";
import { buildAnalyticsWorkbook } from "./excel-export";
import {
    buildAnalyticsReport,
    earliestAnalyticsDate,
    resolveAnalyticsDateRange,
    splitAnalyticsRangeIntoWeekPeriods,
    type AnalyticsRangePreset,
} from "./analytics-report";
import { clonePersistedState, settingsSignature } from "./settings-draft";
import { acceptsEditableIntegerDraft, normalizeEditableInteger, validEditableInteger } from "./integer-input-logic";
import { formatTaipeiOccurrence, isFutureTaipeiDateTime, taipeiDateTimeInput, taipeiLocalToIso } from "./record-time";
import { validatePasswordPair, validateSecuritySetup } from "./security-logic";
import {
    DEFAULT_DAILY_TASK_SETTINGS,
    addCalendarDays,
    calculateTaskStreak,
    compareDailyTaskDefinitions,
    currentDefinitionBackfillCandidates,
    dailyTaskDayView,
    formatTaipeiDate,
    formatTaipeiTime,
    goalResult,
    taipeiDateKey,
    taskGoalSettingsForRecords,
    taskSettingsForChild,
    weeklyTaskProgress,
    type DailyTaskDefinition,
    type DailyTaskRecord,
    type DailyTaskSettings,
    type DailyTaskSettingsMap,
    type DailyTaskSortMode,
} from "./daily-task-logic";
import { OfficialTaskLibrary, type OfficialTaskAddConfig } from "./official-task-library-modal";
import { TIME_SLOT_META, type OfficialTaskTimeSlot } from "./official-task-library";
import { changeTemplateType, moveTemplateWithinType, normalizeTemplateSortOrders, orderedTemplatesByType, type QuickTemplateType } from "./quick-template-logic";
import { EVERY_DAY, WEEKDAYS, WEEKDAY_OPTIONS, WEEKEND, normalizeWeekdays, weekdayPreset } from "./weekday-selection";
import { calculateChildStarBalance, childStarTotal, logStarBalanceDebug, reconcileChildStarBalances, redemptionStarCost } from "./star-balance";
import { AccountManagement } from "./account-management";
import { APP_DATA_REFRESH_EVENT, type AppDataRefreshDetail, type AppRefreshResult } from "./app-refresh";
import { PwaUpdateSlot } from "./pwa-manager";
import { PullToRefresh } from "./pull-to-refresh";
import { encodeCanvasAsStoredWebp, prepareImageForCrop } from "./client-image-processing";
import {
    buildGraduatedHabitMetrics,
    buildTaskHealthMetrics,
    calculateFullCompletionStreak,
    calculateWeightedCompletionRate,
    type DailyTaskCompletionMetric,
    type TaskHealthMetric,
} from "./task-analytics";
import {
    entryAnalyticsDateKey, redemptionTimestamp,
    formatWeekRange,
    getWeeklyRedemptionSummary,
    getWeeklyStarAnalytics,
    sortRedemptionSummary,
    type RedemptionSortKey,
    type SortDirection,
    type StarCategory,
    type WeeklyStarAnalytics,
    type WeekPeriod,
} from "./analytics-logic";
type Child = {
    id: string;
    name: string;
    gender: "boy" | "girl";
    avatar: string;
    stars: number;
};
type Entry = {
    id: string;
    childId: string;
    title: string;
    amount: number;
    type: "star" | "deduct" | "special";
    date: string;
    status?: "pending" | "completed" | "revoked";
    source?: "star" | "special";
    sourceType?: "daily_task" | "quick_add" | "quick_deduct" | "special_reward" | "manual";
    sourceId?: string;
    occurredAt?: string;
    createdAt?: string;
    revokedAt?: string;
};
type Reward = {
    createdAt?: string;
    legacyOrder?: number;
    id: string;
    icon: string;
    name: string;
    cost: number;
    stock: number;
    image?: string;
    source?: "star" | "special";
};
type RewardIconAsset = {
    id: string;
    name: string;
    image: string;
    hash?: string;
    createdAt?: string;
};
type Template = {
    id: string;
    title: string;
    amount: number;
    type: "star" | "deduct" | "special";
    sortOrder?: number;
};
type Redeem = {
    quick?: boolean;
    id: string;
    childId: string;
    reward: string;
    cost: number;
    date: string;
    status?: "pending" | "completed" | "cancelled" | "rejected" | "failed";
    source?: "star" | "special";
    rewardNameSnapshot?: string;
    costSnapshot?: number;
    totalCost?: number;
    quantity?: number;
    completedAt?: string;
    createdAt?: string;
    updatedAt?: string;
};
type State = {
    children: Child[];
    entries: Entry[];
    rewards: Reward[];
    templates: Template[];
    redemptions: Redeem[];
    specialRewards: Reward[];
    rewardIconLibrary: RewardIconAsset[];
    dailyTasks: DailyTaskDefinition[];
    dailyTaskRecords: DailyTaskRecord[];
    dailyTaskSettings: DailyTaskSettingsMap;
    favoriteOfficialTaskIds: string[];
    dailyTaskSortMode: DailyTaskSortMode;
};
function withCalculatedStarBalances(state:State):State{
    return {...state,children:reconcileChildStarBalances(state.children,state.entries,state.redemptions)};
}
type CropTarget = { file: File; url: string; kind: "avatar" | "reward"; targetId: string };
type AnalysisFilter = "all" | "star" | "deduct";
type SettingsIntent =
    | { kind: "tab"; value: string }
    | { kind: "child"; value: string }
    | { kind: "childMode" };
type SettingsTabKey = "children" | "security" | "dailyTasks" | "quickActions" | "rewards";
const SETTINGS_TABS: Array<{ key: SettingsTabKey; icon: string; label: string }> = [
    { key: "children", icon: "👦", label: "孩子資料" },
    { key: "security", icon: "🔐", label: "安全設定" },
    { key: "dailyTasks", icon: "📋", label: "每日任務" },
    { key: "quickActions", icon: "✨", label: "快速指標" },
    { key: "rewards", icon: "🎁", label: "星星寶庫" },
];
function settingsTabFromHash(hash: string): SettingsTabKey | null {
    const value = hash.replace(/^#/, "");
    return SETTINGS_TABS.some(item => item.key === value) ? value as SettingsTabKey : null;
}
type PersistOptions = {
    preserveDraftOnFailure?: boolean;
    optimistic?: boolean;
    successMessage?: string;
    draftForRebase?: State;
};
type SecurityInfo = {
    configured: boolean;
    questionType: string;
    questionText: string;
    hint: string;
    lockedUntil?: string;
};
type SignedInAccount = {
    id: string;
    email: string;
    name: string | null;
    image: string | null;
    role: "owner" | "parent" | "child";
    boundChildId: string | null;
    childAccountMode: "personal" | "shared" | null;
};
type AccountAccessInfo = {
    role: SignedInAccount["role"];
    boundChildId: string | null;
    childAccountMode: SignedInAccount["childAccountMode"];
    permissions: Array<{ childId: string; canView: boolean; canOperate: boolean }>;
};
const SESSION_EXPIRED_EVENT = "star-diary:session-expired";

async function authenticatedFetch(input:RequestInfo|URL,init?:RequestInit){
    const timeout=new AbortController();
    const handle=setTimeout(()=>timeout.abort(),25000);
    const response=await fetch(input,{...init,signal:init?.signal??timeout.signal}).finally(()=>clearTimeout(handle));
    if(response.status===401&&typeof window!=="undefined")window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    return response;
}

function applyEditableSettings(base:State,settings:State):State{
    const starsByChild=new Map(base.children.map(child=>[child.id,child.stars]));
    return {
        ...base,
        children:clonePersistedState(settings.children).map(child=>({...child,stars:starsByChild.get(child.id)??child.stars})),
        templates:clonePersistedState(settings.templates),
        rewards:clonePersistedState(settings.rewards),
        rewardIconLibrary:clonePersistedState(settings.rewardIconLibrary),
        dailyTasks:clonePersistedState(settings.dailyTasks),
        dailyTaskSettings:clonePersistedState(settings.dailyTaskSettings),
        favoriteOfficialTaskIds:clonePersistedState(settings.favoriteOfficialTaskIds),
        dailyTaskSortMode:settings.dailyTaskSortMode,
    };
}

function prepareSettingsForSave(draft:State):State{
    const childIds=new Set(draft.children.map(child=>child.id));
    return {
        ...clonePersistedState(draft),
        dailyTasks:draft.dailyTasks.map(task=>{const applicableChildIds=task.applicableChildIds.filter(childId=>childIds.has(childId));return{...task,applicableChildIds,weekdays:normalizeWeekdays(task.weekdays),enabled:task.enabled&&applicableChildIds.length>0}}),
        dailyTaskSettings:Object.fromEntries(Object.entries(draft.dailyTaskSettings).filter(([childId])=>childIds.has(childId))),
    };
}
const fallback: State = { children: [], entries: [], rewards: [], templates: [], redemptions: [],specialRewards:[],rewardIconLibrary:[],dailyTasks:[],dailyTaskRecords:[],dailyTaskSettings:{},favoriteOfficialTaskIds:[],dailyTaskSortMode:"flow" };
const emptyChild:Child={id:"",name:"孩子",gender:"boy",avatar:"boy",stars:0};
const BUILTIN_REWARD_ICONS=[
    {value:"🎁",name:"禮物"},{value:"🍦",name:"冰淇淋"},{value:"🍭",name:"糖果"},{value:"🍔",name:"漢堡"},{value:"🍕",name:"披薩"},{value:"🧋",name:"飲料"},{value:"🎮",name:"遊戲"},{value:"📱",name:"手機／3C"},{value:"🎬",name:"電影"},{value:"📷",name:"相機"},{value:"🧸",name:"玩具"},{value:"⚽",name:"運動"},{value:"🏊",name:"游泳"},{value:"🚲",name:"腳踏車"},{value:"🎡",name:"遊樂園"},{value:"✈️",name:"旅行"},{value:"📚",name:"書籍"},{value:"⭐",name:"星星"},{value:"❤️",name:"愛心"},{value:"💰",name:"零用錢"}
];
const BUILTIN_TASK_ICONS=[{value:"🎒",name:"整理書包"},{value:"📚",name:"功課"},{value:"🪥",name:"刷牙"},{value:"🛏️",name:"整理房間"},{value:"🏊",name:"游泳"},{value:"🧹",name:"家事"},{value:"🍽️",name:"收拾餐具"},{value:"🛁",name:"洗澡"},{value:"👕",name:"整理衣物"},{value:"⭐",name:"其他"}];
const RECORD_TYPES:{value:Entry["type"];label:string}[]=[{value:"star",label:"加星"},{value:"deduct",label:"扣星"},{value:"special",label:"特殊獎勵"}];
const SECURITY_QUESTIONS=[
    {value:"pet",label:"我的第一隻寵物叫什麼名字？"},
    {value:"school",label:"我就讀的第一所小學是？"},
    {value:"food",label:"我最喜歡的食物是？"},
    {value:"nickname",label:"我的童年綽號是？"},
    {value:"city",label:"我出生的城市是？"},
    {value:"custom",label:"自訂問題"},
];
const rewardImageIdentity=(value:string)=>value.replace(/([?&])v=[^&]*/g,"").replace(/[?&]$/,"");
function rewardLibraryAfterReplacement(state:State,rewardId:string,previousImage?:string){
    if(!previousImage)return state.rewardIconLibrary;
    const previousIdentity=rewardImageIdentity(previousImage),stillUsed=state.rewards.some(reward=>reward.id!==rewardId&&rewardImageIdentity(reward.image||"")===previousIdentity);
    return stillUsed?state.rewardIconLibrary:state.rewardIconLibrary.filter(asset=>rewardImageIdentity(asset.image)!==previousIdentity);
}
const now = () => new Date().toLocaleString("zh-TW", { hour12: false,timeZone:"Asia/Taipei" });
const positiveInt = (value:unknown) => Math.max(1,Math.abs(Math.floor(Number(value)||1)));
const inputDate = (offset=0) => addCalendarDays(taipeiDateKey(),offset);
const entryTime = (value:string) => { if(!value)return Number.NaN;if(/^\d{4}-\d{2}-\d{2}T/.test(value))return Date.parse(value);const m=value.match(/(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:\D+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);return m?Date.UTC(+m[1],+m[2]-1,+m[3],+(m[4]||0)-8,+(m[5]||0),+(m[6]||0)):new Date(value).getTime() };
const entryDay = (value:string) => { if(!value)return "未知日期";if(/^\d{4}-\d{2}-\d{2}T/.test(value)){const d=new Date(value);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`}const m=value.match(/(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);return m?`${m[1]}-${m[2].padStart(2,"0")}-${m[3].padStart(2,"0")}`:"未知日期" };
const entryTimestamp = (entry:Entry) => {
    const occurred=entry.occurredAt?entryTime(entry.occurredAt):Number.NaN;
    if(Number.isFinite(occurred))return occurred;
    const created=entry.createdAt?entryTime(entry.createdAt):Number.NaN;
    return Number.isFinite(created)?created:entryTime(entry.date);
};
const entryDateKey = (entry:Entry) => {const time=entryTimestamp(entry);return Number.isFinite(time)?taipeiDateKey(time):entryDay(entry.date)};
const normalizeSeriesTitle = (value:string) => value.normalize("NFKC").trim().replace(/\s+/g," ").toLocaleLowerCase("zh-TW")||"未命名項目";
const seriesColor = (key:string) => {let hash=2166136261;for(let index=0;index<key.length;index++)hash=Math.imul(hash^key.charCodeAt(index),16777619);const value=hash>>>0;return `hsl(${200+value%88} ${62+(value>>>8)%13}% ${42+(value>>>16)%8}%)`};

function CropModal({target,onCancel,onError,onConfirm}:{target:CropTarget;onCancel:()=>void;onError:()=>void;onConfirm:(file:File)=>Promise<void>}){
    const [natural,setNatural]=useState({w:0,h:0}),[frameSize,setFrameSize]=useState({w:0,h:0}),[zoom,setZoom]=useState(1),[offset,setOffset]=useState({x:0,y:0}),[busy,setBusy]=useState(false);
    const frameRef=useRef<HTMLDivElement>(null),imageRef=useRef<HTMLImageElement>(null),drag=useRef<{id:number;x:number;y:number;ox:number;oy:number}|null>(null);
    const isAvatar=target.kind==="avatar";
    useEffect(()=>{const update=()=>{const r=frameRef.current?.getBoundingClientRect();if(r)setFrameSize({w:r.width,h:r.height})};update();window.addEventListener("resize",update);return()=>window.removeEventListener("resize",update)},[natural.w,isAvatar]);
    const base=natural.w&&frameSize.w?(isAvatar?Math.max(frameSize.w/natural.w,frameSize.h/natural.h):Math.min(frameSize.w/natural.w,frameSize.h/natural.h)):0;
    const imageSize={w:natural.w*base*zoom,h:natural.h*base*zoom};
    const limits={x:Math.abs(imageSize.w-frameSize.w)/2,y:Math.abs(imageSize.h-frameSize.h)/2};
    const clamp=(x:number,y:number)=>({x:Math.max(-limits.x,Math.min(limits.x,x)),y:Math.max(-limits.y,Math.min(limits.y,y))});
    function pointerDown(e:ReactPointerEvent<HTMLDivElement>){e.currentTarget.setPointerCapture(e.pointerId);drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,ox:offset.x,oy:offset.y}}
    function pointerMove(e:ReactPointerEvent<HTMLDivElement>){if(!drag.current||drag.current.id!==e.pointerId)return;setOffset(clamp(drag.current.ox+e.clientX-drag.current.x,drag.current.oy+e.clientY-drag.current.y))}
    function changeZoom(next:number){const previous=zoom||1,nextSize={w:natural.w*base*next,h:natural.h*base*next},nextLimits={x:Math.abs(nextSize.w-frameSize.w)/2,y:Math.abs(nextSize.h-frameSize.h)/2};setZoom(next);setOffset(current=>{const scaled={x:current.x*next/previous,y:current.y*next/previous};return{x:Math.max(-nextLimits.x,Math.min(nextLimits.x,scaled.x)),y:Math.max(-nextLimits.y,Math.min(nextLimits.y,scaled.y))}})}
    async function finish(){const image=imageRef.current,frame=frameRef.current;if(!image||!frame||!natural.w)return;setBusy(true);try{
        const output=512,outH=isAvatar?512:239,rect=frame.getBoundingClientRect(),ratio=output/rect.width,drawBase=(isAvatar?Math.max(rect.width/natural.w,rect.height/natural.h):Math.min(rect.width/natural.w,rect.height/natural.h))*zoom*ratio;
        const canvas=document.createElement("canvas");canvas.width=output;canvas.height=outH;const context=canvas.getContext("2d");if(!context)throw new Error("無法處理圖片");
        context.fillStyle="#f0f4fa";context.fillRect(0,0,output,outH);
        if(isAvatar){context.save();context.beginPath();context.arc(output/2,outH/2,output/2,0,Math.PI*2);context.clip()}
        context.drawImage(image,output/2+offset.x*ratio-natural.w*drawBase/2,outH/2+offset.y*ratio-natural.h*drawBase/2,natural.w*drawBase,natural.h*drawBase);
        if(isAvatar)context.restore();
        await onConfirm(await encodeCanvasAsStoredWebp(canvas));
    }finally{setBusy(false)}}
    return <div className="modal-back"><section className="modal crop-modal"><button className="close" onClick={onCancel}>×</button><h2>{isAvatar?"選取大頭照範圍":"選取獎品圖片範圍"}</h2><p className="crop-help">拖曳圖片調整位置，使用下方滑桿放大或縮小。</p><div ref={frameRef} className={`crop-frame ${isAvatar?"circle":"rectangle"}`} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={()=>drag.current=null} onPointerCancel={()=>drag.current=null}>
        <img ref={imageRef} src={target.url} alt="待裁切圖片" onError={onError} onLoad={e=>setNatural({w:e.currentTarget.naturalWidth,h:e.currentTarget.naturalHeight})} style={base?{width:imageSize.w,height:imageSize.h,left:`calc(50% + ${offset.x}px)`,top:`calc(50% + ${offset.y}px)`}:undefined}/>{isAvatar&&<span className="circle-guide"/>}
    </div><label className="zoom-control">圖片大小<input type="range" min="1" max="3" step="0.05" value={zoom} onChange={e=>changeZoom(+e.target.value)}/></label>{!isAvatar&&<p className="crop-note">直式照片會保留完整比例，左右自動使用網頁底色留白。</p>}<div className="crop-actions"><button onClick={onCancel}>取消</button><button className="primary" disabled={busy||!natural.w} onClick={finish}>{busy?"處理中…":"使用這個範圍"}</button></div></section></div>;
}

function UnsavedSettingsModal({returnFocus,onContinue,onDiscard}:{returnFocus:HTMLElement|null;onContinue:()=>void;onDiscard:()=>void}){
    const dialogRef=useRef<HTMLElement>(null),continueRef=useRef<HTMLButtonElement>(null);
    useEffect(()=>{
        const previousOverflow=document.body.style.overflow;
        document.body.style.overflow="hidden";
        const focusTimer=window.setTimeout(()=>continueRef.current?.focus(),0);
        return()=>{
            window.clearTimeout(focusTimer);
            document.body.style.overflow=previousOverflow;
            window.requestAnimationFrame(()=>returnFocus?.focus());
        };
    },[returnFocus]);
    function keyDown(event:ReactKeyboardEvent<HTMLElement>){
        if(event.key==="Escape"){event.preventDefault();onContinue();return}
        if(event.key!=="Tab")return;
        const focusable=[...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')||[])];
        if(!focusable.length){event.preventDefault();dialogRef.current?.focus();return}
        const first=focusable[0],last=focusable[focusable.length-1];
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
    }
    return <div className="modal-back unsaved-settings-backdrop"><section ref={dialogRef} className="modal unsaved-settings-modal" role="dialog" aria-modal="true" aria-labelledby="unsaved-settings-title" aria-describedby="unsaved-settings-description" tabIndex={-1} onKeyDown={keyDown}><h2 id="unsaved-settings-title">尚有未儲存的設定</h2><p id="unsaved-settings-description">離開後，尚未儲存的修改將會遺失。</p><div className="unsaved-settings-actions"><button type="button" ref={continueRef} className="continue-settings" onClick={onContinue}>繼續編輯</button><button type="button" className="discard-settings" onClick={onDiscard}>放棄修改</button></div></section></div>;
}

type EditableIntegerProps={value:number;onChange:(value:number)=>void;min?:number;max?:number;unit?:string;disabled?:boolean;fieldKey:string;onValidityChange?:(key:string,invalid:boolean)=>void;stepper?:boolean;resetSignal?:number};

function EditableIntegerDraft({value,onChange,min=1,max,unit,disabled=false,fieldKey,onValidityChange,stepper=true}:EditableIntegerProps){
    const [draft,setDraft]=useState(String(value));
    const key=fieldKey;
    const valid=(text:string)=>validEditableInteger(text,min,max);
    useEffect(()=>()=>onValidityChange?.(key,false),[key,onValidityChange]);
    function edit(text:string){
        if(!acceptsEditableIntegerDraft(text))return;
        setDraft(text);
        const isValid=valid(text);
        onValidityChange?.(key,!isValid);
        if(isValid)onChange(Number(text));
    }
    function normalize(){const next=normalizeEditableInteger(draft,min,max);setDraft(String(next));onValidityChange?.(key,false);if(next!==value)onChange(next)}
    function step(delta:number){const base=valid(draft)?Number(draft):value,next=Math.min(max??Number.MAX_SAFE_INTEGER,Math.max(min,base+delta));setDraft(String(next));onValidityChange?.(key,false);if(next!==value)onChange(next)}
    const input=<input type="text" inputMode="numeric" pattern="[0-9]*" min={min} max={max} step="1" value={draft} disabled={disabled} aria-invalid={!valid(draft)} onChange={event=>edit(event.target.value)} onBlur={normalize}/>;
    return <div className={`editable-integer${stepper?" has-stepper":""}`}><div className="integer-control">{stepper&&<button type="button" disabled={disabled||normalizeEditableInteger(draft,min,max)<=min} aria-label="減少 1" onClick={()=>step(-1)}>−</button>}{input}{stepper&&<button type="button" disabled={disabled||normalizeEditableInteger(draft,min,max)>=(max??Number.MAX_SAFE_INTEGER)} aria-label="增加 1" onClick={()=>step(1)}>＋</button>}</div>{unit&&<span className="integer-unit">{unit}</span>}</div>;
}

function EditableIntegerInput({resetSignal=0,...props}:EditableIntegerProps){return <EditableIntegerDraft key={resetSignal} {...props}/>}

function RecordModal({templates,allowBackdate,onClose,onSave,onValidationError}:{templates:Template[];allowBackdate:boolean;onClose:()=>void;onSave:(title:string,amount:number,type:Entry["type"],occurredAt?:string)=>Promise<boolean>;onValidationError:(message:string)=>void}){
    const [t,setT]=useState<Entry["type"]>("star"),[name,setName]=useState(""),[n,setN]=useState(0),[amountInvalid,setAmountInvalid]=useState(false),[amountReset,setAmountReset]=useState(0),[saving,setSaving]=useState(false),[recordDate,setRecordDate]=useState(()=>taipeiDateTimeInput().date),[recordTime,setRecordTime]=useState(()=>taipeiDateTimeInput().time);
    const recordValidity=useCallback((_:string,invalid:boolean)=>setAmountInvalid(invalid),[]);
    const backdropRef=useRef<HTMLDivElement>(null),focusedFieldRef=useRef<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement|null>(null),focusTimerRef=useRef<number|null>(null);
    const picks=templates.filter(item=>item.type===t);
    useEffect(()=>{
        const viewport=window.visualViewport,previousBodyOverflow=document.body.style.overflow,previousHtmlOverflow=document.documentElement.style.overflow;
        document.body.style.overflow="hidden";
        document.documentElement.style.overflow="hidden";
        const updateViewport=()=>{
            const backdrop=backdropRef.current;
            if(!backdrop)return;
            backdrop.style.setProperty("--record-viewport-height",`${viewport?.height??window.innerHeight}px`);
            backdrop.style.setProperty("--record-viewport-top",`${viewport?.offsetTop??0}px`);
            if(focusTimerRef.current!==null)window.clearTimeout(focusTimerRef.current);
            focusTimerRef.current=window.setTimeout(()=>{
                const field=focusedFieldRef.current;
                if(field&&document.activeElement===field)field.scrollIntoView({block:"nearest",inline:"nearest",behavior:"smooth"});
            },180);
        };
        updateViewport();
        viewport?.addEventListener("resize",updateViewport);
        viewport?.addEventListener("scroll",updateViewport);
        return()=>{
            if(focusTimerRef.current!==null)window.clearTimeout(focusTimerRef.current);
            viewport?.removeEventListener("resize",updateViewport);
            viewport?.removeEventListener("scroll",updateViewport);
            document.body.style.overflow=previousBodyOverflow;
            document.documentElement.style.overflow=previousHtmlOverflow;
        };
    },[]);
    function focusField(event:ReactFocusEvent<HTMLElement>){
        const field=event.target;
        if(!(field instanceof HTMLInputElement||field instanceof HTMLTextAreaElement||field instanceof HTMLSelectElement))return;
        focusedFieldRef.current=field;
        if(focusTimerRef.current!==null)window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current=window.setTimeout(()=>{
            if(document.activeElement===field)field.scrollIntoView({block:"nearest",inline:"nearest",behavior:"smooth"});
        },220);
    }
    async function save(){
        if(saving)return;
        if(!name.trim())return onValidationError("請填寫內容");
        if(amountInvalid||!Number.isFinite(n)||n<1)return onValidationError(t==="special"?"請填寫至少 1 個獎勵":"請輸入至少 1 顆星");
        const occurredAt=allowBackdate?taipeiLocalToIso(recordDate,recordTime):undefined;
        if(allowBackdate&&!occurredAt)return onValidationError("請選擇有效的紀錄日期與時間");
        if(allowBackdate&&isFutureTaipeiDateTime(recordDate,recordTime))return onValidationError("紀錄時間不可晚於現在");
        setSaving(true);
        try{if(await onSave(name,t==="deduct"?-n:n,t,occurredAt))onClose()}finally{setSaving(false)}
    }
    function setNow(){
        const value=taipeiDateTimeInput();
        setRecordDate(value.date);
        setRecordTime(value.time);
    }
    return <div ref={backdropRef} className="modal-back record-modal-back">
        <section className="modal record-modal" role="dialog" aria-modal="true" aria-labelledby="record-modal-title" aria-busy={saving} onFocusCapture={focusField}>
            <button type="button" className="close" aria-label="關閉新增紀錄" disabled={saving} onClick={onClose}>×</button>
            <h2 id="record-modal-title">新增紀錄</h2>
            <div className="toggle three">{RECORD_TYPES.map(item=><button type="button" key={item.value} className={t===item.value?"chosen":""} disabled={saving} onClick={()=>{setT(item.value);setN(item.value==="special"?1:0);setAmountInvalid(false);setAmountReset(value=>value+1)}}>{item.label}</button>)}</div>
            {picks.length>0&&<div className="quick-picks"><b>快速選取</b>{picks.map(item=>{const count=Math.max(1,Math.abs(Math.floor(Number(item.amount)||1)));return <button type="button" key={item.id} className={item.type==="deduct"?"deduct-pick":""} disabled={saving} onClick={()=>{setName(item.title);setN(count);setAmountInvalid(false);setAmountReset(value=>value+1)}}>{item.title} × {count}</button>})}</div>}
            <label>{t==="special"?"獎勵內容":"發生了什麼事？"}<input value={name} disabled={saving} onChange={event=>setName(event.target.value)} placeholder={t==="special"?"例如：冰淇淋":"例如：主動收好玩具"}/></label>
            {t==="special"?<label>獎勵數量<EditableIntegerInput key={`record-special-${amountReset}`} value={n||1} onChange={setN} disabled={saving} fieldKey="record-special" onValidityChange={recordValidity} unit="個"/></label>:<div className="star-amount"><b>星星數量</b><div className={`star-picker ${t==="deduct"?"deduct":"add"}`} role="group" aria-label="選擇星星數量">{[1,2,3,4,5].map(value=><button type="button" key={value} className={n>=value?"filled":""} disabled={saving} aria-label={`${value} 顆星星`} aria-pressed={n>=value} onClick={()=>{setN(value);setAmountInvalid(false);setAmountReset(current=>current+1)}}>{n>=value?"★":"☆"}</button>)}</div><label>其他數量<EditableIntegerInput key={`record-stars-${amountReset}`} value={n||1} onChange={setN} disabled={saving} fieldKey="record-stars" onValidityChange={recordValidity} unit="顆"/></label>{n>0&&<small>目前選擇 {n} 顆</small>}</div>}
            {allowBackdate&&<fieldset className="record-time-field">
                <legend>紀錄日期與時間</legend>
                <div className="record-time-inputs">
                    <label>日期<input type="date" value={recordDate} max={taipeiDateKey()} disabled={saving} onChange={event=>setRecordDate(event.target.value)}/></label>
                    <label>時間<input type="time" value={recordTime} disabled={saving} onChange={event=>setRecordTime(event.target.value)}/></label>
                </div>
                <div className="record-time-help"><small>依台灣時間記錄；可補登今天或過去發生的紀錄。</small><button type="button" disabled={saving} onClick={setNow}>現在</button></div>
            </fieldset>}
            <div className="record-actions"><button type="button" className="save" disabled={saving} onClick={()=>void save()}>{saving?"儲存中…":"儲存紀錄"}</button><button type="button" className="cancel-action" disabled={saving} onClick={onClose}>取消</button></div>
        </section>
    </div>;
}

function SecretField({label,name,value,onChange,autoComplete="off",error,initialFocus=false,disabled=false}:{label:string;name:string;value:string;onChange:(value:string)=>void;autoComplete?:string;error?:string;initialFocus?:boolean;disabled?:boolean;[key:string]:unknown}){
    const [visible,setVisible]=useState(false),inputRef=useRef<HTMLInputElement>(null);
    useEffect(()=>{if(!initialFocus)return;const timer=window.setTimeout(()=>inputRef.current?.focus(),0);return()=>window.clearTimeout(timer)},[initialFocus]);
    function toggle(){
        const input=inputRef.current,start=input?.selectionStart??value.length,end=input?.selectionEnd??value.length;
        setVisible(current=>!current);
        window.requestAnimationFrame(()=>{inputRef.current?.focus();inputRef.current?.setSelectionRange(start,end)});
    }
    return <label className="secret-field"><span>{label}</span><span className="secret-input-wrap"><input ref={inputRef} name={name} type={visible?"text":"password"} value={value} autoComplete={autoComplete} disabled={disabled} aria-invalid={Boolean(error)} onChange={event=>onChange(event.target.value)}/><button type="button" disabled={disabled} aria-label={visible?`隱藏${label}`:`顯示${label}`} aria-pressed={visible} onClick={toggle}>{visible?"🙈":"👁️"}</button></span>{error&&<small className="field-error">{error}</small>}</label>;
}

function SecurityQuestionFields({questionType,setQuestionType,customQuestion,setCustomQuestion,answer,setAnswer,confirmAnswer,setConfirmAnswer,hint,setHint,disabled=false}:{questionType:string;setQuestionType:(value:string)=>void;customQuestion:string;setCustomQuestion:(value:string)=>void;answer:string;setAnswer:(value:string)=>void;confirmAnswer:string;setConfirmAnswer:(value:string)=>void;hint:string;setHint:(value:string)=>void;disabled?:boolean}){
    return <div className="security-question-fields">
        <label>安全提示問題<select value={questionType} disabled={disabled} onChange={event=>{setQuestionType(event.target.value);if(event.target.value!=="custom")setCustomQuestion("")}}>{SECURITY_QUESTIONS.map(question=><option value={question.value} key={question.value}>{question.label}</option>)}</select></label>
        {questionType==="custom"&&<label>自訂安全問題<input value={customQuestion} disabled={disabled} onChange={event=>setCustomQuestion(event.target.value)} placeholder="請輸入只有家長熟悉的問題"/></label>}
        <SecretField label="安全問題答案" name="security-answer" value={answer} onChange={setAnswer} disabled={disabled}/>
        <SecretField label="確認安全問題答案" name="security-answer-confirmation" value={confirmAnswer} onChange={setConfirmAnswer} disabled={disabled}/>
        <label>答案提示（選填）<input value={hint} disabled={disabled} onChange={event=>setHint(event.target.value)} placeholder="例如：兩個中文字、英文小寫"/></label>
    </div>;
}

function ParentSecuritySettings({passwordSet,security,onPayload,onMessage}:{passwordSet:boolean;security:SecurityInfo;onPayload:(payload:{state?:Partial<State>;revision?:number;passwordSet?:boolean;security?:SecurityInfo},newPassword?:string)=>void;onMessage:(message:string)=>void}){
    const defaultQuestion=SECURITY_QUESTIONS.find(question=>question.value===security.questionType)?.value||"pet";
    const [currentPassword,setCurrentPassword]=useState(""),[securityCurrentPassword,setSecurityCurrentPassword]=useState(""),[newPassword,setNewPassword]=useState(""),[confirmPassword,setConfirmPassword]=useState(""),[questionType,setQuestionType]=useState(defaultQuestion),[customQuestion,setCustomQuestion]=useState(security.questionType==="custom"?security.questionText:""),[answer,setAnswer]=useState(""),[confirmAnswer,setConfirmAnswer]=useState(""),[hint,setHint]=useState(security.hint||""),[busy,setBusy]=useState(false),[passwordError,setPasswordError]=useState(""),[securityError,setSecurityError]=useState(""),[editingSecurity,setEditingSecurity]=useState(!security.configured);
    const questionText=questionType==="custom"?customQuestion:(SECURITY_QUESTIONS.find(question=>question.value===questionType)?.label||"");
    async function post(body:Record<string,unknown>){
        const response=await authenticatedFetch("/api/state",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),result=await response.json();
        if(!response.ok)throw new Error(result.error||"更新失敗");
        return result;
    }
    async function setInitialPassword(){
        setPasswordError("");
        const passwordValidation=validatePasswordPair(newPassword,confirmPassword);
        if(passwordValidation){setPasswordError(passwordValidation);return}
        setBusy(true);
        try{
            const result=await post({action:"set_parent_password",newPassword,confirmPassword});
            onPayload(result,newPassword);setNewPassword("");setConfirmPassword("");onMessage("家長密碼已設定");
        }catch(error){setPasswordError(error instanceof Error?error.message:"設定失敗")}finally{setBusy(false)}
    }
    async function changePassword(){
        setPasswordError("");
        if(!currentPassword){setPasswordError("請輸入原始密碼");return}
        const validation=validatePasswordPair(newPassword,confirmPassword,currentPassword);
        if(validation){setPasswordError(validation);return}
        setBusy(true);
        try{
            const result=await post({action:"change_parent_password",currentPassword,newPassword,confirmPassword});
            onPayload(result,newPassword);setCurrentPassword("");setNewPassword("");setConfirmPassword("");onMessage("家長密碼已更新");
        }catch(error){setPasswordError(error instanceof Error?error.message:"更新失敗")}finally{setBusy(false)}
    }
    async function updateSecurity(){
        setSecurityError("");
        if(!securityCurrentPassword){setSecurityError("請輸入原始家長密碼");return}
        const validation=validateSecuritySetup(questionType,questionText,answer,confirmAnswer);
        if(validation){setSecurityError(validation);return}
        setBusy(true);
        try{
            const result=await post({action:"update_security_question",currentPassword:securityCurrentPassword,securityQuestionType:questionType,securityQuestionText:questionText,securityAnswer:answer,confirmSecurityAnswer:confirmAnswer,securityAnswerHint:hint});
            onPayload(result);setSecurityCurrentPassword("");setAnswer("");setConfirmAnswer("");setEditingSecurity(false);onMessage("安全提示問題已更新");
        }catch(error){setSecurityError(error instanceof Error?error.message:"更新失敗")}finally{setBusy(false)}
    }
    function resetPasswordDraft(){
        setCurrentPassword("");setNewPassword("");setConfirmPassword("");setPasswordError("");
    }
    function resetSecurityDraft(){
        const savedQuestion=SECURITY_QUESTIONS.find(question=>question.value===security.questionType)?.value||"pet";
        setSecurityCurrentPassword("");setQuestionType(savedQuestion);setCustomQuestion(security.questionType==="custom"?security.questionText:"");setAnswer("");setConfirmAnswer("");setHint(security.hint||"");setSecurityError("");setEditingSecurity(!security.configured);
    }
    return <>
        <section className="settings-card parent-password-card" data-update-dirty={Boolean(currentPassword||newPassword||confirmPassword)} data-update-busy={busy}><h2>{passwordSet?"🔐 修改家長密碼":"🔐 設定家長密碼"}</h2>
            {passwordSet&&<SecretField label="原始密碼" name="current-parent-password" value={currentPassword} onChange={setCurrentPassword} autoComplete="current-password" disabled={busy}/>}
            <SecretField label="新密碼" name="new-parent-password" value={newPassword} onChange={setNewPassword} autoComplete="new-password" disabled={busy}/>
            <SecretField label={passwordSet?"確認新密碼":"確認密碼"} name="confirm-parent-password" value={confirmPassword} onChange={setConfirmPassword} autoComplete="new-password" disabled={busy}/>
            {passwordError&&<p className="security-form-error" role="alert">{passwordError}</p>}
            {!passwordSet&&<p className="security-guidance">家長密碼與忘記密碼設定會分開儲存。完成密碼設定後，即可設定安全提示問題。</p>}
            <div className="security-form-actions">
                <button type="button" className="secondary-security-button" disabled={busy} onClick={resetPasswordDraft}>取消</button>
                <button type="button" className="primary security-submit" disabled={busy} onClick={()=>void (passwordSet?changePassword():setInitialPassword())}>{busy?(passwordSet?"更新中…":"設定中…"):passwordSet?"確認更新":"確認設定"}</button>
            </div>
        </section>
        <section className="settings-card parent-recovery-card" data-update-dirty={editingSecurity && Boolean(securityCurrentPassword||answer||confirmAnswer||questionType!==defaultQuestion||customQuestion!==(security.questionType==="custom"?security.questionText:"")||hint!==(security.hint||""))}><h2>🔑 忘記密碼設定</h2>
            {passwordSet&&security.configured&&!editingSecurity?<div className="security-summary"><span>目前安全問題</span><strong>{security.questionText}</strong>{security.hint&&<small>提示：{security.hint}</small>}<button type="button" className="secondary-security-button" onClick={()=>setEditingSecurity(true)}>修改安全提示問題</button></div>:<>
                {!passwordSet&&<p className="legacy-security-notice">請先完成上方的家長密碼設定，再設定忘記密碼的安全提示問題。</p>}
                {passwordSet&&!security.configured&&<p className="legacy-security-notice">尚未設定忘記密碼的安全提示問題。請立即設定，日後才能自行重設密碼。</p>}
                {passwordSet&&<SecretField label="原始家長密碼" name="security-current-password" value={securityCurrentPassword} onChange={setSecurityCurrentPassword} autoComplete="current-password" disabled={busy}/>}
                <SecurityQuestionFields questionType={questionType} setQuestionType={setQuestionType} customQuestion={customQuestion} setCustomQuestion={setCustomQuestion} answer={answer} setAnswer={setAnswer} confirmAnswer={confirmAnswer} setConfirmAnswer={setConfirmAnswer} hint={hint} setHint={setHint} disabled={busy||!passwordSet}/>
                {securityError&&<p className="security-form-error" role="alert">{securityError}</p>}
                <div className="security-form-actions">
                    <button type="button" className="secondary-security-button" disabled={busy} onClick={resetSecurityDraft}>取消</button>
                    <button type="button" className="primary security-submit" disabled={busy||!passwordSet} onClick={()=>void updateSecurity()}>{busy?"處理中…":security.configured?"確認更新":"確認設定"}</button>
                </div>
            </>}
        </section>
    </>;
}

function ForgotPasswordModal({security,onClose,onPayload,onMessage}:{security:SecurityInfo;onClose:()=>void;onPayload:(payload:{state?:Partial<State>;revision?:number;passwordSet?:boolean;security?:SecurityInfo},newPassword:string)=>void;onMessage:(message:string)=>void}){
    const [stage,setStage]=useState<"answer"|"reset">("answer"),[answer,setAnswer]=useState(""),[newPassword,setNewPassword]=useState(""),[confirmPassword,setConfirmPassword]=useState(""),[token,setToken]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
    async function request(body:Record<string,unknown>){
        const response=await authenticatedFetch("/api/state",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),result=await response.json();
        if(!response.ok)throw new Error(result.error||"驗證失敗");
        return result;
    }
    async function verifyAnswer(){
        setError("");
        if(!answer.trim()){setError("請輸入安全問題答案");return}
        setBusy(true);
        try{const result=await request({action:"verify_security_answer",securityAnswer:answer});setToken(result.recoveryToken||"");setAnswer("");setStage("reset")}catch(value){setError(value instanceof Error?value.message:"驗證失敗")}finally{setBusy(false)}
    }
    async function resetPassword(){
        setError("");
        const validation=validatePasswordPair(newPassword,confirmPassword);
        if(validation){setError(validation);return}
        setBusy(true);
        try{const result=await request({action:"reset_parent_password",recoveryToken:token,newPassword,confirmPassword});onPayload(result,newPassword);onMessage("家長密碼已重新設定");onClose()}catch(value){setError(value instanceof Error?value.message:"重設失敗")}finally{setBusy(false)}
    }
    return <div className="modal-back"><section className="modal forgot-password-modal" role="dialog" aria-modal="true" aria-labelledby="forgot-password-title" aria-busy={busy}><button type="button" className="close" aria-label="關閉忘記密碼流程" disabled={busy} onClick={onClose}>×</button>
        <h2 id="forgot-password-title">{stage==="answer"?"🔑 驗證安全問題":"設定新密碼"}</h2>
        {!security.configured?<div className="forgot-unavailable"><p>目前尚未設定安全提示問題，無法使用此方式重設密碼。</p><button type="button" className="cancel-action" onClick={onClose}>返回</button></div>:stage==="answer"?<>
            <div className="security-challenge"><span>問題</span><strong>{security.questionText}</strong>{security.hint&&<small>提示：{security.hint}</small>}</div>
            <SecretField label="答案" name="forgot-security-answer" value={answer} onChange={setAnswer} initialFocus disabled={busy}/>
            {error&&<p className="security-form-error" role="alert">{error}</p>}
            <button type="button" className="save" disabled={busy} onClick={()=>void verifyAnswer()}>{busy?"驗證中…":"驗證答案"}</button>
        </>:<>
            <SecretField label="新密碼" name="forgot-new-password" value={newPassword} onChange={setNewPassword} autoComplete="new-password" initialFocus disabled={busy}/>
            <SecretField label="確認新密碼" name="forgot-confirm-password" value={confirmPassword} onChange={setConfirmPassword} autoComplete="new-password" disabled={busy}/>
            {error&&<p className="security-form-error" role="alert">{error}</p>}
            <button type="button" className="save" disabled={busy} onClick={()=>void resetPassword()}>{busy?"重設中…":"重設密碼"}</button>
        </>}
    </section></div>;
}

function LegacyAnalytics({entries,child,onRefresh}:{entries:Entry[];child:Child;onRefresh:()=>Promise<boolean>}){
    const [from,setFrom]=useState(inputDate(-29)),[to,setTo]=useState(inputDate()),[filter,setFilter]=useState<AnalysisFilter>("all"),[refreshing,setRefreshing]=useState(false),[lastUpdated,setLastUpdated]=useState("");
    const rows=useMemo(()=>entries.filter(e=>e.childId===child.id&&(e.status??"completed")==="completed"&&(e.type==="star"||e.type==="deduct")&&(filter==="all"||e.type===filter)).filter(e=>{const day=entryDateKey(e);return day>=from&&day<=to}).sort((a,b)=>entryTimestamp(a)-entryTimestamp(b)),[entries,child.id,from,to,filter]);
    const daily=useMemo(()=>{const map=new Map<string,{day:string;add:number;deduct:number;items:Map<string,{label:string;amount:number}>}>();for(const row of rows){const day=entryDateKey(row),item=map.get(day)||{day,add:0,deduct:0,items:new Map()};if(row.type==="star"){const key=normalizeSeriesTitle(row.title),seriesItem=item.items.get(key)||{label:row.title.trim()||"未命名項目",amount:0};seriesItem.amount+=row.amount;item.items.set(key,seriesItem);item.add+=row.amount}else item.deduct+=row.amount;map.set(day,item)}return [...map.values()].sort((a,b)=>a.day.localeCompare(b.day)).map(item=>({...item,items:[...item.items.entries()].map(([key,value])=>({key,...value,color:seriesColor(key)})).sort((a,b)=>a.label.localeCompare(b.label,"zh-TW"))}))},[rows]);
    const series=useMemo(()=>{const map=new Map<string,string>();for(const row of rows)if(row.type==="star"){const key=normalizeSeriesTitle(row.title);if(!map.has(key))map.set(key,row.title.trim()||"未命名項目")}return [...map.entries()].map(([key,label])=>({key,label,color:seriesColor(key)})).sort((a,b)=>a.label.localeCompare(b.label,"zh-TW"))},[rows]);
    const added=rows.filter(x=>x.type==="star").reduce((sum,x)=>sum+x.amount,0),deducted=rows.filter(x=>x.type==="deduct").reduce((sum,x)=>sum+x.amount,0),maximum=Math.max(1,...daily.flatMap(x=>[x.add,x.deduct]));
    async function refresh(){const today=inputDate();setTo(today);if(from>today)setFrom(today);setRefreshing(true);try{if(await onRefresh())setLastUpdated(new Date().toLocaleTimeString("zh-TW",{hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}))}finally{setRefreshing(false)}}
    function exportExcel(){
        const filterName=filter==="all"?"全部":filter==="star"?"只看加星":"只看扣星",workbook=buildAnalyticsWorkbook({child:child.name,from,to,filter:filterName,rows:rows.map(x=>({date:x.date,type:x.type as "star"|"deduct",title:x.title,amount:x.amount})),daily:daily.map(x=>({day:x.day,add:x.add,deduct:x.deduct})),added,deducted});
        const url=URL.createObjectURL(new Blob([workbook],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"})),link=document.createElement("a");link.href=url;link.download=`星星分析_${child.name.replace(/[\\/:*?"<>|]/g,"_")}_${from}_${to}.xlsx`;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    return <div className="analytics"><section className="analytics-panel"><div className="analytics-title"><div><h2>📊 {child.name} 的星星分析</h2><p>每日加星依項目固定分色，扣星固定使用紅色；可按刷新取得跨日及其他裝置的新紀錄。</p></div><div className="analytics-title-actions"><button className="refresh-button" disabled={refreshing} onClick={refresh}>{refreshing?"刷新中…":"↻ 刷新資料"}</button><button className="primary" disabled={!rows.length} onClick={exportExcel}>匯出 Excel</button>{lastUpdated&&<small>最後更新 {lastUpdated}</small>}</div></div><div className="analytics-filters"><label>開始日期<input type="date" value={from} max={to} onChange={e=>setFrom(e.target.value)}/></label><label>結束日期<input type="date" value={to} min={from} onChange={e=>setTo(e.target.value)}/></label><label>紀錄類型<select value={filter} onChange={e=>setFilter(e.target.value as AnalysisFilter)}><option value="all">加星＋扣星</option><option value="star">只看加星</option><option value="deduct">只看扣星</option></select></label></div></section><div className="summary-grid"><article><span>加星</span><strong className="summary-add">＋{added} ★</strong></article><article><span>扣星</span><strong className="summary-deduct">−{deducted} ★</strong></article><article><span>淨星星</span><strong>{added-deducted>=0?"＋":""}{added-deducted} ★</strong></article><article><span>紀錄數</span><strong>{rows.length} 筆</strong></article></div><section className="analytics-panel"><div className="chart-legend"><b>每日星星變化</b>{series.map(item=><span key={item.key}><i style={{backgroundColor:item.color}}/>{item.label}</span>)}{deducted>0&&<span><i className="legend-deduct"/>扣星</span>}</div>{daily.length?<div className="bar-chart">{daily.map(day=>{const details=day.items.map(item=>`${item.label}加 ${item.amount}`).join("、");return <div className="chart-day" key={day.day} title={`${day.day}：${details||"無加星"}、扣 ${day.deduct}`} aria-label={`${day.day}，${details||"無加星"}，扣星 ${day.deduct}`}><div className="chart-half chart-up">{day.add>0&&<div className="add-stack" style={{height:`${Math.max(5,day.add/maximum*100)}%`}}>{day.items.map(item=><span className="add-segment" key={item.key} title={`${item.label}：${item.amount}`} style={{height:`${item.amount/day.add*100}%`,backgroundColor:item.color}}/>)}<b>{day.add}</b></div>}</div><div className="chart-half chart-down">{day.deduct>0&&<span className="deduct-bar" style={{height:`${Math.max(5,day.deduct/maximum*100)}%`}}><b>{day.deduct}</b></span>}</div><small>{day.day.slice(5).replace("-","/")}</small></div>})}</div>:<p className="empty">這個條件下沒有已完成的加扣星紀錄</p>}</section><section className="analytics-panel"><h2>分析明細</h2><div className="analytics-table"><div className="analytics-row header"><span>日期時間</span><span>類型</span><span>內容</span><span>星星</span></div>{rows.slice().reverse().map(row=><div className="analytics-row" key={row.id}><span>{row.date}</span><span className={row.type==="deduct"?"summary-deduct":"summary-add"}>{row.type==="star"?"加星":"扣星"}</span><span>{row.title}</span><strong>{row.type==="star"?"＋":"−"}{row.amount}</strong></div>)}</div></section></div>;
}
void LegacyAnalytics;

type AnalyticsDetail = { date?: string; item: StarCategory; pinned?: boolean };

const shortAnalyticsDate = (date:string) => `${Number(date.slice(5,7))}/${Number(date.slice(8,10))}`;
const signedStars = (value:number,type:"star"|"deduct") => `${type==="star"?"+":"−"}${value} ⭐`;

function WeeklySummaryCard({week,redemptionCost}:{week:WeeklyStarAnalytics;redemptionCost:number}){
    return <article className="weekly-summary-card" aria-label={`${week.period.label}摘要`}>
        <div className="weekly-summary-head"><div><b>{week.period.label}</b><small>{formatWeekRange(week.period)}</small></div><strong className={week.net<0?"is-negative":""}>{week.net>=0?"+":""}{week.net} ⭐</strong></div>
        <div className="weekly-summary-metrics"><span><small>加星總數</small><b className="analytics-positive">+{week.starTotal}</b></span><span><small>扣星總數</small><b className="analytics-negative">−{week.deductTotal}</b></span><span><small>淨星星</small><b>{week.net>=0?"+":""}{week.net}</b></span><span><small>兌換消耗</small><b>{redemptionCost}</b></span></div>
    </article>;
}

function WeeklyDivergingBarChart({week,scaleMaximum}:{week:WeeklyStarAnalytics;scaleMaximum?:number}){
    const [detail,setDetail]=useState<AnalyticsDetail|null>(null);
    const maximum=scaleMaximum??Math.max(1,...week.days.flatMap(day=>[day.starTotal,day.deductTotal]));
    const legend=[...week.starItems,...week.deductItems].sort((a,b)=>b.amount-a.amount||b.count-a.count).slice(0,8);
    function show(date:string,item:StarCategory,pinned=false){setDetail(current=>current?.pinned&&!pinned?current:{date,item,pinned})}
    function leave(){setDetail(current=>current?.pinned?current:null)}
    return <article className="weekly-chart-card">
        <div className="analytics-card-heading"><div><h3>{week.period.label}</h3><p>{formatWeekRange(week.period)}</p></div><div className="week-chart-totals"><span className="analytics-positive">+{week.starTotal}</span><span className="analytics-negative">−{week.deductTotal}</span></div></div>
        {legend.length>0&&<div className="weekly-chart-legend" aria-label="主要項目圖例">{legend.map(item=><span key={item.key}><i style={{background:item.color}}/>{item.label}</span>)}{week.starItems.length+week.deductItems.length>legend.length&&<span>其餘項目請點柱段查看</span>}</div>}
        <div className="weekly-diverging-chart" style={{gridTemplateColumns:`repeat(${Math.max(1,week.days.length)}, minmax(0, 1fr))`}} aria-label={`${week.period.label}每日加扣星發散式堆疊直條圖`}>
            {week.days.map(day=><div className={`weekly-day-column ${day.isFuture?"is-future":""}`} key={day.date}>
                <div className="weekly-chart-half is-positive">
                    {day.starTotal>0&&<div className="weekly-bar-stack positive-stack" style={{height:`${Math.max(7,day.starTotal/maximum*100)}%`}}>{day.starItems.map(item=><button type="button" key={item.key} style={{background:item.color,flexGrow:item.amount}} aria-label={`${day.date} 加星 ${item.label} ${item.amount} 顆，共 ${item.count} 筆`} onMouseEnter={()=>show(day.date,item)} onMouseLeave={leave} onFocus={()=>show(day.date,item)} onBlur={leave} onClick={()=>show(day.date,item,true)}/>)}</div>}
                    <b>{day.starTotal||0}</b>
                </div>
                <div className="weekly-zero-axis" aria-hidden="true"/>
                <div className="weekly-chart-half is-negative">
                    {day.deductTotal>0&&<div className="weekly-bar-stack negative-stack" style={{height:`${Math.max(7,day.deductTotal/maximum*100)}%`}}>{day.deductItems.map(item=><button type="button" key={item.key} style={{background:item.color,flexGrow:item.amount}} aria-label={`${day.date} 扣星 ${item.label} ${item.amount} 顆，共 ${item.count} 筆`} onMouseEnter={()=>show(day.date,item)} onMouseLeave={leave} onFocus={()=>show(day.date,item)} onBlur={leave} onClick={()=>show(day.date,item,true)}/>)}</div>}
                    <b>{day.deductTotal?`−${day.deductTotal}`:"0"}</b>
                </div>
                <div className="weekly-day-label"><strong>{day.weekday}</strong><small>{shortAnalyticsDate(day.date)}</small>{day.isFuture&&<em>未來</em>}</div>
            </div>)}
        </div>
        {detail&&<div className="analytics-tooltip" role="status" aria-live="polite"><div><strong>{shortAnalyticsDate(detail.date!)}・星期{week.days.find(day=>day.date===detail.date)?.weekday}</strong><span>{detail.item.type==="star"?"加星":"扣星"}・{detail.item.label}</span></div><div><b className={detail.item.type==="star"?"analytics-positive":"analytics-negative"}>{signedStars(detail.item.amount,detail.item.type)}</b><small>共 {detail.item.count} 筆紀錄</small></div><button type="button" aria-label="關閉圖表提示" onClick={()=>setDetail(null)}>×</button></div>}
        {!week.recordCount&&<p className="analytics-inline-empty">{week.period.label}沒有加星或扣星紀錄，所選日期仍固定顯示為 0。</p>}
    </article>;
}

function DonutBreakdownCard({week,type}:{week:WeeklyStarAnalytics;type:"star"|"deduct"}){
    const items=type==="star"?week.starItems:week.deductItems,total=type==="star"?week.starTotal:week.deductTotal,label=type==="star"?"加星":"扣星";
    const [detail,setDetail]=useState<{item:StarCategory;pinned:boolean}|null>(null);
    const gradient=useMemo(()=>{
        const result=items.reduce<{offset:number;stops:string[]}>((state,item)=>{
            const end=state.offset+item.amount/Math.max(1,total)*100;
            return {offset:end,stops:[...state.stops,`${item.color} ${state.offset}% ${end}%`]};
        },{offset:0,stops:[]});
        return `conic-gradient(${result.stops.join(",")})`;
    },[items,total]);
    function itemFromPointer(event:ReactPointerEvent<HTMLDivElement>){
        const rect=event.currentTarget.getBoundingClientRect(),x=event.clientX-(rect.left+rect.width/2),y=event.clientY-(rect.top+rect.height/2),radius=Math.hypot(x,y);
        if(radius<rect.width*.25||radius>rect.width*.52)return null;
        const angle=(Math.atan2(y,x)*180/Math.PI+90+360)%360;
        let end=0;
        return items.find(item=>{end+=item.amount/Math.max(1,total)*360;return angle<=end})??items.at(-1)??null;
    }
    function pointerMove(event:ReactPointerEvent<HTMLDivElement>){if(detail?.pinned)return;const item=itemFromPointer(event);setDetail(item?{item,pinned:false}:null)}
    function pointerClick(event:ReactPointerEvent<HTMLDivElement>){const item=itemFromPointer(event);if(item)setDetail({item,pinned:true})}
    const medals=["🥇","🥈","🥉"];
    return <article className={`donut-breakdown-card ${type}`}>
        <div className="donut-card-head"><div><h4>{label}來源</h4><p>{week.period.label}共 {total} 顆</p></div><b className={type==="star"?"analytics-positive":"analytics-negative"}>{type==="star"?"+":"−"}{total} ⭐</b></div>
        {!items.length?<p className="analytics-inline-empty">{week.period.label}沒有{label}紀錄</p>:<>
            <div className="donut-content"><div className="donut-chart-wrap"><div className="donut-chart" role="img" aria-label={`${week.period.label}${label}來源圓環圖，合計 ${total} 顆`} style={{background:gradient}} onPointerMove={pointerMove} onPointerLeave={()=>setDetail(current=>current?.pinned?current:null)} onPointerDown={pointerClick}><div><small>{week.period.label}{label}</small><strong>{total} ⭐</strong></div></div></div>
            <ol className="top-three-list" aria-label={`${week.period.label}${label} Top 3`}>{items.slice(0,3).map((item,index)=><li key={item.key}><button type="button" onMouseEnter={()=>setDetail({item,pinned:false})} onMouseLeave={()=>setDetail(current=>current?.pinned?current:null)} onFocus={()=>setDetail({item,pinned:false})} onBlur={()=>setDetail(current=>current?.pinned?current:null)} onClick={()=>setDetail({item,pinned:true})}><span>{medals[index]} <i style={{background:item.color}}/>{item.label}</span><b>{type==="star"?"":"−"}{item.amount} ⭐</b><small>{item.count} 次</small></button></li>)}</ol></div>
            {detail&&<div className="donut-tooltip" role="status" aria-live="polite"><span><i style={{background:detail.item.color}}/>{detail.item.label}</span><b className={type==="star"?"analytics-positive":"analytics-negative"}>{signedStars(detail.item.amount,type)}</b><small>佔{week.period.label}{label} {Math.round(detail.item.amount/total*100)}%・共 {detail.item.count} 筆</small><button type="button" aria-label="關閉來源提示" onClick={()=>setDetail(null)}>×</button></div>}
        </>}
    </article>;
}

function WeeklyBreakdownSection({week}:{week:WeeklyStarAnalytics}){
    return <section className="weekly-breakdown-group"><div className="weekly-breakdown-heading"><h3>{week.period.label}</h3><span>{formatWeekRange(week.period)}</span></div><div className="donut-card-grid"><DonutBreakdownCard week={week} type="star"/><DonutBreakdownCard week={week} type="deduct"/></div></section>;
}

type RedemptionDisplaySortKey=Exclude<RedemptionSortKey,"latestAt">;
const redemptionSortLabels:Record<RedemptionDisplaySortKey,string>={name:"商品",quantity:"次數",totalCost:"消耗星星"};
const redemptionSortKeys=Object.keys(redemptionSortLabels) as RedemptionDisplaySortKey[];
const defaultRedemptionDirection=(key:RedemptionDisplaySortKey):SortDirection=>key==="name"?"asc":"desc";

function WeeklyRedemptionTable({label,range,items}:{label:string;range:string;items:ReturnType<typeof getWeeklyRedemptionSummary>}){
    const [sort,setSort]=useState<{key:RedemptionDisplaySortKey;direction:SortDirection}>({key:"totalCost",direction:"desc"});
    const sorted=useMemo(()=>sortRedemptionSummary(items,sort.key,sort.direction),[items,sort]);
    function changeSort(key:RedemptionDisplaySortKey){setSort(current=>current.key===key?{key,direction:current.direction==="asc"?"desc":"asc"}:{key,direction:defaultRedemptionDirection(key)})}
    const arrow=(key:RedemptionDisplaySortKey)=>sort.key===key?(sort.direction==="asc"?" ↑":" ↓"):"";
    const ariaSort=(key:RedemptionDisplaySortKey)=>sort.key===key?(sort.direction==="asc"?"ascending":"descending"):"none";
    return <article className="redemption-week-card">
        <div className="redemption-week-head"><div><h3>{label}</h3><p>{range}</p></div><strong>共消耗 {items.reduce((sum,item)=>sum+item.totalCost,0)} 顆星</strong></div>
        {!items.length?<p className="analytics-inline-empty">{label}沒有已完成的兌換紀錄</p>:<>
            <h4 className="redemption-ranking-title">兌換排行榜</h4>
            <div className="mobile-redemption-sort"><label>排序<select value={sort.key} onChange={event=>{const key=event.target.value as RedemptionDisplaySortKey;setSort({key,direction:defaultRedemptionDirection(key)})}}>{redemptionSortKeys.map(key=><option key={key} value={key}>{redemptionSortLabels[key]}</option>)}</select></label><button type="button" onClick={()=>setSort(current=>({...current,direction:current.direction==="asc"?"desc":"asc"}))}>{sort.direction==="asc"?"升冪 ↑":"降冪 ↓"}</button></div>
            <div className="redemption-table-wrap"><table className="redemption-table"><thead><tr>{redemptionSortKeys.map(key=><th key={key} aria-sort={ariaSort(key)}><button type="button" onClick={()=>changeSort(key)}>{redemptionSortLabels[key]}{arrow(key)}</button></th>)}</tr></thead><tbody>{sorted.map(item=><tr key={item.key}><td>{item.name}</td><td>{item.quantity}</td><td><strong>{item.totalCost} ⭐</strong></td></tr>)}</tbody></table></div>
            <div className="mobile-redemption-cards">{sorted.map(item=><article key={item.key}><strong>{item.name}</strong><dl><div><dt>次數</dt><dd>{item.quantity}</dd></div><div><dt>消耗星星</dt><dd>{item.totalCost} ⭐</dd></div></dl></article>)}</div>
        </>}
    </article>;
}

function EmptyFamilyOnboarding({account,onCreate,onMessage}:{account:SignedInAccount;onCreate:(name:string)=>Promise<boolean>;onMessage:(message:string)=>void}){
    const [name,setName]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[showAccount,setShowAccount]=useState(false);
    async function submit(){const clean=name.trim();if(!clean){setError("請輸入孩子姓名");return}setBusy(true);setError("");try{if(!await onCreate(clean))setError("建立失敗，請檢查網路後再試")}finally{setBusy(false)}}
    return <main className="family-onboarding-page" data-update-dirty={!!name} data-update-busy={busy}><header className="onboarding-account-bar"><div>{account.image&&<img src={account.image} alt="" referrerPolicy="no-referrer"/>}<span><strong>{account.name||"Google 使用者"}</strong><small>{account.email}</small></span></div><button type="button" onClick={()=>void signOut({callbackUrl:"/"})}>登出</button></header>{showAccount?<section className="onboarding-account-management"><button type="button" className="onboarding-account-management-back" onClick={()=>setShowAccount(false)}>← 返回建立孩子</button><AccountManagement onMessage={message=>{setError(message);onMessage(message)}}/></section>:<section className="family-onboarding-card"><img src="/star-diary-logo.jpg" alt="" width={92} height={92}/><p className="eyebrow">WELCOME TO STAR DIARY</p><h1>建立你的家庭日記</h1><p>這是全新的空白家庭。先加入第一位孩子，之後即可設定任務、星星與獎品。</p><label>孩子姓名<input value={name} maxLength={40} autoFocus autoComplete="off" placeholder="例如：Vanessa" onChange={event=>{setName(event.target.value);setError("")}} onKeyDown={event=>{if(event.key==="Enter")void submit()}}/></label>{error&&<p className="account-login-error" role="alert">{error}</p>}<button type="button" className="primary" disabled={busy} onClick={()=>void submit()}>{busy?"建立中…":"開始使用星星日記"}</button><button type="button" className="empty-family-account-button" onClick={()=>setShowAccount(true)}>帳號管理／刪除空白家庭</button></section>}</main>;
}

function FamilyLoadError({account,onRetry}:{account:SignedInAccount;onRetry:()=>Promise<boolean>}){
    const [busy,setBusy]=useState(false);
    async function retry(){setBusy(true);try{await onRetry()}finally{setBusy(false)}}
    return <main className="family-onboarding-page"><header className="onboarding-account-bar"><div>{account.image&&<img src={account.image} alt="" referrerPolicy="no-referrer"/>}<span><strong>{account.name||"Google 使用者"}</strong><small>{account.email}</small></span></div><button type="button" onClick={()=>void signOut({callbackUrl:"/"})}>登出</button></header><section className="family-onboarding-card"><img src="/star-diary-logo.jpg" alt="" width={92} height={92}/><h1>暫時無法讀取家庭資料</h1><p>你的登入仍然有效，但目前無法連上資料庫。請檢查網路後重試；我們不會用空白資料覆蓋原有家庭。</p><button type="button" className="primary" disabled={busy} onClick={()=>void retry()}>{busy?"重新連線中…":"重新讀取資料"}</button></section></main>;
}

const taskHealthLabels:Record<TaskHealthMetric["healthStatus"],string>={insufficient_data:"資料不足",established:"已建立",stable:"穩定",developing:"發展中",observe:"持續觀察",needs_review:"需要檢視"};
const maturityLabels:Record<TaskHealthMetric["maturityStatus"],string>={building:"建立中",developing:"發展中",stable:"穩定",established:"已養成",graduated:"已畢業"};
const taskWeekdayLabels=["","一","二","三","四","五","六","日"];

function TaskCompletionWeekCard({period,days,scaleMaximum,onSelect}:{period:WeekPeriod;days:DailyTaskCompletionMetric[];scaleMaximum:number;onSelect:(day:DailyTaskCompletionMetric)=>void}){
    const width=700,height=270,baseY=205,plotHeight=155,step=100;
    const points=days.flatMap((day,index)=>day.completionRate===null||day.isFuture?[]:[`${50+index*step},${baseY-day.completionRate/100*plotHeight}`]).join(" ");
    const rate=calculateWeightedCompletionRate(days,{excludeTodayInProgress:true});
    const completed=days.reduce((sum,day)=>sum+day.completedCount,0),scheduled=days.reduce((sum,day)=>sum+day.completedCount+day.missedCount,0);
    return <article className="task-completion-week-card">
        <div className="analytics-card-heading"><div><h3>{period.label}</h3><p>{formatWeekRange(period)}</p></div><div className="task-week-rate"><strong>{rate===null?"—":`${rate}%`}</strong><small>{completed}/{scheduled} 項</small></div></div>
        <div className="task-completion-legend"><span><i className="is-scheduled"/>排定</span><span><i className="is-completed"/>完成</span><span><i className="is-rate"/>達成率</span></div>
        <svg className="task-completion-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${period.label}每日任務排定、完成與達成率`}>
            {[0,25,50,75,100].map(value=><g key={value}><line x1="22" x2="678" y1={baseY-value/100*plotHeight} y2={baseY-value/100*plotHeight}/><text x="4" y={baseY-value/100*plotHeight+4}>{value}</text></g>)}
            {days.map((day,index)=>{const x=50+index*step,scheduledHeight=day.scheduledCount/scaleMaximum*plotHeight,completedHeight=day.completedCount/scaleMaximum*plotHeight;return <g key={day.date} className={day.isFuture?"is-future":undefined}><rect className="scheduled-bar" x={x-20} y={baseY-scheduledHeight} width="40" height={scheduledHeight}/><rect className="completed-bar" x={x-13} y={baseY-completedHeight} width="26" height={completedHeight}/>{day.completionRate!==null&&!day.isFuture&&<circle className="rate-point" cx={x} cy={baseY-day.completionRate/100*plotHeight} r="6"/>}<text className="task-chart-count" x={x} y={Math.max(20,baseY-scheduledHeight-8)} textAnchor="middle">{day.completedCount}/{day.scheduledCount}</text></g>})}
            {points&&<polyline className="task-rate-line" points={points}/>}
        </svg>
        <div className="task-completion-day-buttons">{days.map(day=><button type="button" key={day.date} className={day.isFuture?"is-future":undefined} onClick={()=>onSelect(day)}><strong>{taskWeekdayLabels[day.weekday]}</strong><small>{shortAnalyticsDate(day.date)}</small>{day.isFuture?<em>未來</em>:day.isTodayInProgress?<em>進行中</em>:<span>{day.completionRate===null?"—":`${day.completionRate}%`}</span>}</button>)}</div>
    </article>;
}

function TaskHealthDetail({metric,isParent,onAdjust,onGraduate,onClose}:{metric:TaskHealthMetric;isParent:boolean;onAdjust:(id:string)=>void;onGraduate:(metric:TaskHealthMetric)=>void;onClose:()=>void}){
    const recent=[...metric.executions].filter(item=>item.status!=="not_applicable").sort((a,b)=>b.date.localeCompare(a.date)).slice(0,14);
    return <div className="modal-back"><section className="modal task-health-modal" role="dialog" aria-modal="true" aria-labelledby="task-health-detail-title"><button className="close" aria-label="關閉任務健康度明細" onClick={onClose}>×</button><h2 id="task-health-detail-title">{metric.icon} {metric.title}</h2><div className="task-health-detail-grid"><span><small>完成率</small><strong>{metric.completionRate===null?"—":`${metric.completionRate}%`}</strong></span><span><small>排定／完成</small><strong>{metric.scheduledCount}／{metric.completedCount}</strong></span><span><small>目前連續完成</small><strong>{metric.currentCompletionStreak} 次</strong></span><span><small>目前連續未完成</small><strong>{metric.currentMissStreak} 次</strong></span><span><small>最長連續完成</small><strong>{metric.longestCompletionStreak} 次</strong></span><span><small>補登比例</small><strong>{Math.round(metric.backfillRatio*100)}%</strong></span></div><div className="task-health-recommendations"><h3>任務調整建議</h3>{metric.recommendations.map(item=><p key={item}>{item}</p>)}</div>{recent.length>0&&<div className="task-health-history"><h3>最近執行情形</h3>{recent.map(item=><p key={`${item.definitionId}-${item.date}`}><span>{item.date.replaceAll("-","/")}</span><strong className={`is-${item.status}`}>{item.status==="completed"?item.backfilled?"已完成・補登":"已完成":item.status==="in_progress"?"進行中":"未完成"}</strong></p>)}</div>}{isParent&&metric.currentTask&&!metric.graduated&&<div className="task-health-modal-actions"><button type="button" className="secondary" onClick={()=>onAdjust(metric.definitionId)}>前往調整任務</button>{metric.maturityStatus==="established"&&<button type="button" className="primary" onClick={()=>onGraduate(metric)}>標記為已養成習慣</button>}</div>}{!metric.currentTask&&<p className="task-history-note">這是已刪除任務的歷史紀錄，僅保留分析，無法再調整設定。</p>}</section></div>;
}

function Analytics({data,child,onRefresh,todayKey,isParent,onAdjustTask,onHabitAction}:{data:State;child:Child;onRefresh:()=>Promise<State|null>;todayKey:string;isParent:boolean;onAdjustTask:(taskId:string)=>void;onHabitAction:(taskId:string,operation:"graduate"|"reactivate")=>Promise<boolean>}){
    const defaultRange=useMemo(()=>resolveAnalyticsDateRange({preset:"two_weeks",todayKey}),[todayKey]);
    const [preset,setPreset]=useState<AnalyticsRangePreset>("two_weeks"),[customStart,setCustomStart]=useState(defaultRange.start),[customEnd,setCustomEnd]=useState(defaultRange.end);
    const [exporting,setExporting]=useState(false),[lastUpdated,setLastUpdated]=useState("");
    const [healthDays,setHealthDays]=useState<14|30|90>(30),[selectedTaskDay,setSelectedTaskDay]=useState<DailyTaskCompletionMetric|null>(null),[selectedHealth,setSelectedHealth]=useState<TaskHealthMetric|null>(null),[habitConfirm,setHabitConfirm]=useState<TaskHealthMetric|null>(null),[habitBusy,setHabitBusy]=useState(false),[dismissedRecommendations,setDismissedRecommendations]=useState<Set<string>>(()=>new Set());
    const earliest=useMemo(()=>preset==="all"?earliestAnalyticsDate(child.id,data.entries,data.redemptions,data.dailyTaskRecords,todayKey):undefined,[preset,child.id,data.entries,data.redemptions,data.dailyTaskRecords,todayKey]);
    const range=useMemo(()=>resolveAnalyticsDateRange({preset,todayKey,earliestDate:earliest,customStart,customEnd}),[preset,todayKey,earliest,customStart,customEnd]);
    const report=useMemo(()=>buildAnalyticsReport({childId:child.id,childName:child.name,range,todayKey,entries:data.entries,redemptions:data.redemptions,templates:data.templates,dailyTasks:data.dailyTasks,dailyTaskRecords:data.dailyTaskRecords,dailyTaskSettings:data.dailyTaskSettings}),[child.id,child.name,range,todayKey,data.entries,data.redemptions,data.templates,data.dailyTasks,data.dailyTaskRecords,data.dailyTaskSettings]);
    const chartPeriods=useMemo(()=>splitAnalyticsRangeIntoWeekPeriods(range,todayKey),[range,todayKey]);
    const taskWeeks=useMemo(()=>chartPeriods.map(period=>({period,days:report.dailyTaskCompletion.filter(day=>day.date>=period.start&&day.date<=period.end)})),[chartPeriods,report.dailyTaskCompletion]);
    const taskScaleMaximum=Math.max(1,...taskWeeks.flatMap(week=>week.days.map(day=>day.scheduledCount)));
    const taskRangeRate=calculateWeightedCompletionRate(report.dailyTaskCompletion,{excludeTodayInProgress:true}),taskFullStreak=calculateFullCompletionStreak(report.dailyTaskCompletion);
    const taskBestDay=[...report.dailyTaskCompletion].filter(day=>!day.isFuture&&!day.isTodayInProgress&&day.completionRate!==null).sort((a,b)=>(b.completionRate??-1)-(a.completionRate??-1)||b.completedCount-a.completedCount)[0];
    const taskAttentionDay=[...report.dailyTaskCompletion].filter(day=>!day.isFuture&&!day.isTodayInProgress&&day.completionRate!==null).sort((a,b)=>(a.completionRate??101)-(b.completionRate??101)||b.scheduledCount-a.scheduledCount)[0];
    const healthStart=addCalendarDays(todayKey,-(healthDays-1));
    const healthMetrics=useMemo(()=>buildTaskHealthMetrics({childId:child.id,start:healthStart,end:todayKey,todayKey,definitions:data.dailyTasks,records:data.dailyTaskRecords}),[child.id,healthStart,todayKey,data.dailyTasks,data.dailyTaskRecords]);
    const graduatedHabits=useMemo(()=>buildGraduatedHabitMetrics({childId:child.id,todayKey,definitions:data.dailyTasks,records:data.dailyTaskRecords}),[child.id,todayKey,data.dailyTasks,data.dailyTaskRecords]);
    const charts=useMemo(()=>{
        const groups=chartPeriods.map(()=>({entries:[] as Entry[],redemptions:[] as Redeem[]}));
        const index=new Map<string,number>();
        chartPeriods.forEach((period,i)=>period.days.forEach(date=>index.set(date,i)));
        for(const row of data.entries){
            if(row.childId!==child.id)continue;
            const i=index.get(entryAnalyticsDateKey(row));
            if(i!==undefined)groups[i].entries.push(row);
        }
        for(const row of data.redemptions){
            if(row.childId!==child.id)continue;
            const i=index.get(taipeiDateKey(redemptionTimestamp(row)));
            if(i!==undefined)groups[i].redemptions.push(row);
        }
        return groups;
    },[chartPeriods,data.entries,data.redemptions,child.id]);
    const chartWeeks=useMemo(()=>chartPeriods.map((item,i)=>getWeeklyStarAnalytics(charts[i].entries,child.id,item,todayKey)),[chartPeriods,charts,child.id,todayKey]);
    const chartMaximum=Math.max(1,...chartWeeks.flatMap(week=>week.days.flatMap(day=>[day.starTotal,day.deductTotal])));
    const weeklyRedemptions=useMemo(()=>chartPeriods.map((period,i)=>({period,items:getWeeklyRedemptionSummary(charts[i].redemptions,child.id,period)})),[chartPeriods,charts,child.id]);
    const summaryCosts=useMemo(()=>weeklyRedemptions.map(week=>week.items.reduce((sum,row)=>sum+row.totalCost,0)),[weeklyRedemptions]);
    const hasAnyData=report.starAnalysis.recordCount+report.starDetails.filter(item=>item.type==="特殊獎勵").length+report.taskRows.length+report.redemptionRows.length>0;
    const updateTime=()=>setLastUpdated(new Date().toLocaleTimeString("zh-TW",{timeZone:"Asia/Taipei",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}));
    async function confirmHabitGraduation(){if(!habitConfirm||habitBusy)return;setHabitBusy(true);try{if(await onHabitAction(habitConfirm.definitionId,"graduate")){setHabitConfirm(null);setSelectedHealth(null)}}finally{setHabitBusy(false)}}

    async function exportExcel(){
        setExporting(true);
        try{
            const latest=await onRefresh();
            if(!latest)return;
            const latestChild=latest.children.find(item=>item.id===child.id)||child,latestEarliest=earliestAnalyticsDate(latestChild.id,latest.entries,latest.redemptions,latest.dailyTaskRecords,todayKey),latestRange=resolveAnalyticsDateRange({preset,todayKey,earliestDate:latestEarliest,customStart,customEnd});
            const latestReport=buildAnalyticsReport({childId:latestChild.id,childName:latestChild.name,range:latestRange,todayKey,entries:latest.entries,redemptions:latest.redemptions,templates:latest.templates,dailyTasks:latest.dailyTasks,dailyTaskRecords:latest.dailyTaskRecords,dailyTaskSettings:latest.dailyTaskSettings});
            const workbook=buildAnalyticsWorkbook(latestReport),url=URL.createObjectURL(new Blob([workbook],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"})),link=document.createElement("a");
            link.href=url;link.download=`星星日記_${latestChild.name.replace(/[\\/:*?"<>|]/g,"_")}_${latestRange.start}_至_${latestRange.end}.xlsx`;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);updateTime();
            void fetch("/api/telemetry",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({eventType:"excel_exported",dedupeKey:`excel:${crypto.randomUUID()}`})}).catch(()=>undefined);
        }finally{setExporting(false)}
    }
    return <div className="analytics weekly-analytics">
        <section className="analytics-panel analytics-overview"><div className="analytics-title"><div><h2>📊 {child.name} 的資料分析</h2><p>所有圖表、統計與 Excel 共用同一日期範圍；日期與跨日均採 Asia/Taipei。兌換消耗與行為扣星分開統計。</p><small>{range.label}・{range.start} 至 {range.end}</small></div><div className="analytics-title-actions"><button type="button" className="primary" disabled={exporting} onClick={()=>void exportExcel()}>{exporting?"刷新並匯出中…":"匯出 Excel"}</button>{lastUpdated&&<small>最後更新 {lastUpdated}</small>}</div></div><div className="analytics-range-controls"><label>日期範圍<select value={preset} onChange={event=>setPreset(event.target.value as AnalyticsRangePreset)}><option value="two_weeks">上週＋本週</option><option value="current_month">本月</option><option value="previous_month">上個月</option><option value="last_30_days">最近 30 天</option><option value="custom">自訂日期</option><option value="all">全部紀錄</option></select></label>{preset==="custom"&&<><label>開始日期<input type="date" value={customStart} max={customEnd} onChange={event=>setCustomStart(event.target.value)}/></label><label>結束日期<input type="date" value={customEnd} min={customStart} onChange={event=>setCustomEnd(event.target.value)}/></label></>}</div></section>
        {!hasAnyData&&<section className="analytics-no-data"><span>📊</span><h2>這個日期範圍尚無紀錄</h2><p>每日統計與 Excel 仍會保留每一天並顯示 0，或可切換其他日期範圍。</p></section>}
        <section aria-labelledby="weekly-summary-title"><div className="analytics-section-title"><div><h2 id="weekly-summary-title">日期範圍摘要</h2><p>兌換是消費紀錄，不會算成扣星。</p></div></div><div className={`weekly-summary-grid ${chartWeeks.length===1?"is-single":"is-stacked"}`}>{chartWeeks.map((week,index)=><WeeklySummaryCard key={week.period.key} week={week} redemptionCost={summaryCosts[index]??0}/>)}</div></section>
        <section className="analytics-panel task-completion-analysis" aria-labelledby="task-completion-title"><div className="analytics-section-title"><div><h2 id="task-completion-title">📋 每日任務達成率分析</h2><p>排定與完成依歷史任務快照計算；補登歸到任務日期，今日未完成只顯示為進行中。</p></div></div><div className="task-completion-summary"><article><small>範圍加權達成率</small><strong>{taskRangeRate===null?"—":`${taskRangeRate}%`}</strong></article><article><small>連續全數完成</small><strong>{taskFullStreak} 天</strong></article><article><small>表現最好</small><strong>{taskBestDay?`${shortAnalyticsDate(taskBestDay.date)}・${taskBestDay.completionRate}%`:"—"}</strong></article><article><small>可多關注</small><strong>{taskAttentionDay?`${shortAnalyticsDate(taskAttentionDay.date)}・${taskAttentionDay.completionRate}%`:"—"}</strong></article></div><div className="task-completion-week-list">{taskWeeks.map(week=><TaskCompletionWeekCard key={week.period.key} period={week.period} days={week.days} scaleMaximum={taskScaleMaximum} onSelect={setSelectedTaskDay}/>)}</div>{selectedTaskDay&&<article className="task-day-detail" aria-live="polite"><header><div><h3>{formatTaipeiDate(selectedTaskDay.date)}</h3><p>完成 {selectedTaskDay.completedCount}／排定 {selectedTaskDay.scheduledCount}{selectedTaskDay.isTodayInProgress?"・今天仍在進行中":""}</p></div><button type="button" aria-label="關閉當日任務明細" onClick={()=>setSelectedTaskDay(null)}>×</button></header><div className="task-day-detail-groups"><div><h4>已完成</h4>{selectedTaskDay.executions.filter(item=>item.status==="completed").map(item=><p key={`${item.definitionId}-completed`}><span>{item.icon} {item.title}</span><small>{item.backfilled?item.backfillSource==="current_definition"?"依目前設定補登":"補登":"當日完成"}</small></p>)}{!selectedTaskDay.executions.some(item=>item.status==="completed")&&<p className="empty">沒有已完成任務</p>}</div><div><h4>{selectedTaskDay.isTodayInProgress?"進行中":"未完成"}</h4>{selectedTaskDay.executions.filter(item=>item.status==="missed"||item.status==="in_progress").map(item=><p key={`${item.definitionId}-pending`}><span>{item.icon} {item.title}</span><small>{item.status==="in_progress"?"尚未結算":"未完成"}</small></p>)}{!selectedTaskDay.executions.some(item=>item.status==="missed"||item.status==="in_progress")&&<p className="empty">沒有未完成任務</p>}</div><div><h4>不適用</h4>{selectedTaskDay.executions.filter(item=>item.status==="not_applicable").map(item=><p key={`${item.definitionId}-skipped`}><span>{item.icon} {item.title}</span><small>不列入達成率</small></p>)}{!selectedTaskDay.executions.some(item=>item.status==="not_applicable")&&<p className="empty">沒有不適用任務</p>}</div></div></article>}</section>
        <section className="analytics-panel task-health-analysis" aria-labelledby="task-health-title"><div className="analytics-section-title task-health-heading"><div><h2 id="task-health-title">🩺 任務健康度與調整建議</h2><p>依排定執行次數加權判斷；未排定日與不適用日不會被算成失敗。</p></div><label>分析期間<select value={healthDays} onChange={event=>setHealthDays(Number(event.target.value) as 14|30|90)}><option value={14}>最近 14 天</option><option value={30}>最近 30 天</option><option value={90}>最近 90 天</option></select></label></div>{healthMetrics.filter(metric=>!metric.graduated).length?<div className="task-health-grid">{healthMetrics.filter(metric=>!metric.graduated).map(metric=><article className={`task-health-card status-${metric.healthStatus}`} key={metric.definitionId}><header><div><span aria-hidden="true">{metric.icon}</span><div><h3>{metric.title}</h3><small>{metric.currentTask?"目前任務":"歷史任務"}</small></div></div><span className="task-health-badge">{taskHealthLabels[metric.healthStatus]}</span></header><div className="task-health-rate"><strong>{metric.completionRate===null?"—":`${metric.completionRate}%`}</strong><span>完成 {metric.completedCount}／排定 {metric.scheduledCount}</span></div><div className="task-health-streaks"><span>連續完成 <b>{metric.currentCompletionStreak}</b></span><span>連續未完成 <b>{metric.currentMissStreak}</b></span><span>成熟度 <b>{maturityLabels[metric.maturityStatus]}</b></span></div>{!dismissedRecommendations.has(metric.definitionId)&&<div className="task-health-suggestion"><p>{metric.recommendations[0]}</p><button type="button" aria-label={`略過${metric.title}的這則建議`} onClick={()=>setDismissedRecommendations(current=>new Set(current).add(metric.definitionId))}>略過</button></div>}<div className="task-health-card-actions"><button type="button" onClick={()=>setSelectedHealth(metric)}>查看分析</button>{isParent&&metric.currentTask&&<button type="button" onClick={()=>onAdjustTask(metric.definitionId)}>調整任務</button>}{isParent&&metric.currentTask&&metric.maturityStatus==="established"&&<button type="button" className="graduate-habit-button" onClick={()=>setHabitConfirm(metric)}>習慣畢業</button>}</div></article>)}</div>:<p className="empty">目前沒有可分析的任務。建立並執行每日任務後，這裡會逐步累積健康度。</p>}<div className="graduated-habits"><div><h3>🎓 已養成習慣</h3><p>畢業後不再每天排定或發放星星，歷史完成紀錄仍完整保留。</p></div>{graduatedHabits.length?<div className="graduated-habit-list">{graduatedHabits.map(habit=><article key={habit.definitionId}><span>{habit.icon}</span><div><strong>{habit.title}</strong><small>{habit.graduatedAt?`${habit.graduatedAt.slice(0,10).replaceAll("-","/")} 畢業`:"已畢業"}・畢業前 30 天 {habit.lastThirtyDaysRate===null?"資料不足":`${habit.lastThirtyDaysRate}%`}</small></div>{isParent&&<button type="button" disabled={habitBusy} onClick={()=>void onHabitAction(habit.definitionId,"reactivate")}>重新啟用</button>}</article>)}</div>:<p className="empty">目前還沒有畢業的習慣。達到穩定門檻後，可由家長手動確認。</p>}</div></section>
        <section className="analytics-panel" aria-labelledby="weekly-chart-title"><div className="analytics-section-title"><div><h2 id="weekly-chart-title">📊 每日星星變化</h2><p>每週各自固定在完整寬度中；加星在 0 軸上方，扣星在下方，同項目跨週維持相同顏色。</p></div></div><div className="weekly-chart-list">{chartWeeks.map(week=><WeeklyDivergingBarChart key={week.period.key} week={week} scaleMaximum={chartMaximum}/>)}</div></section>
        <section className="analytics-panel" aria-labelledby="source-title"><div className="analytics-section-title"><div><h2 id="source-title">🥧 星星來源分析</h2><p>上週與本週各自統計總數、來源與 Top 3；點擊或觸碰項目可查看比例與紀錄筆數。</p></div></div><div className="weekly-breakdown-list">{chartWeeks.map(week=><WeeklyBreakdownSection key={week.period.key} week={week}/>)}</div></section>
        <section className="analytics-panel" aria-labelledby="redemption-title"><div className="analytics-section-title"><div><h2 id="redemption-title">🎁 兌換統計</h2><p>上週與本週各自排序；兌換依當時的名稱與實際消耗快照合併，不受目前獎品價格或刪除影響。</p></div></div><div className="redemption-week-list">{weeklyRedemptions.map(week=><WeeklyRedemptionTable key={week.period.key} label={week.period.label} range={formatWeekRange(week.period)} items={week.items}/>)}</div></section>
        {selectedHealth&&<TaskHealthDetail metric={selectedHealth} isParent={isParent} onAdjust={taskId=>{setSelectedHealth(null);onAdjustTask(taskId)}} onGraduate={metric=>{setSelectedHealth(null);setHabitConfirm(metric)}} onClose={()=>setSelectedHealth(null)}/>}
        {habitConfirm&&<div className="modal-back"><section className="modal habit-graduation-modal" role="dialog" aria-modal="true" aria-labelledby="habit-graduation-title"><button className="close" aria-label="關閉習慣畢業確認" disabled={habitBusy} onClick={()=>setHabitConfirm(null)}>×</button><h2 id="habit-graduation-title">🎓 確認習慣畢業</h2><p>「{habitConfirm.title}」畢業後將停止每天排定與發放星星，但所有歷史紀錄與分析都會保留。</p><div className="confirm-box"><p>最近完成率<strong>{habitConfirm.completionRate}%</strong></p><p>目前連續完成<strong>{habitConfirm.currentCompletionStreak} 次</strong></p><p>之後仍可<strong>從已養成習慣重新啟用</strong></p></div><div className="record-actions"><button type="button" className="save" disabled={habitBusy} onClick={()=>void confirmHabitGraduation()}>{habitBusy?"處理中…":"確認標記為已養成"}</button><button type="button" className="cancel-action" disabled={habitBusy} onClick={()=>setHabitConfirm(null)}>取消</button></div></section></div>}
    </div>;
}
export default function App({account}:{account:SignedInAccount}) {
    const [data, setData] = useState(fallback), [cid, setCid] = useState(""), [tab, setTab] = useState("首頁"), [role, setRole] = useState("孩子"), [password, setPassword] = useState(""), [passwordSet, setPasswordSet] = useState(false), [securityInfo,setSecurityInfo]=useState<SecurityInfo>({configured:false,questionType:"",questionText:"",hint:""}), [login, setLogin] = useState(false), [forgotPassword,setForgotPassword]=useState(false), [record, setRecord] = useState(false), [redeem, setRedeem] = useState<Reward | null>(null), [quickConfirm, setQuickConfirm] = useState<Template | null>(null), [toast, setToast] = useState(""), [loading, setLoading] = useState(true),[loadFailed,setLoadFailed]=useState(false),[refreshingData,setRefreshingData]=useState(false),[redemptionBusy,setRedemptionBusy]=useState("");
    const [crop,setCrop]=useState<CropTarget|null>(null),[todayKey,setTodayKey]=useState(taipeiDateKey()),[taskDateView,setTaskDateView]=useState<"today"|"yesterday">("today"),[taskBusy,setTaskBusy]=useState(""),[taskConfirm,setTaskConfirm]=useState<DailyTaskRecord|null>(null),[taskSyncError,setTaskSyncError]=useState(false),[officialLibraryOpen,setOfficialLibraryOpen]=useState(false);
    const [quickChildId, setQuickChildId] = useState("");
    const [currentDefinitionConfirm,setCurrentDefinitionConfirm]=useState<DailyTaskRecord|null>(null);
    const [savedSettingsSignature,setSavedSettingsSignature]=useState(""),[savingSettings,setSavingSettings]=useState(false),[imageUploading,setImageUploading]=useState(false),[keyboardOpen,setKeyboardOpen]=useState(false),[pendingSettingsIntent,setPendingSettingsIntent]=useState<SettingsIntent|null>(null);
    const [invalidIntegerFields,setInvalidIntegerFields]=useState<Set<string>>(()=>new Set()),[integerResetSignal,setIntegerResetSignal]=useState(0);
    const [settingsTab,setSettingsTab]=useState<SettingsTabKey>("children");
    const [editor,setEditor]=useState<{key:string;reward?:Reward}|null>(null);
    const [rewardQuery,setRewardQuery]=useState("");
    const [rewardOrder,setRewardOrder]=useState<RewardOrder>("custom");
    function toggleEditor(key:string, reward?:Reward, added=false) {
        if (!added && editor?.key===key) { setEditor(null); return; }
        setEditor({key,reward});
        revealEditor(key,added);
    }
    const [accountAccess,setAccountAccess]=useState<AccountAccessInfo>({
        role:account.role,
        boundChildId:account.boundChildId,
        childAccountMode:account.childAccountMode,
        permissions:account.boundChildId?[{childId:account.boundChildId,canView:true,canOperate:true}]:[],
    });
    const setIntegerValidity=useCallback((key:string,invalid:boolean)=>{setInvalidIntegerFields(current=>{const next=new Set(current);if(invalid)next.add(key);else next.delete(key);return next.size===current.size&&[...next].every(item=>current.has(item))?current:next})},[]);
    const revisionRef=useRef(0),settingsDirtyRef=useRef(false),settingsBusyRef=useRef(false),savingSettingsRef=useRef(false),savedStateRef=useRef<State|null>(null),intentTriggerRef=useRef<HTMLElement|null>(null),toastTimerRef=useRef<ReturnType<typeof setTimeout>|null>(null),refreshPromiseRef=useRef<Promise<AppRefreshResult>|null>(null);
    const [journalBusy,setJournalBusy]=useState(false),[checking,setChecking]=useState(false),[historySize,setHistorySize]=useState(30);
    const journalLock=useRef(false), verifying=useRef(false), lastTag=useRef(""), requestSerial=useRef(0);
    const syncLock=useRef(false), lastCheck=useRef(0), retryIds=useRef(new Map<string,string>());
    const [syncWarning,setSyncWarning]=useState(false);
    const retryId=(key:string)=>{
        const id=retryIds.current.get(key)??crypto.randomUUID();
        retryIds.current.set(key,id);
        return id;
    };
    const mainNavigationRef=useRef<HTMLElement|null>(null);
    const settingsPanelRef=useRef<HTMLDivElement|null>(null),settingsTabButtonRefs=useRef<Partial<Record<SettingsTabKey,HTMLButtonElement>>>({}),settingsTabScrollPositions=useRef<Partial<Record<SettingsTabKey,number>>>({});
    const child = data.children.find(c => c.id === cid) || data.children[0] || emptyChild;
    const canOperateSelectedChild=account.role!=="child"||Boolean(accountAccess.permissions.find(permission=>permission.childId===child.id)?.canOperate);
    const childBalance=useMemo(()=>({total:childStarTotal(data.entries,data.redemptions,child.id)}),[data.entries,data.redemptions,child.id]);
    useEffect(()=>{
        const parameters=new URLSearchParams(window.location.search),debugEnabled=process.env.NODE_ENV==="development"||parameters.get("debugStars")==="1"||window.localStorage.getItem("star-diary:debug-stars")==="1";
        if(debugEnabled)logStarBalanceDebug({childName:child.name,report:calculateChildStarBalance(data.entries,data.redemptions,child.id),cachedTotal:Number(child.stars)||0,displayedTotal:childBalance.total});
    },[child.id,child.name,child.stars,childBalance,data.entries,data.redemptions]);
    const entryRows=useMemo(()=>tab==="首頁"||tab==="星星紀錄"?data.entries.filter(entry=>entry.childId===cid)
        .map(entry=>({entry,time:entryTimestamp(entry)})).sort((a,b)=>b.time-a.time).map(row=>row.entry):[],[data.entries,cid,tab]);
    const redemptionRows=useMemo(()=>tab==="兌換紀錄"?data.redemptions.filter(row=>row.childId===cid):[],[tab,cid,data.redemptions]);
    const busy=journalBusy||Boolean(taskBusy)||savingSettings||imageUploading;
    const quickTemplatesByType=useMemo(()=>({star:orderedTemplatesByType(data.templates,"star"),deduct:orderedTemplatesByType(data.templates,"deduct"),special:orderedTemplatesByType(data.templates,"special")}),[data.templates]);
    const currentSettingsSignature=useMemo(()=>settingsSignature(data,""),[data]);
    const hasUnsavedChanges=Boolean(savedSettingsSignature)&&currentSettingsSignature!==savedSettingsSignature;
    const showSettingsSaveBar=role==="家長"&&tab==="家庭設定"&&(hasUnsavedChanges||invalidIntegerFields.size>0||imageUploading||savingSettings);
    const loadFromEffect=useEffectEvent((background=false)=>reloadState(background));
    useEffect(() => { loadFromEffect().then(result=>setLoadFailed(!result)).finally(() => setLoading(false)); }, []);
    useEffect(()=>{
        const expired=()=>{setData(fallback);setCid("");setPassword("");setLoadFailed(false);setLoading(true);window.location.replace("/")};
        window.addEventListener(SESSION_EXPIRED_EVENT,expired);
        return()=>window.removeEventListener(SESSION_EXPIRED_EVENT,expired);
    },[]);
    useEffect(()=>{
        if(loading)return;
        document.documentElement.dataset.starDiaryReady="true";
        const frame=window.requestAnimationFrame(()=>window.dispatchEvent(new Event("star-diary:ready")));
        return()=>window.cancelAnimationFrame(frame);
    },[loading]);
    useEffect(()=>{
        const navigation=mainNavigationRef.current,current=navigation?.querySelector<HTMLButtonElement>('button[aria-current="page"]');
        if(!current)return;
        const frame=window.requestAnimationFrame(()=>{
            try{current.scrollIntoView({block:"nearest",inline:"center"})}
            catch{current.scrollIntoView(false)}
        });
        return()=>window.cancelAnimationFrame(frame);
    },[loading,role,tab]);
    useEffect(()=>{
        const syncFromLocation=()=>{
            if(tab!=="家庭設定")return;
            const fromHash=settingsTabFromHash(window.location.hash);
            if(fromHash&&fromHash!==settingsTab){settingsTabScrollPositions.current[settingsTab]=window.scrollY;setEditor(null);setSettingsTab(fromHash)}
        };
        if(tab!=="家庭設定")return;
        if(!settingsTabFromHash(window.location.hash))window.history.replaceState(window.history.state,"",`${window.location.pathname}${window.location.search}#${settingsTab}`);
        const frame=window.requestAnimationFrame(syncFromLocation);
        window.addEventListener("popstate",syncFromLocation);
        window.addEventListener("hashchange",syncFromLocation);
        return()=>{window.cancelAnimationFrame(frame);window.removeEventListener("popstate",syncFromLocation);window.removeEventListener("hashchange",syncFromLocation)};
    },[settingsTab,tab]);
    useEffect(()=>{
        if(tab!=="家庭設定")return;
        const frame=window.requestAnimationFrame(()=>{
        if(settingsTab!=="dailyTasks"&&officialLibraryOpen)setOfficialLibraryOpen(false);
        if(crop&&((crop.kind==="avatar"&&settingsTab!=="children")||(crop.kind==="reward"&&settingsTab!=="rewards"))){URL.revokeObjectURL(crop.url);setCrop(null)}
        });
        return()=>window.cancelAnimationFrame(frame);
    },[crop,officialLibraryOpen,settingsTab,tab]);
    useEffect(()=>{
        if(tab!=="家庭設定")return;
        const frame=window.requestAnimationFrame(()=>{
            settingsTabButtonRefs.current[settingsTab]?.scrollIntoView({block:"nearest",inline:"center"});
            const saved=settingsTabScrollPositions.current[settingsTab];
            const panelTop=0;
            window.scrollTo({top:saved??Math.max(0,panelTop),behavior:"auto"});
        });
        return()=>window.cancelAnimationFrame(frame);
    },[settingsTab,tab]);
    useEffect(()=>{if(!hasUnsavedChanges)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=""};window.addEventListener("beforeunload",warn);return()=>window.removeEventListener("beforeunload",warn)},[hasUnsavedChanges]);
    useEffect(()=>{settingsDirtyRef.current=hasUnsavedChanges;settingsBusyRef.current=hasUnsavedChanges||invalidIntegerFields.size>0||savingSettings||imageUploading},[hasUnsavedChanges,imageUploading,invalidIntegerFields.size,savingSettings]);
    useEffect(()=>{
        if(loading||loadFailed)return;
        const check=async()=>{
            if(document.visibilityState==="hidden" || syncLock.current || settingsBusyRef.current || journalLock.current ||
                refreshPromiseRef.current || document.querySelector(".modal-back,[role='dialog'],dialog[open]"))return;
            if(taipeiDateKey()===todayKey&&Date.now()-lastCheck.current<12000)return;
            syncLock.current=true;
            try{await loadFromEffect(true)}finally{syncLock.current=false}
        };
        const timer=window.setInterval(check,60000);
        document.addEventListener("visibilitychange",check);
        window.addEventListener("focus",check);
        window.addEventListener("online",check);
        return()=>{window.clearInterval(timer);window.removeEventListener("online",check);document.removeEventListener("visibilitychange",check);window.removeEventListener("focus",check)};
    },[loading,loadFailed,todayKey]);
    useEffect(()=>{
        const escape=(event:KeyboardEvent)=>{
            if(event.key!=="Escape"||event.isComposing||event.defaultPrevented||journalLock.current||verifying.current)return;
            if(login){setPassword("");setLogin(false)}
            else if(redeem)setRedeem(null);
            else if(quickConfirm)setQuickConfirm(null);
            else if(taskConfirm)setTaskConfirm(null);
            else if(currentDefinitionConfirm)setCurrentDefinitionConfirm(null);
            else if(record)setRecord(false);
        };
        document.addEventListener("keydown",escape);
        return()=>document.removeEventListener("keydown",escape);
    },[login,redeem,quickConfirm,taskConfirm,currentDefinitionConfirm,record]);

    useEffect(()=>{
        const viewport=window.visualViewport;
        if(!viewport)return;
        let frame=0;
        const update=()=>{
            window.cancelAnimationFrame(frame);
            frame=window.requestAnimationFrame(()=>{
                const active=document.activeElement,isField=active instanceof HTMLInputElement||active instanceof HTMLTextAreaElement||active instanceof HTMLSelectElement;
                setKeyboardOpen(isField&&window.innerHeight-viewport.height>140);
            });
        };
        let focusTimer=0;
        const focusUpdate=()=>{window.clearTimeout(focusTimer);focusTimer=window.setTimeout(update,40)};
        viewport.addEventListener("resize",update);window.addEventListener("focusin",focusUpdate);window.addEventListener("focusout",focusUpdate);
        return()=>{window.cancelAnimationFrame(frame);window.clearTimeout(focusTimer);viewport.removeEventListener("resize",update);window.removeEventListener("focusin",focusUpdate);window.removeEventListener("focusout",focusUpdate)};
    },[]);
    const say = (s: string) => { if(toastTimerRef.current)clearTimeout(toastTimerRef.current);setToast(s);toastTimerRef.current=setTimeout(() => setToast(""), 2800); };
    useEffect(()=>{
        const frame=window.requestAnimationFrame(()=>{
        const parameters=new URLSearchParams(window.location.search);
        if(parameters.get("auth_intent")==="create_family")say("此帳號已經是家庭成員，已開啟原本家庭");
        if(parameters.get("setup")==="dailyTasks"&&account.role!=="child"){setSettingsTab("dailyTasks");window.history.replaceState(window.history.state,"",window.location.pathname+window.location.search+"#dailyTasks");setLogin(true)}
        if(parameters.has("auth_intent")||parameters.has("setup")){
            parameters.delete("auth_intent");parameters.delete("setup");
            const query=parameters.toString();
            window.history.replaceState(window.history.state,"",`${window.location.pathname}${query?`?${query}`:""}${window.location.hash}`);
        }
        });
        return()=>window.cancelAnimationFrame(frame);
    },[account.role]);
    function normalizedClientState(loaded:Partial<State>):State{const normalized:State={...fallback,...loaded,children:Array.isArray(loaded.children)?loaded.children:fallback.children,entries:Array.isArray(loaded.entries)?loaded.entries:[],rewards:Array.isArray(loaded.rewards)?loaded.rewards:[],templates:normalizeTemplateSortOrders(Array.isArray(loaded.templates)?loaded.templates:[]),redemptions:Array.isArray(loaded.redemptions)?loaded.redemptions:[],specialRewards:Array.isArray(loaded.specialRewards)?loaded.specialRewards:[],rewardIconLibrary:Array.isArray(loaded.rewardIconLibrary)?loaded.rewardIconLibrary:[],dailyTasks:Array.isArray(loaded.dailyTasks)?loaded.dailyTasks:[],dailyTaskRecords:Array.isArray(loaded.dailyTaskRecords)?loaded.dailyTaskRecords:[],dailyTaskSettings:loaded.dailyTaskSettings&&typeof loaded.dailyTaskSettings==="object"?loaded.dailyTaskSettings:{},favoriteOfficialTaskIds:Array.isArray(loaded.favoriteOfficialTaskIds)?loaded.favoriteOfficialTaskIds:[],dailyTaskSortMode:loaded.dailyTaskSortMode==="custom"?"custom":"flow"};return withCalculatedStarBalances(normalized)}
    function establishSettingsBaseline(next:State){const snapshot=next;savedStateRef.current=snapshot;setSavedSettingsSignature(settingsSignature(snapshot,""));setInvalidIntegerFields(new Set());setIntegerResetSignal(value=>value+1)}
    function applyServerPayload(result:{state?:Partial<State>;revision?:number;passwordSet?:boolean;security?:SecurityInfo;access?:AccountAccessInfo},options:{replaceSettings?:boolean;establishBaseline?:boolean}={}){const incoming=Number(result.revision);if(Number.isFinite(incoming)&&incoming<revisionRef.current)return false;if(result.state){lastTag.current="";const next=normalizedClientState(result.state),preserveDraft=settingsDirtyRef.current&&!options.replaceSettings;if(preserveDraft)setData(current=>applyEditableSettings(next,current));else{setData(next);setCid(current=>next.children.some(item=>item.id===current)?current:(next.children[0]?.id||current));if(options.establishBaseline!==false)establishSettingsBaseline(next)}}if(Number.isFinite(incoming))revisionRef.current=incoming;if(typeof result.passwordSet==="boolean")setPasswordSet(result.passwordSet);if(result.security)setSecurityInfo(result.security);if(result.access){
            if(result.access.role!==account.role){setPassword("");setRole("孩子");setData(fallback);window.location.reload();return false}
            setAccountAccess(result.access)
        }return true}
    async function reloadState(background=false):Promise<State|null>{
        const serial=++requestSerial.current;
        try{
            const response=await authenticatedFetch(`/api/state?t=${Date.now()}`,{cache:"no-store",headers:background&&lastTag.current?{"If-None-Match":lastTag.current}:{}});
            if(serial!==requestSerial.current)return null;
            lastCheck.current=Date.now();
            if(response.status===304){setSyncWarning(false);return savedStateRef.current}
            if(response.status===403){setPassword("");setRole("孩子");setData(fallback);setLoadFailed(true);return null}
            const result=await response.json();
            if(!response.ok||!result.state)throw new Error(result.error||"無法讀取資料");
            if(serial!==requestSerial.current||background&&(settingsBusyRef.current||journalLock.current||document.querySelector(".modal-back,[role='dialog'],dialog[open]")))return null;
            if(!applyServerPayload(result))return null;
            lastTag.current=response.headers.get("ETag")||"";
            setSyncWarning(false);if(taipeiDateKey()!==todayKey){setTaskConfirm(null);setCurrentDefinitionConfirm(null)}setTodayKey(taipeiDateKey());setLoadFailed(false);
            return savedStateRef.current??normalizedClientState(result.state);
        }catch{if(serial===requestSerial.current)setSyncWarning(true);return null}
    }
    async function refreshAllData():Promise<AppRefreshResult>{
        if(journalLock.current){say("正在儲存，請稍候");return{status:"cancelled"}}
        if(refreshPromiseRef.current)return refreshPromiseRef.current;
        if(document.querySelector(".modal-back,[role='dialog'],dialog[open]")){say("請先關閉目前的操作視窗，再重新整理資料");return{status:"cancelled"}}
        if(savingSettings||imageUploading){say(imageUploading?"圖片上傳中，請稍候再重新整理":"設定正在儲存，請稍候再重新整理");return{status:"cancelled"}}
        if(settingsBusyRef.current&&!window.confirm("目前有尚未儲存的變更，確定要重新整理嗎？"))return{status:"cancelled"};
        const operation=(async()=>{
            setRefreshingData(true);
            try{
                const sessionRequest=fetch(`/api/auth/session?t=${Date.now()}`,{cache:"no-store"}).then(response=>{if(!response.ok)throw new Error("登入資料更新失敗");return response.json()});
                const latest=await reloadState();
                if(!latest)throw new Error("家庭資料更新失敗");
                await sessionRequest;
                const detail:AppDataRefreshDetail={tasks:[]};
                window.dispatchEvent(new CustomEvent<AppDataRefreshDetail>(APP_DATA_REFRESH_EVENT,{detail}));
                const taskResults=await Promise.all(detail.tasks);
                if(taskResults.some(result=>!result))throw new Error("部分資料更新失敗");
                say(settingsDirtyRef.current?"資料已更新，尚未儲存的設定仍保留":"資料已更新");
                return{status:"success",message:"已更新"} as AppRefreshResult;
            }catch{
                say("更新資料失敗，請檢查網路後再試");
                return{status:"error",message:"更新失敗"} as AppRefreshResult;
            }finally{
                setRefreshingData(false);
                refreshPromiseRef.current=null;
            }
        })();
        refreshPromiseRef.current=operation;
        return operation;
    }
    async function refreshAnalytics(){const latest=await reloadState();say(latest?"分析資料已刷新":"刷新失敗，請檢查網路後再試");return latest}
    async function rebaseSettingsDraft(draft:State){try{const response=await authenticatedFetch(`/api/state?t=${Date.now()}`,{cache:"no-store"}),result=await response.json();if(!response.ok||!result.state)return false;const incoming=Number(result.revision);if(Number.isFinite(incoming))revisionRef.current=incoming;if(typeof result.passwordSet==="boolean")setPasswordSet(result.passwordSet);if(result.security)setSecurityInfo(result.security);const remote=normalizedClientState(result.state),merged=applyEditableSettings(remote,draft);establishSettingsBaseline(remote);setData(merged);setCid(current=>merged.children.some(item=>item.id===current)?current:(merged.children[0]?.id||current));setTodayKey(taipeiDateKey());return true}catch{return false}}
    async function persist(next: State,options:PersistOptions={}) {const balancedNext=withCalculatedStarBalances(next);try{const r = await authenticatedFetch("/api/state", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "save", state: balancedNext, password,expectedRevision:revisionRef.current }) }),x=await r.json();if(!r.ok){if(options.preserveDraftOnFailure){if(r.status===409&&options.draftForRebase&&await rebaseSettingsDraft(options.draftForRebase))say("其他裝置已有新資料，未儲存內容已保留，請確認後再次儲存");else say(x.error || "儲存失敗，未儲存內容仍為你保留");return false}await reloadState();say(x.error || "儲存失敗");return false}const applied=applyServerPayload(x,{replaceSettings:true,establishBaseline:true});if(!applied){say("收到較舊的儲存結果，請再試一次");return false}say(options.successMessage||"已儲存所有設定");return true}catch{if(!options.preserveDraftOnFailure)await reloadState();say(options.preserveDraftOnFailure?"儲存失敗，未儲存內容仍為你保留":"儲存失敗，請檢查網路後再試");return false}}
    async function sendOperation(body:Record<string,unknown>,success:string,retryKey?:string, reportError?:(message:string)=>void){
        const report=reportError??say;
        if(journalLock.current||savingSettingsRef.current||refreshPromiseRef.current){report("正在處理上一筆，請稍候");return false}
        journalLock.current=true;setJournalBusy(true);
        try{
            const base=revisionRef.current;
            const response=await authenticatedFetch("/api/state",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...body,patchFrom:base})});
            const result=await response.json();
            if(response.ok&&result?.patch){
                const patch=result.patch;
                if(patch.from!==base||base!==revisionRef.current){
                    if(!await reloadState())throw new Error("請重新整理後確認");
                }else{
                    result.state={
                        ...data, entries:mergeJournalRows(data.entries,patch.entries,patch.removedEntryId),
                        redemptions:mergeJournalRows(data.redemptions,patch.redemptions),
                        dailyTaskRecords:mergeJournalRows(data.dailyTaskRecords,patch.dailyTaskRecords),
                        specialRewards:patch.specialRewards,
                    };
                }
            }
            if(!response.ok||(!result?.state&&!result?.patch)){
                if(response.status===409||response.status===404)await reloadState();
                if(response.status===403&&role==="家長"){setPassword("");setRole("孩子");setTab("首頁")}
                report(result?.error||"尚未取得確認，請更新後核對");
                return false;
            }
            if(result.state)applyServerPayload(result);
            if(retryKey)retryIds.current.delete(retryKey);
            setSyncWarning(false);say(success);
            return true;
        }catch{
            const state=await reloadState();
            const id=retryKey?retryIds.current.get(retryKey):undefined;
            if(id&&state&&(state.entries.some(e=>e.id===id)||state.redemptions.some(r=>r.id===id))){
                retryIds.current.delete(retryKey!);say(success);return true;
            }
            report("連線中斷，尚未取得結果。請重新整理核對後再試");
            return false;
        }finally{journalLock.current=false;setJournalBusy(false)}
    }
    function editSettings(update:State|((current:State)=>State)){setData(current=>typeof update==="function"?(update as (value:State)=>State)(current):update)}
    function restoreSettingsSnapshot(showToast=true){const snapshot=savedStateRef.current;if(!snapshot)return null;setEditor(null);setData(current=>applyEditableSettings(current,snapshot));setInvalidIntegerFields(new Set());setIntegerResetSignal(value=>value+1);settingsDirtyRef.current=false;setCid(current=>snapshot.children.some(item=>item.id===current)?current:(snapshot.children[0]?.id||current));if(showToast)say("已取消未儲存的變更");return snapshot}
    function performSettingsIntent(intent:SettingsIntent,availableState:State=data){
        setQuickChildId("");
        setHistorySize(30);
        window.scrollTo({top:0,behavior:"auto"});
        if(intent.kind==="tab"){
            if(tab==="家庭設定")setEditor(null);
            setTab(intent.value);
            if(intent.value==="任務挑戰"){setTaskDateView("today");if(Date.now()-lastCheck.current>12000)void syncDailyTasks()}
        }else if(intent.kind==="child"){
            setCid(availableState.children.some(item=>item.id===intent.value)?intent.value:(availableState.children[0]?.id||cid));
            if(tab==="任務挑戰"&&Date.now()-lastCheck.current>12000)void syncDailyTasks();
        }else{
            setPassword("");setQuickConfirm(null);setRecord(false);setRedeem(null);
            retryIds.current.clear();
            setRole("孩子");
            setTab("首頁");
        }
    }
    function requestSettingsIntent(intent:SettingsIntent,trigger?:HTMLElement|null){if(journalLock.current){say("處理中，請稍候");return}if(savingSettingsRef.current||imageUploading){say(imageUploading?"圖片上傳中，請稍候":"設定儲存中，請稍候");return}if(tab==="家庭設定"&&hasUnsavedChanges){intentTriggerRef.current=trigger||(document.activeElement instanceof HTMLElement?document.activeElement:null);setPendingSettingsIntent(intent);return}performSettingsIntent(intent)}
    function goTab(next:string,trigger?:HTMLElement|null){if(next===tab)return;requestSettingsIntent({kind:"tab",value:next},trigger)}
    function switchToChildMode(trigger?:HTMLElement|null){if(role==="孩子")return;requestSettingsIntent({kind:"childMode"},trigger)}
    function requestChildChange(next:string,trigger?:HTMLElement|null){if(next===cid)return;requestSettingsIntent({kind:"child",value:next},trigger)}
    function continueEditing(){setPendingSettingsIntent(null)}
    function discardAndContinue(){const intent=pendingSettingsIntent;if(!intent)return;const snapshot=restoreSettingsSnapshot(false);setPendingSettingsIntent(null);if(snapshot)performSettingsIntent(intent,snapshot);say("已取消未儲存的變更")}
    async function saveAllSettings(){
        if(savingSettingsRef.current||imageUploading)return false;
        if(invalidIntegerFields.size){say("請先修正空白或超出範圍的數字欄位");return false}
        if(!hasUnsavedChanges)return true;
        const invalidWeekdayTask=data.dailyTasks.find(task=>task.enabled&&!normalizeWeekdays(task.weekdays).length);
        if(invalidWeekdayTask){showTaskEditor(invalidWeekdayTask.id);say(`「${invalidWeekdayTask.title}」請至少選擇一個執行星期`);return false}
        const invalidTask=data.dailyTasks.find(task=>task.enabled&&!task.applicableChildIds.length);
        if(invalidTask){showTaskEditor(invalidTask.id);say(`「${invalidTask.title}」請至少選擇一位適用孩子`);return false}
        savingSettingsRef.current=true;setSavingSettings(true);
        const draft=clonePersistedState(data),next=prepareSettingsForSave(draft);
        try{
            const saved=await persist(next,{preserveDraftOnFailure:true,optimistic:false,successMessage:"✅ 已儲存",draftForRebase:draft});
            if(saved)setEditor(null);
            return saved;
        }finally{savingSettingsRef.current=false;setSavingSettings(false)}
    }
    async function enterParent() { if(account.role==="child"){say("Child 帳號無法進入家長模式");return}if(role==="家長")return;if (!passwordSet) {
        setRole("家長");
        goTab("家庭設定");
        return;
    } setPassword("");setLogin(true); }
    async function verify() {
        if(verifying.current)return;
        verifying.current=true;setChecking(true);
        try{
            if(passwordSet){
                const response=await authenticatedFetch("/api/state",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"verify",password})});
                if(!response.ok){say(response.status===403?"密碼錯誤":"驗證失敗，請重試");return}
            }
            setRole("家長");setLogin(false);say("已進入家長模式");
            if(settingsTab==="dailyTasks"&&window.location.hash==="#dailyTasks")goTab("家庭設定");
        }catch{say("無法連線，請重試")}finally{verifying.current=false;setChecking(false)}
    }
    async function createFirstChild(name:string){const id=crypto.randomUUID(),next:State={...data,children:[{id,name,gender:"boy",avatar:"boy",stars:0}],dailyTaskSettings:{[id]:{...DEFAULT_DAILY_TASK_SETTINGS}}};const saved=await persist(next,{successMessage:"家庭已建立"});if(saved)setCid(id);return saved}
    if (loading)
        return <main className="loading" aria-label="正在載入家庭資料"><span className="visually-hidden">正在載入家庭資料</span></main>;
    if(loadFailed)return <FamilyLoadError account={account} onRetry={async()=>Boolean(await reloadState())}/>;
    if(!data.children.length)return account.role==="child"?<main className="family-onboarding-page"><section className="family-onboarding-card"><img src="/star-diary-logo.jpg" alt="" width={92} height={92}/><h1>目前沒有可查看的孩子</h1><p>請家庭 Owner 或 Parent 到「帳號管理」檢查你的 Child 綁定與查看權限，或在下方安全離開家庭。</p><button type="button" className="primary" onClick={()=>void signOut({callbackUrl:"/?switch=1"})}>切換 Google 帳號</button></section><section className="onboarding-account-management"><AccountManagement onMessage={say}/></section></main>:<EmptyFamilyOnboarding account={account} onCreate={createFirstChild} onMessage={say}/>;
    const groups=[
        {label:"首頁",icon:"⌂",pages:["首頁"]},
        {label:"任務",icon:"✓",pages:["任務挑戰"]},
        {label:"獎勵",icon:"☆",pages:["星星寶庫","兌換紀錄"]},
        {label:"紀錄",icon:"▥",pages:["星星紀錄","資料分析"]},
        ...(role==="家長"?[{label:"管理",icon:"⚙",pages:["家庭設定","帳號管理"]}]:account.role==="child"?[{label:"帳號",icon:"⚙",pages:["帳號管理"]}]:[])
    ];
    const group=groups.find(item=>item.pages.includes(tab));
    return <main className={`journal-app${showSettingsSaveBar?" has-settings-save-bar":""}${keyboardOpen?" keyboard-open":""}`}
        data-update-dirty={hasUnsavedChanges || invalidIntegerFields.size>0} data-update-busy={busy || checking || refreshingData}>
        <PullToRefresh onRefresh={refreshAllData}/>
        <header className="topbar">
            <button type="button" className="brand" aria-label="返回首頁｜星星日記" onClick={event => goTab("首頁",event.currentTarget)}><img className="brand-logo" src="/star-diary-logo.jpg" alt="" width={48} height={48}/><span className="brand-label">星星日記</span></button>
            <nav ref={mainNavigationRef} className="main-navigation" aria-label="主要導覽">
                {groups.map(item=><button key={item.label} className={item===group?"active":""} aria-current={item===group?"page":undefined} aria-label={item.pages.join("、")} onClick={event=>goTab(item.pages[0],event.currentTarget)}>
                    <span aria-hidden="true">{item.icon}</span><b>{item.label}</b>
                </button>)}
            </nav>
            <button type="button" className="nav-data-refresh" aria-busy={refreshingData} aria-label={refreshingData?"更新中":"重新整理資料"} title="↻ 重新整理資料" data-no-pull-refresh disabled={refreshingData||busy} onClick={()=>void refreshAllData()}><span aria-hidden="true">{refreshingData?"…":"↻"}</span><b>{refreshingData?"更新中…":"重新整理資料"}</b></button>
            <div className="role-switch">{account.role!=="child"&&<button className={role === "家長" ? "on" : ""} aria-pressed={role==="家長"} onClick={enterParent}>家長</button>}<button aria-pressed={role==="孩子"} className={role === "孩子" ? "on" : ""} onClick={event=>switchToChildMode(event.currentTarget)}>孩子</button></div><div className="signed-in-account">{account.image?<img src={account.image} alt="" referrerPolicy="no-referrer"/>:<span aria-hidden="true">G</span>}<div><strong>{account.name||"Google 使用者"}</strong><small>{account.email}</small></div><button type="button" onClick={()=>{setPassword("");setData(fallback);setCid("");setLoading(true);void signOut({callbackUrl:"/?switch=1"})}}>切換帳號</button></div>
        </header>
        <section className="shell">
        <PwaUpdateSlot/>
        {syncWarning&&<p className="sync-warning" role="status">連線暫時中斷，畫面可能是舊資料。請重新整理。</p>}
        <div className="hello"><div><p className="eyebrow">{role}模式 · {child.name}</p><h1>{tab === "首頁" ? `嗨，${child.name}！今天也很棒 👋` : tab}</h1><p>{account.role==="child"?canOperateSelectedChild?"你可以查看並操作這位孩子的任務與兌換。":"你可以查看這位孩子，但操作需由家長授權。":"每位孩子都有自己的星星與完整紀錄。"}</p></div><label className="child-pill"><Avatar c={child}/><select aria-label="切換孩子" value={cid} onChange={event => requestChildChange(event.target.value,event.currentTarget)}>{data.children.map(c => <option value={c.id} key={c.id}>{c.name}</option>)}</select></label></div>
        {group&&group.pages.length>1&&<nav className="journal-secondary" aria-label={group.label+"分類"}>{group.pages.map(page=><button key={page} aria-current={page===tab?"page":undefined} onClick={event=>goTab(page,event.currentTarget)}>{page}</button>)}</nav>}
    {tab === "首頁" && <><section className="hero-grid"><article className="balance-card"><p>我的星星</p><div className="big-star"><span>★</span><strong>{childBalance.total}</strong></div><small>每一次努力，都值得被看見</small></article>{account.role!=="child"&&<>{QuickTemplateHomeCard()}<article className="quick-card"><p>新增紀錄</p><strong>今天發生什麼事？</strong><div><button onClick={() => setRecord(true)}><span>＋★</span>加星／扣星／特殊</button></div></article></>}</section><Title text="最近紀錄"/>{Entries()}{entryRows.length>10&&<button className="journal-more" onClick={()=>goTab("星星紀錄")}>查看全部 {entryRows.length} 筆紀錄</button>}</>}
    {tab === "任務挑戰" && TaskChallenge()}
    {tab === "星星紀錄" && <><div className="record-tools"><span>{role==="家長"?"新增時可指定今天或過去的發生時間":"日期與時間會自動記錄"}</span>{role === "家長" && <button className="primary" onClick={() => setRecord(true)}>＋ 新增紀錄</button>}</div>{Entries()}{loadMore(entryRows.length)}</>}
    {tab === "星星寶庫" && <><div className="reward-top"><div><span>★</span><p>{child.name}目前有 <b>{childBalance.total}</b> 顆星星</p></div></div>{!canOperateSelectedChild&&<p className="child-readonly-notice">此帳號只有查看權限；兌換需由家長授予「可操作」。</p>}<div className="section-head prize-heading">
        <h2>星星獎品</h2>
        <button type="button" disabled={!canOperateSelectedChild || busy} onClick={()=>setQuickChildId(child.id)}>⚡ 快速兌換</button>
    </div><div className="reward-grid">{data.rewards.map(r => {const cost=positiveInt(r.cost);return <article className="reward-card" key={r.id}><div className="reward-icon">{r.image?<img src={r.image} alt={r.name}/>:r.icon}</div><h3>{r.name}</h3><p><span>★</span> {cost} 顆</p><button disabled={!canOperateSelectedChild||childBalance.total<cost||busy} onClick={() => { if(!canOperateSelectedChild)return say("這位孩子目前只有查看權限");if (childBalance.total < cost)return say(`星星不足，還差 ${cost - childBalance.total} 顆`); setRedeem({...r,cost,source:"star"}); }}>{childBalance.total<cost?`還差 ${cost-childBalance.total} 顆`:"使用星星兌換"}</button></article>})}</div><Title text="特殊獎勵倉庫"/><p className="warehouse-note">獲得特殊獎勵會自動進貨；家長確認兌換後出貨，庫存為 0 時自動下架。</p><div className="reward-grid">{data.specialRewards.filter(r=>r.stock>0).map(r=><article className="reward-card special-card" key={r.id}><div className="reward-icon">{r.image?<img src={r.image} alt={r.name}/>:r.icon}</div><h3>{r.name}</h3><p>庫存 <b>{r.stock}</b> 個</p><button disabled={!canOperateSelectedChild} onClick={()=>{if(!canOperateSelectedChild)return say("這位孩子目前只有查看權限");setRedeem({...r,source:"special"})}}>{role==="家長"?"直接兌換":"申請兌換"}</button></article>)}</div>{!data.specialRewards.some(r=>r.stock>0)&&<p className="empty">目前沒有特殊獎勵庫存</p>}</>}
    {tab === "兌換紀錄" && <><Title text="兌換歷史"/><div className="entries redemption-entries">{redemptionRows.slice(0,historySize).map(x => <article key={x.id}><div className="entry-icon">{x.quick?"⚡":"🎁"}</div><div className="entry-copy"><h3>{x.reward}</h3><small>{x.quick&&"快速兌換 · "}{x.date} · {x.status==="pending"?x.quick?"等待家長確認，尚未扣星":"等待家長確認":"已完成"}</small></div><strong>{x.source==="special"?"庫存 1 個":`${x.quick&&x.status==="pending"?"":"−"}${redemptionStarCost(x)} ★`}</strong>{x.status==="pending"&&<div className="redemption-actions">{role==="家長"&&<button className="primary" disabled={busy||Boolean(redemptionBusy)} onClick={()=>confirmRedemption(x)}>確認已交付</button>}{canOperateSelectedChild&&<button className="redemption-cancel" disabled={busy||Boolean(redemptionBusy)} onClick={()=>void cancelRedemption(x)}>{role==="家長"?"刪除申請":"取消申請"}</button>}</div>}</article>)}{!redemptionRows.length && <p className="empty">目前還沒有兌換紀錄</p>}</div>{loadMore(redemptionRows.length)}</>}
    {tab === "資料分析" && <Analytics key={child.id} data={data} child={child} onRefresh={refreshAnalytics} todayKey={todayKey} isParent={role==="家長"&&account.role!=="child"} onAdjustTask={adjustTaskFromAnalytics} onHabitAction={runHabitAction}/>}
    {tab === "家庭設定" && role === "家長" && Settings()}
    {tab === "帳號管理" && (account.role==="child"||role === "家長") && <AccountManagement onMessage={say}/>}</section>{showSettingsSaveBar&&<aside className={`settings-save-bar${keyboardOpen?" is-keyboard-open":""}`} role="region" aria-label="設定儲存操作" aria-busy={savingSettings||imageUploading}><div className="settings-save-bar-inner"><div className="settings-save-status" role="status" aria-live="polite"><span aria-hidden="true">⚙️</span><strong>{imageUploading?"圖片上傳中…":savingSettings?"正在儲存設定…":invalidIntegerFields.size?"請修正空白或超出範圍的數字":"你有尚未儲存的設定"}</strong></div><div className="settings-save-actions"><button type="button" className="settings-save-cancel" disabled={savingSettings||imageUploading} onClick={()=>restoreSettingsSnapshot()}>取消</button><button type="button" className="settings-save-submit" disabled={savingSettings||imageUploading} onClick={()=>void saveAllSettings()}>{imageUploading?"圖片上傳中…":savingSettings?"儲存中…":"儲存"}</button></div></div></aside>}{record&&account.role!=="child"&&<RecordModal templates={data.templates} allowBackdate={role==="家長"} onClose={()=>setRecord(false)} onSave={addEntry} onValidationError={say}/>} {redeem && RedeemModal()}
    {quickChildId && quickChildId===child.id && tab==="星星寶庫" && canOperateSelectedChild &&
        <QuickRedemption childName={child.name} balance={childBalance.total} pending={role==="孩子"} busy={busy}
            onClose={()=>setQuickChildId("")} onSubmit={submitQuickRedemption}/>}
    {quickConfirm&&account.role!=="child" && QuickConfirmModal()}{taskConfirm&&<div className="modal-back"><section className="modal quick-confirm-modal"><button className="close" aria-label="關閉任務確認" onClick={()=>setTaskConfirm(null)}>×</button><h2>{taskConfirm.date===addCalendarDays(todayKey,-1)?"補登昨天任務？":"確認完成任務"}</h2><div className="confirm-box"><p>任務<strong>{taskConfirm.iconSnapshot} {taskConfirm.titleSnapshot}</strong></p><p>獎勵<strong>＋{taskConfirm.rewardStarsSnapshot} ⭐</strong></p><p>記錄對象<strong>{child.name}</strong></p>{taskConfirm.date===addCalendarDays(todayKey,-1)?<><p>紀錄日期<strong>{taskConfirm.date.replaceAll("-","/")}</strong></p><p>完成後<strong>將計入昨天的星星、完成率與連續達標</strong></p></>:<p>生效方式<strong>{taskSettingsForChild(data.dailyTaskSettings,cid).completionMode==="approval"?"送出後等待家長確認":"完成後立即加星"}</strong></p>}</div><div className="record-actions"><button className="save" disabled={Boolean(taskBusy)} onClick={()=>{const target=taskConfirm,isBackfill=target.date===addCalendarDays(todayKey,-1);setTaskConfirm(null);void runTaskAction(target,isBackfill?"backfill":"complete")}}>{taskConfirm.date===addCalendarDays(todayKey,-1)?"確認補登":"確認完成"}</button><button type="button" className="cancel-action" onClick={()=>setTaskConfirm(null)}>取消</button></div></section></div>}{crop&&<CropModal target={crop} onCancel={cancelCrop} onError={cropError} onConfirm={saveCrop}/>} {login && <div className="modal-back"><form className="modal parent-login-modal" role="dialog" aria-modal="true" aria-label="進入家長模式" onSubmit={e=>{e.preventDefault();void verify()}}>
        <button type="button" className="close" aria-label="關閉家長登入" disabled={checking} onClick={()=>{setPassword("");setLogin(false)}}>×</button>
        <h2>{passwordSet?"輸入家長密碼":"開始設定家庭"}</h2>
        {passwordSet&&<SecretField label="家長密碼" name="parent-login-password" value={password} onChange={setPassword} autoComplete="current-password" initialFocus disabled={checking}/>}
        <button type="submit" className="save" disabled={checking}>{checking?"驗證中…":"進入家長模式"}</button>
        {passwordSet&&<button type="button" className="forgot-password-link" disabled={checking} onClick={()=>{setPassword("");setLogin(false);setForgotPassword(true)}}>忘記密碼？</button>}
    </form></div>}{forgotPassword&&<ForgotPasswordModal security={securityInfo} onClose={()=>setForgotPassword(false)} onMessage={say} onPayload={(payload)=>{applyServerPayload(payload,{replaceSettings:true,establishBaseline:true});setPassword("");setLogin(true)}}/>}{pendingSettingsIntent&&<UnsavedSettingsModal returnFocus={intentTriggerRef.current} onContinue={continueEditing} onDiscard={discardAndContinue}/>} {(journalBusy||taskBusy||toast)&&<div className="toast" role="status" aria-live="polite">{journalBusy||taskBusy?"處理中…":toast}</div>}</main>;
    async function runTaskAction(taskRecord:DailyTaskRecord,operation:"complete"|"backfill"|"backfill_current_definition"|"approve"|"reject"|"skip"|"restore"|"undo"){
        if(taskBusy||journalLock.current||refreshPromiseRef.current)return;journalLock.current=true;setTaskBusy(taskRecord.id);
        try{
            const childAction=role==="孩子"&&operation==="complete",backfillAction=role==="家長"&&(operation==="backfill"||operation==="backfill_current_definition"),payload=childAction?{action:"child_daily_task_complete",recordId:taskRecord.id,childId:cid}:operation==="backfill_current_definition"?{action:"parent_daily_task_backfill_current_definition",definitionId:taskRecord.definitionId,childId:cid,password}:backfillAction?{action:"parent_daily_task_backfill",recordId:taskRecord.id,childId:cid,password}:{action:"parent_daily_task_action",recordId:taskRecord.id,operation,password},response=await authenticatedFetch("/api/state",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)}),result=await response.json();
            if(!response.ok)throw new Error(result.error||"任務更新失敗");
            applyServerPayload(result);
            setTaskSyncError(false);
            const updated=(result.state as State|undefined)?.dailyTaskRecords?.find(item=>item.id===taskRecord.id);
            if(childAction) say(updated?.status==="pending_approval"?"已送出，等待家長確認":"任務完成，星星已加入！");
            else if(backfillAction)say(`✅ 已${operation==="backfill_current_definition"?"依目前設定":""}補登昨天任務｜${taskRecord.titleSnapshot}｜＋${taskRecord.rewardStarsSnapshot} ⭐｜已記錄於 ${taskRecord.date.replaceAll("-","/")}`);
            else say(operation==="skip"?`已標記${taskRecord.date===addCalendarDays(todayKey,-1)?"昨天":"今日"}不適用`:operation==="restore"?"已恢復為待完成":operation==="undo"?"已撤銷完成並修正星星":operation==="reject"?"已退回給孩子":"任務已完成");
        }catch(error){setTaskSyncError(!await reloadState());say(error instanceof Error?error.message:"任務更新失敗")}finally{journalLock.current=false;setTaskBusy("")}
    }
    function showTaskEditor(taskId:string){
        setSettingsTab("dailyTasks");
        setEditor({key:"task-"+taskId});
        window.history.replaceState(window.history.state,"",`${window.location.pathname}${window.location.search}#dailyTasks`);
        window.setTimeout(()=>revealEditor("task-"+taskId),80);
    }
    function adjustTaskFromAnalytics(taskId:string){
        showTaskEditor(taskId);
        goTab("家庭設定");
    }
    async function runHabitAction(taskId:string,operation:"graduate"|"reactivate"){
        if(taskBusy||journalLock.current||refreshPromiseRef.current)return false;
        journalLock.current=true;
        setTaskBusy(`habit-${taskId}`);
        try{
            const response=await authenticatedFetch("/api/state",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"parent_daily_task_habit_action",definitionId:taskId,operation,password})}),result=await response.json();
            if(!response.ok)throw new Error(result.error||"習慣狀態更新失敗");
            applyServerPayload(result,{replaceSettings:true,establishBaseline:true});
            say(operation==="graduate"?"🎓 已標記為養成習慣，之後不再每日排定":"已重新啟用，將從今天開始排定任務");
            return true;
        }catch(error){say(error instanceof Error?error.message:"習慣狀態更新失敗");return false}finally{journalLock.current=false;setTaskBusy("")}
    }
    async function syncDailyTasks(showFeedback=false){
        if(taskBusy||journalLock.current||syncLock.current)return false;
        syncLock.current=true;
        if(showFeedback)setTaskBusy("sync");
        try{
            const ok=await reloadState(!showFeedback);
            setTaskSyncError(!ok);
            if(showFeedback)say(ok?"今日任務已重新同步":"同步失敗，請檢查網路後再試");
            return ok;
        }finally{
            syncLock.current=false;
            if(showFeedback)setTaskBusy("");
        }
    }
    function TaskChallenge(){
        const isYesterday=taskDateView==="yesterday",selectedDate=isYesterday?addCalendarDays(todayKey,-1):todayKey,settings=taskSettingsForChild(data.dailyTaskSettings,cid),childRecords=data.dailyTaskRecords.filter(item=>item.childId===cid),day=dailyTaskDayView(data.dailyTaskRecords,data.dailyTasks,cid,selectedDate,data.dailyTaskSortMode),selectedRecords=day.records,progress=day.progress,pending=day.pending,finished=day.finished,currentBackfillCandidates=isYesterday?currentDefinitionBackfillCandidates(data.dailyTasks,data.dailyTaskRecords,cid,selectedDate,data.dailyTaskSortMode):[],selectedGoalSettings=taskGoalSettingsForRecords(selectedRecords,settings),weekly=weeklyTaskProgress(childRecords,todayKey),goal=goalResult(progress,selectedGoalSettings),streak=calculateTaskStreak(childRecords,settings,todayKey),completedEntries=data.entries.filter(entry=>entry.childId===cid&&(entry.status??"completed")==="completed"&&entryDateKey(entry)===selectedDate),fixedStars=completedEntries.filter(entry=>entry.type==="star"&&entry.sourceType==="daily_task").reduce((sum,entry)=>sum+entry.amount,0),otherStars=completedEntries.filter(entry=>entry.type==="star"&&entry.sourceType!=="daily_task").reduce((sum,entry)=>sum+entry.amount,0),deductStars=completedEntries.filter(entry=>entry.type==="deduct").reduce((sum,entry)=>sum+entry.amount,0),net=fixedStars+otherStars-deductStars,approvalBacklog=childRecords.filter(item=>item.status==="pending_approval"&&item.date<todayKey&&item.date!==selectedDate).sort((a,b)=>a.date.localeCompare(b.date)),hasDefinitions=data.dailyTasks.some(task=>task.applicableChildIds.includes(cid)),remaining=Math.max(0,goal.required-progress.completed),dayLabel=isYesterday?"昨天":"今天";
        const renderTaskCard=(item:DailyTaskRecord)=>{
            const busy=taskBusy===item.id,locked=Boolean(taskBusy),backfilled=Boolean(item.backfilledAt),fromCurrentDefinition=item.backfillSource==="current_definition",currentDefinitionCandidate=fromCurrentDefinition&&item.isVirtualBackfillCandidate===true,statusText=item.status==="completed"?"已完成":item.status==="skipped"?`${isYesterday?"昨天":"今日"}不適用`:item.status==="pending_approval"?"等待家長確認":"尚未完成";
            return <article key={item.id} className={`task-card task-${item.status}${backfilled?" task-backfilled":""}${fromCurrentDefinition?" task-current-definition":""}`} aria-busy={busy}><div className="task-card-copy"><span className="task-card-icon" aria-hidden="true">{item.status==="completed"?"✅":item.status==="skipped"?"⏭️":item.iconSnapshot}</span><div><h3>{item.titleSnapshot}{fromCurrentDefinition&&<span className="task-current-definition-badge">依目前設定補登</span>}</h3><p>{item.status==="completed"?`已獲得 ${item.rewardStarsSnapshot} ⭐`:`完成可得 ${item.rewardStarsSnapshot} ⭐`}</p><small>{item.date!==todayKey&&`${formatTaipeiDate(item.date)}・`}{statusText}{backfilled&&<span className="task-backfilled-badge">補登</span>}{item.completedAt&&`・完成時間 ${formatTaipeiTime(item.completedAt)}`}{item.requestedAt&&item.status==="pending_approval"&&`・送出時間 ${formatTaipeiTime(item.requestedAt)}`}</small></div></div><div className="task-card-actions">
                {role==="孩子"&&!isYesterday&&item.status==="pending"&&canOperateSelectedChild&&<button className="task-primary" disabled={locked} onClick={()=>setTaskConfirm(item)}>{busy?"送出中…":"完成任務"}</button>}
                {role==="孩子"&&!isYesterday&&item.status==="pending"&&!canOperateSelectedChild&&<button disabled>僅可查看</button>}
                {role==="孩子"&&isYesterday&&(item.status==="pending"||item.status==="pending_approval")&&<button disabled>請家長協助補登</button>}
                {role==="孩子"&&!isYesterday&&item.status==="pending_approval"&&<button disabled>⏳ 等待家長確認</button>}
                {role==="家長"&&isYesterday&&currentDefinitionCandidate&&<button className="task-primary" disabled={locked} onClick={()=>setCurrentDefinitionConfirm(item)}>{busy?"補登中…":"補登完成"}</button>}
                {role==="家長"&&isYesterday&&!currentDefinitionCandidate&&(item.status==="pending"||item.status==="pending_approval")&&<><button className="task-primary" disabled={locked} onClick={()=>setTaskConfirm(item)}>{busy?"補登中…":"補登完成"}</button>{item.status==="pending_approval"&&<button disabled={locked} onClick={()=>runTaskAction(item,"reject")}>退回</button>}<button disabled={locked} onClick={()=>runTaskAction(item,"skip")}>昨天不適用</button></>}
                {role==="家長"&&!isYesterday&&item.status==="pending"&&<><button className="task-primary" disabled={locked} onClick={()=>runTaskAction(item,"complete")}>標記完成</button><button disabled={locked} onClick={()=>runTaskAction(item,"skip")}>今日不適用</button></>}
                {role==="家長"&&!isYesterday&&item.status==="pending_approval"&&<><button className="task-primary" disabled={locked} onClick={()=>runTaskAction(item,"approve")}>確認完成</button><button disabled={locked} onClick={()=>runTaskAction(item,"reject")}>退回</button><button disabled={locked} onClick={()=>runTaskAction(item,"skip")}>今日不適用</button></>}
                {role==="家長"&&item.status==="completed"&&<button className="task-undo" disabled={locked} onClick={()=>confirm(`確定撤銷「${item.titleSnapshot}」？星星也會同步扣回。`)&&runTaskAction(item,"undo")}>撤銷完成</button>}
                {role==="家長"&&item.status==="skipped"&&<button disabled={locked} onClick={()=>runTaskAction(item,"restore")}>恢復為待完成</button>}
            </div>{isYesterday&&item.status==="pending"&&role==="家長"&&<small className="task-backfill-date-note">星星將記錄於 {selectedDate.replaceAll("-","/")}</small>}</article>;
        };
        const progressMessage=!selectedRecords.length?`${dayLabel}沒有安排每日任務`:!progress.total?`${dayLabel}任務皆標記為不適用`:`${progress.completed} / ${progress.total} 項完成`;
        return <div key={selectedDate} className={`task-challenge task-date-view${isYesterday?" is-yesterday":" is-today"}`}>
            <section className="task-challenge-head">
                <div className="task-date-heading">{!isYesterday&&<button type="button" className="task-date-arrow task-date-previous" aria-label="查看昨天任務" onClick={()=>{setTaskConfirm(null);setTaskDateView("yesterday")}}>‹</button>}<div className="task-challenge-title"><p className="eyebrow">DAILY MISSION</p><h2>{isYesterday?"📝":"🎯"} {child.name} 的{dayLabel}任務</h2><p>{formatTaipeiDate(selectedDate)}</p></div>{isYesterday&&<button type="button" className="task-date-arrow task-date-next" aria-label="返回今天任務" onClick={()=>{setTaskConfirm(null);setTaskDateView("today")}}>›</button>}</div>
                {isYesterday&&<div className="task-backfill-banner" role="note"><strong>📝 昨天任務補登模式</strong><span>目前正在查看昨天的任務。完成後，星星與任務狀態會記錄在 {selectedDate.replaceAll("-","/")}。</span></div>}
                {isYesterday&&role==="孩子"&&pending.length>0&&<div className="task-child-backfill-note">昨天尚有未處理任務，請家長協助補登。</div>}
                <div className="task-summary-progress"><div className="task-summary-progress-copy"><div><span>{dayLabel}進度</span><strong>{progressMessage}</strong></div>{progress.percentage!==null&&<b>{progress.percentage}%</b>}</div>{progress.percentage!==null&&<div className="task-progress-track" role="progressbar" aria-label={`${child.name} 的${dayLabel}任務完成率`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percentage}><i style={{width:`${progress.percentage}%`}}/></div>}{!selectedRecords.length&&<small>{isYesterday&&currentBackfillCandidates.length?"昨天原本沒有排定任務；下方另有依目前設定可補登的任務。":hasDefinitions?`${dayLabel}沒有符合星期排程的啟用任務，不影響連續達標。`:"請家長到「家庭設定 → 每日任務設定」新增固定任務。"}</small>}</div>
                {taskSyncError&&<div className="task-sync-error" role="status"><span>{dayLabel}任務尚未同步，請檢查網路。</span><button type="button" disabled={Boolean(taskBusy)} onClick={()=>void syncDailyTasks(true)}>{taskBusy==="sync"?"同步中…":"重新同步"}</button></div>}
            </section>
            <div className="task-stat-grid"><article><span>✨ {dayLabel}獲得</span><strong className={net<0?"summary-deduct":""}>{net>0?"＋":""}{net} ⭐</strong><small>固定任務 ＋{fixedStars}・其他獎勵 ＋{otherStars}・扣星 −{deductStars}</small></article><article><span>🔥 連續達標</span><strong>{streak} 天</strong><small>{!selectedRecords.length?`${dayLabel}沒有安排任務，不影響連續紀錄`:!progress.total?`${dayLabel}的任務皆不適用，不影響連續紀錄`:goal.met?`${dayLabel}已達標，目前連續 ${streak} 天！`:`再完成 ${remaining} 項即可達標`}</small></article><article><span>📈 本週完成率</span><strong>{weekly.percentage===null?"—":`${weekly.percentage}%`}</strong><small>{weekly.total?`${weekly.completed} / ${weekly.total} 項（週一至今天）`:"本週尚無有效任務"}</small><div className="task-mini-progress"><i style={{width:`${weekly.percentage??0}%`}}/></div></article></div>
            {!isYesterday&&approvalBacklog.length>0&&<section><Title text="待家長確認（含過往）"/><div className="task-card-grid">{approvalBacklog.map(renderTaskCard)}</div></section>}
            {isYesterday?<>
                <section><Title text="昨天原本任務"/>{selectedRecords.length?(pending.length?<div className="task-card-grid">{pending.map(renderTaskCard)}</div>:<p className="empty">昨天原本任務都已處理完成。</p>):<p className="empty">昨天原本沒有排定任務。</p>}</section>
                {currentBackfillCandidates.length>0&&<section className="task-current-definition-section"><Title text="可補登任務"/><p>以下任務依目前最新設定符合昨天日期，但不是昨天原本的任務快照。</p><div className="task-card-grid">{currentBackfillCandidates.map(renderTaskCard)}</div></section>}
                {selectedRecords.length>0&&<section><Title text="昨天已完成／不適用"/>{finished.length?<div className="task-card-grid">{finished.map(renderTaskCard)}</div>:<p className="empty">完成任務後會顯示在這裡</p>}</section>}
            </>:!selectedRecords.length?<section className="task-empty"><div>🎯</div><h2>{hasDefinitions?"今天沒有安排每日任務":"尚未建立每日任務"}</h2><p>{hasDefinitions?`${formatTaipeiDate(selectedDate)} 沒有符合排程的任務。`:"請家長到「家庭設定 → 每日任務設定」新增固定任務。"}</p>{!hasDefinitions&&role==="家長"&&<button className="primary" onClick={()=>goTab("家庭設定")}>前往新增每日任務</button>}</section>:<><section><Title text="今天待完成"/>{pending.length?<div className="task-card-grid">{pending.map(renderTaskCard)}</div>:<p className="empty">今天的待辦任務都處理完成了！</p>}</section><section><Title text="今天已完成／不適用"/>{finished.length?<div className="task-card-grid">{finished.map(renderTaskCard)}</div>:<p className="empty">完成任務後會顯示在這裡</p>}</section></>}
            {currentDefinitionConfirm&&<div className="modal-back"><section className="modal quick-confirm-modal"><button className="close" aria-label="關閉補登確認" onClick={()=>setCurrentDefinitionConfirm(null)}>×</button><h2>補登昨天任務？</h2><p className="task-current-definition-warning">此任務並非昨天原本排定，是依目前最新設定補登到昨天。</p><div className="confirm-box"><p>任務<strong>{currentDefinitionConfirm.iconSnapshot} {currentDefinitionConfirm.titleSnapshot}</strong></p><p>獎勵<strong>＋{currentDefinitionConfirm.rewardStarsSnapshot} ⭐</strong></p><p>記錄對象<strong>{child.name}</strong></p><p>紀錄日期<strong>{currentDefinitionConfirm.date.replaceAll("-","/")}</strong></p></div><div className="record-actions"><button className="save" disabled={Boolean(taskBusy)} onClick={()=>{const target=currentDefinitionConfirm;setCurrentDefinitionConfirm(null);void runTaskAction(target,"backfill_current_definition")}}>確認補登</button><button type="button" className="cancel-action" onClick={()=>setCurrentDefinitionConfirm(null)}>取消</button></div></section></div>}
        </div>;
    }
    function quick(t: Template) { const count=Math.max(1,Math.abs(Math.floor(Number(t.amount)||1))),amount = t.type === "deduct" ? -count : count,sourceType:Entry["sourceType"]=t.type==="deduct"?"quick_deduct":t.type==="special"?"special_reward":"quick_add"; return addEntry(t.title, amount, t.type,undefined,sourceType); }
    function QuickConfirmModal(){const t=quickConfirm!,count=positiveInt(t.amount),typeName=t.type==="star"?"加星":t.type==="deduct"?"扣星":"特殊獎勵",amount=t.type==="special"?`${count} 個`:`${t.type==="deduct"?"−":"＋"}${count} 顆`;return <div className="modal-back"><section className="modal quick-confirm-modal"><button className="close" aria-label="關閉快速紀錄" disabled={busy} onClick={()=>setQuickConfirm(null)}>×</button><h2>確認新增紀錄</h2><div className="confirm-box"><p>項目<strong>{t.title}</strong></p><p>類型<strong className={t.type==="deduct"?"summary-deduct":""}>{typeName}</strong></p><p>數量<strong>{amount}</strong></p><p>記錄對象<strong>{child.name}</strong></p></div><p className="confirmation-note">{role==="孩子"?"確認送出後，會等待家長確認才正式計入。":"確認後會立即加入星星紀錄。"}</p><div className="record-actions"><button className="save" disabled={busy} onClick={async()=>{if(await quick(t))setQuickConfirm(null)}}>{busy?"處理中…":"確認新增"}</button><button type="button" className="cancel-action" disabled={busy} onClick={()=>setQuickConfirm(null)}>取消</button></div></section></div>}
    function openQuickIndicatorSettings(){setSettingsTab("quickActions");window.history.replaceState(window.history.state,"",`${window.location.pathname}${window.location.search}#quickActions`);goTab("家庭設定")}
    function QuickTemplateHomeCard(){
        const renderGroup=(type:QuickTemplateType,title:string,empty:string)=>{const items=quickTemplatesByType[type];return <section className={`home-template-group home-template-${type}`} key={type}><h3>{title}</h3>{items.length?<div className="home-template-buttons">{items.map(template=><button type="button" key={template.id} className={type==="deduct"?"deduct-pick":type==="special"?"special-pick":undefined} onClick={()=>setQuickConfirm(template)}><span aria-hidden="true">{type==="star"?"＋":type==="deduct"?"−":"🎉"}{positiveInt(template.amount)}</span><span>{template.title}</span></button>)}</div>:<div className="home-template-empty"><span>{empty}</span>{role==="家長"&&<button type="button" onClick={openQuickIndicatorSettings}>前往設定</button>}</div>}</section>};
        return <article className="week-card"><p>快速選取指標</p><div className="home-template-groups">{renderGroup("star","⭐ 快速加星","尚未設定快速加星指標。")}{renderGroup("deduct","➖ 快速扣星","尚未設定快速扣星指標。")}{quickTemplatesByType.special.length>0&&renderGroup("special","🎁 快速特殊獎勵","尚未設定特殊獎勵。")}</div></article>;
    }

    async function addEntry(title: string, amount: number, type: Entry["type"], selectedOccurredAt?:string,sourceType:Entry["sourceType"]="manual") {
        const count=positiveInt(amount),pending=role==="孩子",createdAt=new Date().toISOString(),occurredAt=role==="家長"?(selectedOccurredAt||createdAt):undefined;
        if(occurredAt&&Date.parse(occurredAt)>Date.now()){say("紀錄時間不可晚於現在");return false}
        const retryKey=JSON.stringify([pending,cid,type,title.trim(),count,selectedOccurredAt,sourceType]);
        const e:Entry={id:retryId(retryKey),childId:cid,title:title.trim(),amount:count,type,date:formatTaipeiOccurrence(occurredAt||createdAt),...(selectedOccurredAt&&occurredAt?{occurredAt}:{}),createdAt,status:pending?"pending":"completed",...(pending?{}:{sourceType:type==="special"?"special_reward":sourceType})};
        return sendOperation(pending?{action:"child_entry",record:e}:{action:"add_entry",record:e,password},pending?"已送出，等待家長確認":`${child.name} · ${e.title} 已記錄`,retryKey);
    }
    async function uploadImage(f:File,kind:"avatar"|"reward"){
        if(f.type!=="image/webp"||!f.name.toLowerCase().endsWith(".webp")){say("圖片尚未完成 WebP 安全處理");return null}
        if(f.size>500*1024){say("壓縮後圖片必須小於 500 KB");return null}
        say("圖片上傳中…");
        try{
            const fd=new FormData();fd.append("file",f);fd.append("kind",kind);
            const res=await authenticatedFetch("/api/media",{method:"POST",body:fd});
            const x=await res.json().catch(()=>({}));
            if(!res.ok||typeof x.url!=="string"){say(x.error||"圖片上傳失敗");return null}
            return x.url as string;
        }catch{say("圖片上傳失敗，請檢查網路後再試");return null}
    }
    async function rewardFileHash(file:File){try{const bytes=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());return Array.from(new Uint8Array(bytes)).map(value=>value.toString(16).padStart(2,"0")).join("")}catch{return undefined}}
    async function uploadReward(file:File,id:string){const fingerprint=await rewardFileHash(file),reused=fingerprint?data.rewardIconLibrary.find(asset=>asset.hash===fingerprint):undefined,url=reused?.image||await uploadImage(file,"reward");if(!url)return;editSettings(current=>{const reward=current.rewards.find(item=>item.id===id);if(!reward)return current;const identity=rewardImageIdentity(url),prunedLibrary=rewardImageIdentity(reward.image||"")===identity?current.rewardIconLibrary:rewardLibraryAfterReplacement(current,id,reward.image),exists=prunedLibrary.find(asset=>rewardImageIdentity(asset.image)===identity),asset=exists||{id:crypto.randomUUID(),name:reward.name.trim()?`${reward.name.trim()}圖片`:`自訂圖片 ${String(prunedLibrary.length+1).padStart(2,"0")}`,image:url,...(fingerprint?{hash:fingerprint}:{}),createdAt:new Date().toISOString()},library=exists?prunedLibrary:[...prunedLibrary,asset];return{...current,rewardIconLibrary:library,rewards:current.rewards.map(item=>item.id===id?{...item,image:url}:item)}});say(reused?"已套用圖示庫中的相同圖片，請按儲存":"圖片已加入「我的圖片」，請按儲存")}
    async function startCrop(file:File,kind:CropTarget["kind"],targetId:string){if(imageUploading)return say("已有圖片正在上傳，請稍候");setImageUploading(true);say("正在校正方向並移除圖片中繼資料…");try{const prepared=await prepareImageForCrop(file);setCrop({file:prepared,kind,targetId,url:URL.createObjectURL(prepared)})}catch(error){say(error instanceof Error?error.message:"這張圖片無法安全處理，請更換圖片")}finally{setImageUploading(false)}}
    function cancelCrop(){if(crop)URL.revokeObjectURL(crop.url);setCrop(null)}
    function cropError(){cancelCrop();say("這張圖片無法讀取，請改用 JPG、PNG 或 WebP")}
    async function saveCrop(file:File){const target=crop;if(!target)return;URL.revokeObjectURL(target.url);setCrop(null);setImageUploading(true);try{if(target.kind==="reward"){await uploadReward(file,target.targetId);return}const url=await uploadImage(file,"avatar");if(!url)return;editSettings(current=>({...current,children:current.children.map(item=>item.id===target.targetId?{...item,avatar:url}:item)}));say("大頭照已套用，請按儲存")}finally{setImageUploading(false)}}
    function chooseBuiltinRewardIcon(id:string,icon:string){editSettings(current=>{const reward=current.rewards.find(item=>item.id===id);return{...current,rewardIconLibrary:rewardLibraryAfterReplacement(current,id,reward?.image),rewards:current.rewards.map(item=>item.id===id?{...item,icon,image:undefined}:item)}})}
    function chooseUploadedRewardIcon(id:string,image:string){editSettings(current=>{const reward=current.rewards.find(item=>item.id===id),same=rewardImageIdentity(reward?.image||"")===rewardImageIdentity(image);return{...current,rewardIconLibrary:same?current.rewardIconLibrary:rewardLibraryAfterReplacement(current,id,reward?.image),rewards:current.rewards.map(item=>item.id===id?{...item,image}:item)}})}
    function renderRewardIconPicker(reward:Reward){
        const uploadId=`reward-upload-${reward.id}`,selectedAsset=data.rewardIconLibrary.find(asset=>rewardImageIdentity(asset.image)===rewardImageIdentity(reward.image||"")),builtin=BUILTIN_REWARD_ICONS.find(item=>item.value===reward.icon),icons=builtin||!reward.icon?BUILTIN_REWARD_ICONS:[{value:reward.icon,name:"原有圖示"},...BUILTIN_REWARD_ICONS];
        return <div className="reward-media-control"><div className={`reward-current-preview${reward.image?" has-image":""}`}>{reward.image?<img src={reward.image} alt={`${reward.name}目前圖片`}/>:<span aria-label={builtin?.name||"目前圖示"}>{reward.icon||"🎁"}</span>}</div><div className="reward-media-actions"><details className="reward-icon-picker"><summary aria-label={`選擇「${reward.name}」的圖示`}><span className="picker-current">{reward.image?<img src={reward.image} alt=""/>:<b>{reward.icon||"🎁"}</b>}<span>{reward.image?(selectedAsset?.name||"我的圖片"):(builtin?.name||"原有圖示")}</span></span><span className="picker-prompt">選擇圖示⌄</span></summary><div className="reward-icon-menu"><h4>內建圖示</h4><div className="builtin-icon-options">{icons.map(item=><button type="button" key={item.value} aria-pressed={!reward.image&&reward.icon===item.value} onClick={event=>{chooseBuiltinRewardIcon(reward.id,item.value);event.currentTarget.closest("details")?.removeAttribute("open")}}><span className="builtin-option-icon" aria-hidden="true">{item.value}</span><span>{item.name}</span></button>)}</div><h4>我的圖片</h4>{data.rewardIconLibrary.length?<div className="uploaded-icon-options">{data.rewardIconLibrary.map(asset=><button type="button" key={asset.id} aria-pressed={rewardImageIdentity(reward.image||"")===rewardImageIdentity(asset.image)} onClick={event=>{chooseUploadedRewardIcon(reward.id,asset.image);event.currentTarget.closest("details")?.removeAttribute("open")}}><img src={asset.image} alt=""/><span>{asset.name}</span></button>)}</div>:<p className="icon-library-empty">上傳圖片後，會自動保存在這裡供所有獎品使用。</p>}</div></details><label className="reward-upload-action" htmlFor={uploadId}>＋ 上傳圖片</label><input id={uploadId} className="file-input" type="file" accept="image/*" onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value="";if(file)startCrop(file,"reward",reward.id)}}/></div></div>;
    }
    function removeEntry(e:Entry){
        if(e.sourceType==="daily_task")return say("每日任務紀錄請到「任務挑戰」撤銷，星星會同步修正");
        return sendOperation({action:"remove_entry",password,record:{id:e.id,childId:e.childId},expectedRevision:revisionRef.current},"已刪除紀錄");
    }
    function approveEntry(entry: Entry) {
        return sendOperation({
            action: "approve_pending",
            items: [{kind: "entry", id: entry.id, childId: entry.childId}],
            password,
            expectedRevision: revisionRef.current,
        }, "已確認這筆紀錄");
    }
    async function confirmRedemption(red:Redeem){
        if(journalLock.current||red.status!=="pending")return;
        const cost=red.source==="special"?"扣庫存 1 個":"扣 "+redemptionStarCost(red)+" 顆星";
        if(!window.confirm(`${red.quick?"快速兌換申請\n":""}確認已交給 ${child.name}「${red.reward}」？\n${cost}`))return;
        setRedemptionBusy(red.id);
        try{await sendOperation({action:"confirm_redemption",recordId:red.id,childId:red.childId,password},"兌換已確認")}
        finally{setRedemptionBusy("")}
    }
    async function cancelRedemption(red:Redeem){
        if(journalLock.current||red.status!=="pending")return;
        const actionLabel=role==="家長"?"刪除":"取消";
        if(!window.confirm(`確定${actionLabel} ${child.name}「${red.reward}」的兌換申請？\n這筆申請尚未扣除星星。`))return;
        setRedemptionBusy(red.id);
        try{await sendOperation({action:"cancel_redemption",recordId:red.id,childId:red.childId},role==="家長"?"已刪除兌換申請":"已取消兌換申請")}
        finally{setRedemptionBusy("")}
    }
    function addOfficialTasks(configs:OfficialTaskAddConfig[]){
        const instant=new Date().toISOString(),customStart=Math.max(-1,...data.dailyTasks.map(task=>task.customOrder??task.sortOrder))+1;
        const additions:DailyTaskDefinition[]=configs.map(({task,title,weekdays,applicableChildIds,enabled},index)=>({id:crypto.randomUUID(),title,icon:task.icon,rewardStars:task.suggestedStars,weekdays,applicableChildIds,enabled,sourceType:"official",sourceOfficialTaskId:task.id,timeSlot:task.timeSlot,sortOrder:TIME_SLOT_META[task.timeSlot].order*1000+task.sortOrder,customOrder:customStart+index,createdAt:instant,updatedAt:instant,scheduleStart:todayKey}));
        editSettings(current=>({...current,dailyTasks:[...current.dailyTasks,...additions]}));say(`已加入 ${additions.length} 項家庭每日任務，記得儲存設定`);
    }
    function loadMore(total:number){
        if(historySize>=total)return null;
        return <button className="journal-more" onClick={()=>setHistorySize(value=>value+30)}>再顯示 {Math.min(total-historySize,30)} 筆 · 已顯示 {historySize}／{total}</button>;
    }
    function Entries() {
        const rows=entryRows.slice(0,tab==="首頁"?10:historySize);
        return <div className="entries">{rows.map(entry=>{
            const created=entry.createdAt?Date.parse(entry.createdAt):Number.NaN,occurred=entry.occurredAt?Date.parse(entry.occurredAt):Number.NaN,backfilled=Number.isFinite(created)&&Number.isFinite(occurred)&&created-occurred>60_000;
            return <article key={entry.id} className={entry.status==="revoked"?"entry-revoked":""}><div className="entry-icon">{entry.sourceType==="daily_task"?"📋":entry.type === "special" ? "🎉" : entry.type === "star" ? "✨" : "📝"}</div><div className="entry-copy"><h3>{entry.title}{entry.type==="special"&&` × ${entry.amount}`}</h3><small>{entry.date} · {entry.status==="pending"?"等待家長確認":entry.status==="revoked"?"已撤銷":"已完成"}{backfilled&&<span className="backfilled-badge" title={`發生時間：${formatTaipeiOccurrence(entry.occurredAt!)}\n補登時間：${formatTaipeiOccurrence(entry.createdAt!)}`}>補登</span>}</small></div><strong className={entry.type === "deduct" ? "red" : ""}>{entry.status==="revoked"?"已撤銷":entry.type === "special" ? "特殊獎勵" : `${entry.type === "star" ? "+" : "−"}${entry.amount} ★`}</strong>{role === "家長"&&entry.status==="pending"&&<button className="primary" disabled={busy} onClick={()=>confirm(`確認 ${child.name}「${entry.title}」${entry.type==="deduct"?"−":"＋"}${entry.amount}${entry.type==="special"?" 個":" ★"}？`)&&approveEntry(entry)}>確認</button>}{role === "家長"&&entry.sourceType!=="daily_task"&&entry.status!=="revoked"&&<details className="entry-tools"><summary aria-label={entry.title+" 的更多操作"}>•••</summary><button className="delete" disabled={busy} onClick={()=>confirm(`確定刪除 ${child.name} 的「${entry.title}」？`)&&removeEntry(entry)}>刪除</button></details>}</article>;
        })}{!rows.length && <p className="empty">尚無紀錄</p>}</div>;
    }
    async function submitQuickRedemption(name:string,cost:number,reportError:(message:string)=>void){
        if(!canOperateSelectedChild || quickChildId!==child.id || busy)return;
        const pending=role==="孩子";
        const key=JSON.stringify(["quick-redemption",child.id,name,cost,pending]);
        const record={id:retryId(key),childId:child.id,quick:true,reward:name,cost,source:"star",status:pending?"pending":"completed"};
        const ok=await sendOperation(pending?{action:"child_redemption",record}:{action:"redeem_now",record,password},
            pending?"已送出，等待家長確認":"已完成快速兌換",key,reportError);
        if(ok){setQuickChildId("");setHistorySize(30);setTab("兌換紀錄")}
    }
    function RedeemModal() {
        const r=redeem!,special=r.source==="special",cost=special?0:r.cost,remain=childBalance.total-cost,pending=role==="孩子";
        async function submit(){
            const key=JSON.stringify(["redeem",cid,r.id,cost,pending]);
            const red={id:retryId(key),childId:cid,rewardId:r.id,reward:r.name,cost,date:now(),status:pending?"pending":"completed",source:special?"special":"star"};
            const ok=await sendOperation(pending?{action:"child_redemption",record:red}:{action:"redeem_now",record:red,password},pending?"已送出，等待家長確認":"已完成兌換",key);
            if(ok){setRedeem(null);setHistorySize(30);setTab("兌換紀錄")}
        }
        return <div className="modal-back"><section className="modal" role="dialog" aria-modal="true" aria-label="兌換確認">
            <button className="close" aria-label="關閉兌換" disabled={busy} onClick={()=>setRedeem(null)}>×</button>
            <h2>{pending?"提出兌換申請":"確認兌換"} {r.icon}</h2>
            <div className="confirm-box"><p>孩子<strong>{child.name}</strong></p><p>兌換項目<strong>{r.name}</strong></p>
                <p>本次使用<strong>{special?"庫存 1 個":cost+" 顆"}</strong></p>
                <p>確認後剩餘<strong>{special?Math.max(0,r.stock-1)+" 個":remain+" 顆"}</strong></p>
            </div>
            <button className="save" disabled={busy||(!special&&remain<0)} onClick={()=>void submit()}>{busy?"處理中…":pending?"送出，等待家長確認":"確認已出貨"}</button>
        </section></div>;
    }
    function SettingsContent() {
        const c=child,allTasks=[...data.dailyTasks].sort((a,b)=>compareDailyTaskDefinitions(a,b,data.dailyTaskSortMode)),tasks=allTasks.filter(task=>task.habitStatus!=="graduated"),graduatedTasks=buildGraduatedHabitMetrics({childId:cid,todayKey,definitions:data.dailyTasks,records:data.dailyTaskRecords}),taskSettings=taskSettingsForChild(data.dailyTaskSettings,cid);
        const updateTask=(id:string,patch:Partial<DailyTaskDefinition>)=>editSettings(current=>({...current,dailyTasks:current.dailyTasks.map(task=>task.id===id?{...task,...patch}:task)}));
        const updateTaskSettings=(patch:Partial<DailyTaskSettings>)=>editSettings(current=>({...current,dailyTaskSettings:{...current.dailyTaskSettings,[cid]:{...taskSettingsForChild(current.dailyTaskSettings,cid),...patch}}}));
        const addTask=()=>{const instant=new Date().toISOString(),nextOrder=Math.max(-1,...data.dailyTasks.map(item=>item.customOrder??item.sortOrder))+1,task:DailyTaskDefinition={id:crypto.randomUUID(),applicableChildIds:[cid],title:"新每日任務",icon:"⭐",rewardStars:1,weekdays:[1,2,3,4,5,6,7],enabled:true,sourceType:"custom",timeSlot:"anytime",sortOrder:tasks.length,customOrder:nextOrder,createdAt:instant,updatedAt:instant,scheduleStart:todayKey};editSettings(current=>({...current,dailyTasks:[...current.dailyTasks,task]}));toggleEditor("task-"+task.id,undefined,true)};
        const moveTask=(taskId:string,direction:-1|1)=>{const index=tasks.findIndex(task=>task.id===taskId),target=index+direction;if(index<0||target<0||target>=tasks.length)return;const left=tasks[index],right=tasks[target],leftOrder=left.customOrder??index,rightOrder=right.customOrder??target;editSettings(current=>({...current,dailyTaskSortMode:"custom",dailyTasks:current.dailyTasks.map(task=>task.id===left.id?{...task,customOrder:rightOrder}:task.id===right.id?{...task,customOrder:leftOrder}:task)}))};
        const setTaskSortMode=(mode:DailyTaskSortMode)=>editSettings(current=>{if(mode==="custom")return{...current,dailyTaskSortMode:mode};const ordered=[...current.dailyTasks].sort((a,b)=>compareDailyTaskDefinitions(a,b,"flow")),orders=new Map(ordered.map((task,index)=>[task.id,index]));return{...current,dailyTaskSortMode:mode,dailyTasks:current.dailyTasks.map(task=>({...task,customOrder:orders.get(task.id)??task.customOrder}))}});
        const goalDescription=taskSettings.goalMode==="all"?"每天完成所有有效任務即達標。":taskSettings.goalMode==="percentage"?`每天完成率達 ${taskSettings.goalValue}% 即達標。`:`每天至少完成 ${taskSettings.goalValue} 項即達標；若有效任務較少，完成全部即可。`;
        const prizes=settingsTab==="rewards"?visibleRewards(data.rewards,rewardQuery,rewardOrder,editor?.reward):[];
        const manualOrder=rewardOrder==="custom" && !rewardQuery.trim();
        function addReward(){
            const reward:Reward={id:crypto.randomUUID(),icon:"🎁",name:"新獎品",cost:10,stock:0,createdAt:new Date().toISOString()};
            setRewardQuery("");setRewardOrder("custom");
            editSettings(current=>({...current,rewards:[reward,...current.rewards]}));
            toggleEditor("reward-"+reward.id,reward,true);
        }
        function movePrize(id:string,step:-1|1){
            editSettings(current=>({...current,rewards:moveReward(current.rewards,id,step)}));
            revealEditor("reward-"+id);
        }
        const moveTemplate=(id:string,direction:-1|1)=>editSettings(current=>({...current,templates:moveTemplateWithinType(current.templates,id,direction)}));
        const setTemplateType=(id:string,type:QuickTemplateType)=>{editSettings(current=>({...current,templates:changeTemplateType(current.templates,id,type)}));revealEditor("template-"+id)};
        const addTemplate=(type:QuickTemplateType)=>{
            const id=crypto.randomUUID();
            const title=type==="star"?"新加星指標":type==="deduct"?"新扣星指標":"新特殊獎勵";
            editSettings(current=>({...current,templates:normalizeTemplateSortOrders([
                {id,title,amount:1,type,sortOrder:-1}, ...current.templates
            ])}));
            toggleEditor("template-"+id,undefined,true);
        };
        const renderTemplateGroup=(type:QuickTemplateType,title:string,icon:string)=>{
            const items=quickTemplatesByType[type],typeName=type==="star"?"加星指標":type==="deduct"?"扣星指標":"特殊獎勵";
            return <section className={`template-type-group template-type-${type}`} key={type}>
                <header><h3><span aria-hidden="true">{icon}</span> {title} <small>{items.length}</small></h3>
                    <button type="button" className={`editor-add template-add-${type}`} onClick={()=>addTemplate(type)}>＋ 新增{typeName}</button>
                </header>
                {items.length?<div className="template-card-list">{items.map((template,index)=>{
                    const rowKey="template-"+template.id,open=editor?.key===rowKey;
                    const value=type==="special"?template.amount+" 個":(type==="deduct"?"−":"＋")+template.amount+" ★";
                    return <article className={`template-settings-card compact-editor template-${template.type}`} key={template.id}>
                        <SettingsSummary rowKey={rowKey} title={template.title||"未命名指標"} icon={icon}
                            value={value} open={open} onToggle={()=>toggleEditor(rowKey)}/>
                        <div className="editor-panel" id={"fields-"+rowKey} hidden={!open}>
                            {open&&<div className="template-card-fields">
                                <label className="template-field">類型<select value={template.type} onChange={event=>setTemplateType(template.id,event.target.value as QuickTemplateType)}><option value="star">加星</option><option value="deduct">扣星</option><option value="special">特殊獎勵</option></select></label>
                                <label className="template-field">指標／獎勵內容<input data-editor-name="" value={template.title} onChange={event=>editSettings(current=>({...current,templates:current.templates.map(item=>item.id===template.id?{...item,title:event.target.value}:item)}))}/></label>
                                <label className="template-field">數量<EditableIntegerInput value={template.amount} onChange={amount=>editSettings(current=>({...current,templates:current.templates.map(item=>item.id===template.id?{...item,amount}:item)}))} fieldKey={`template-amount-${template.id}`} resetSignal={integerResetSignal} onValidityChange={setIntegerValidity}/></label>
                                <div className="template-card-actions"><div className="template-order-actions"><button type="button" disabled={index===0} aria-label={`上移${template.title}`} onClick={()=>moveTemplate(template.id,-1)}>↑ 上移</button><button type="button" disabled={index===items.length-1} aria-label={`下移${template.title}`} onClick={()=>moveTemplate(template.id,1)}>↓ 下移</button></div><button type="button" className="template-delete" aria-label={`刪除${typeName} ${String(index+1).padStart(2,"0")}`} onClick={()=>editSettings(current=>({...current,templates:normalizeTemplateSortOrders(current.templates.filter(item=>item.id!==template.id))}))}>刪除此項 🗑</button></div></div>}
                        </div>
                    </article>
                })}</div>:<p className="template-group-empty">尚未設定{typeName}。</p>}
            </section>
        };
        return <div className="settings-grid">{settingsTab==="children"&&<section className="settings-card"><h2>🧒🏻 孩子資料</h2><label>姓名<input value={c.name} onChange={e=>editSettings(current=>({...current,children:current.children.map(item=>item.id===cid?{...item,name:e.target.value}:item)}))}/></label><label>性別<select value={c.gender} onChange={e=>editSettings(current=>({...current,children:current.children.map(item=>item.id===cid?{...item,gender:e.target.value as Child["gender"],avatar:e.target.value}:item)}))}><option value="boy">男生</option><option value="girl">女生</option></select></label><div className="avatar-options"><button onClick={()=>editSettings(current=>({...current,children:current.children.map(item=>item.id===cid?{...item,avatar:"boy"}:item)}))}>👦🏻 男生頭像</button><button onClick={()=>editSettings(current=>({...current,children:current.children.map(item=>item.id===cid?{...item,avatar:"girl"}:item)}))}>👧🏻 女生頭像</button><label className="upload" htmlFor={`avatar-upload-${cid}`}>{c.avatar!=="boy"&&c.avatar!=="girl"?<img className="upload-preview" src={c.avatar} alt="目前的大頭照"/>:"📷"} 上傳大頭照</label><input id={`avatar-upload-${cid}`} className="file-input" type="file" accept="image/*" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value="";if(file)startCrop(file,"avatar",cid)}}/></div><button className="add-line" onClick={()=>{const n={id:crypto.randomUUID(),name:`孩子 ${data.children.length+1}`,gender:"boy" as const,avatar:"boy",stars:0};editSettings(current=>({...current,children:[...current.children,n],dailyTaskSettings:{...current.dailyTaskSettings,[n.id]:{...DEFAULT_DAILY_TASK_SETTINGS}}}));setCid(n.id)}}>＋ 新增孩子</button><button className="delete-child" disabled={data.children.length===1} onClick={()=>{if(!confirm("確定刪除這位孩子？過去任務與星星紀錄會保留。"))return;const deletedId=cid,rest=data.children.filter(item=>item.id!==deletedId);setCid(rest[0].id);editSettings(current=>{const settings={...current.dailyTaskSettings};delete settings[deletedId];return{...current,children:current.children.filter(item=>item.id!==deletedId),dailyTasks:current.dailyTasks.map(task=>{const applicableChildIds=task.applicableChildIds.filter(id=>id!==deletedId);return{...task,applicableChildIds,enabled:applicableChildIds.length?task.enabled:false}}),dailyTaskSettings:settings}})}}>刪除這位孩子</button></section>}{settingsTab==="security"&&<ParentSecuritySettings passwordSet={passwordSet} security={securityInfo} onMessage={say} onPayload={(payload,newPassword)=>{applyServerPayload(payload);if(newPassword)setPassword(newPassword)}}/>}
        {settingsTab==="dailyTasks"&&<><section className="settings-card wide daily-goal-settings daily-goal-settings-card"><h3>🔥 {c.name} 的每日達標條件</h3><div className="daily-goal-grid"><label>達標方式<select value={taskSettings.goalMode} onChange={e=>updateTaskSettings({goalMode:e.target.value as DailyTaskSettings["goalMode"]})}><option value="all">完成全部任務</option><option value="percentage">當日完成率達到指定百分比</option><option value="count">至少完成指定數量任務</option></select></label>{taskSettings.goalMode!=="all"&&<label>{taskSettings.goalMode==="percentage"?"指定完成率":"至少完成數量"}<EditableIntegerInput key={`daily-goal-${cid}-${taskSettings.goalMode}-${integerResetSignal}`} value={taskSettings.goalValue} min={1} max={taskSettings.goalMode==="percentage"?100:undefined} onChange={goalValue=>updateTaskSettings({goalValue})} fieldKey={`daily-goal-${cid}`} onValidityChange={setIntegerValidity} unit={taskSettings.goalMode==="percentage"?"%":"項"}/></label>}<label>任務完成方式<select value={taskSettings.completionMode} onChange={e=>updateTaskSettings({completionMode:e.target.value as DailyTaskSettings["completionMode"]})}><option value="instant">孩子完成後立即生效</option><option value="approval">孩子送出，家長確認後才加星</option></select></label></div><p>{goalDescription} 今日尚未結束前，未完成不會先中斷連續天數。</p></section>
        <section className="settings-card wide daily-task-settings">
            <div className="daily-task-settings-head"><div><h2>📋 每日任務設定</h2><p>建立一次任務，再選擇適用的孩子。每位孩子的完成狀態與星星獎勵會分開計算。</p></div><label className="daily-task-sort">排序<select value={data.dailyTaskSortMode} onChange={event=>setTaskSortMode(event.target.value as DailyTaskSortMode)}><option value="flow">依一天流程</option><option value="custom">自訂排序</option></select></label></div>
            <div className="daily-task-add-actions"><button className="add-line" onClick={addTask}>＋ 自訂每日任務</button><button className="official-library-open" onClick={()=>setOfficialLibraryOpen(true)}>📚 從官方任務庫加入</button></div>
            {tasks.length?<div className="daily-task-settings-list">{tasks.map((task,index)=>{
                const missingChild=task.enabled&&!task.applicableChildIds.length,missingWeekday=task.enabled&&!normalizeWeekdays(task.weekdays).length,preset=weekdayPreset(task.weekdays);
                const rowKey="task-"+task.id,open=editor?.key===rowKey;
                const days=preset==="everyday"?"每天":preset==="weekdays"?"平日":preset==="weekend"?"週末":
                    WEEKDAY_OPTIONS.filter(day=>task.weekdays.includes(day.value)).map(day=>day.label).join("、");
                const detail=[!task.enabled?"已停用":"",missingWeekday?"未選星期":days,missingChild?"未選孩子":"",
                    task.sourceType==="official"?"官方任務":""].filter(Boolean).join(" · ");
                return <article id={`daily-task-setting-${task.id}`} className={`daily-task-settings-card compact-editor${task.enabled?"":" is-disabled"}${missingChild||missingWeekday?" has-error":""}`} key={task.id}>
                    <SettingsSummary rowKey={rowKey} icon={task.icon||"📋"} title={task.title||"未命名任務"}
                        value={"＋"+task.rewardStars+" ★"} detail={detail} open={open} onToggle={()=>toggleEditor(rowKey)}/>
                    <div className="editor-panel" id={"fields-"+rowKey} hidden={!open}>
                        {open&&<div className="daily-task-settings-fields">
                        <label>任務名稱<input data-editor-name="" value={task.title} onChange={e=>updateTask(task.id,{title:e.target.value})}/></label>
                        <label>任務圖示<select value={task.icon} onChange={e=>updateTask(task.id,{icon:e.target.value})}>{!BUILTIN_TASK_ICONS.some(icon=>icon.value===task.icon)&&<option value={task.icon}>{task.icon} 官方圖示</option>}{BUILTIN_TASK_ICONS.map(icon=><option value={icon.value} key={icon.value}>{icon.value} {icon.name}</option>)}</select></label>
                        <label>建議時段<select value={task.timeSlot||"anytime"} onChange={event=>updateTask(task.id,{timeSlot:event.target.value as OfficialTaskTimeSlot})}>{Object.entries(TIME_SLOT_META).map(([value,meta])=><option value={value} key={value}>{meta.icon} {meta.label}</option>)}</select></label>
                        <label>完成獎勵<EditableIntegerInput key={`task-reward-${task.id}-${integerResetSignal}`} value={task.rewardStars} onChange={rewardStars=>updateTask(task.id,{rewardStars})} fieldKey={`task-reward-${task.id}`} onValidityChange={setIntegerValidity} unit="顆星"/></label>
                        <div className="task-weekday-field"><span>執行星期</span><div className="weekday-buttons">{WEEKDAY_OPTIONS.map(day=><button type="button" key={day.value} aria-pressed={task.weekdays.includes(day.value)} onClick={()=>updateTask(task.id,{weekdays:normalizeWeekdays(task.weekdays.includes(day.value)?task.weekdays.filter(value=>value!==day.value):[...task.weekdays,day.value])})}>{day.label}</button>)}</div><div className="weekday-shortcuts" aria-label="執行星期快捷選取"><button type="button" aria-pressed={preset==="everyday"} onClick={()=>updateTask(task.id,{weekdays:[...EVERY_DAY]})}>每天</button><button type="button" aria-pressed={preset==="weekdays"} onClick={()=>updateTask(task.id,{weekdays:[...WEEKDAYS]})}>平日</button><button type="button" aria-pressed={preset==="weekend"} onClick={()=>updateTask(task.id,{weekdays:[...WEEKEND]})}>週末</button><button type="button" className="weekday-clear" onClick={()=>updateTask(task.id,{weekdays:[]})}>清除</button></div>{missingWeekday&&<p className="task-weekday-error" role="alert">請至少選擇一個執行星期</p>}</div>
                        <fieldset className="task-children-field"><legend>適用孩子</legend><div className="task-child-options">{data.children.map(childOption=>{const selected=task.applicableChildIds.includes(childOption.id);return <button type="button" key={childOption.id} aria-pressed={selected} onClick={()=>updateTask(task.id,{applicableChildIds:selected?task.applicableChildIds.filter(id=>id!==childOption.id):[...task.applicableChildIds,childOption.id]})}><span aria-hidden="true">{selected?"✓":""}</span>{childOption.name}</button>})}</div>{data.children.length>1&&<div className="task-child-shortcuts"><button type="button" onClick={()=>updateTask(task.id,{applicableChildIds:data.children.map(item=>item.id)})}>全選</button><button type="button" onClick={()=>updateTask(task.id,{applicableChildIds:[]})}>全部取消</button></div>}{missingChild&&<p className="task-child-error" role="alert">請至少選擇一位適用孩子</p>}</fieldset>
                        <label className="task-enabled"><input type="checkbox" checked={task.enabled} onChange={e=>{if(e.target.checked&&!task.applicableChildIds.length){say("請先選擇至少一位適用孩子");return}updateTask(task.id,{enabled:e.target.checked})}}/><span>啟用此任務</span></label>
                        <div className="daily-task-order-actions"><button type="button" disabled={index===0} onClick={()=>moveTask(task.id,-1)}>↑ 上移</button><button type="button" disabled={index===tasks.length-1} onClick={()=>moveTask(task.id,1)}>↓ 下移</button></div>
                        <div className="daily-task-delete-wrap"><button type="button" className="daily-task-delete" onClick={()=>confirm(`確定刪除「${task.title}」？過去紀錄會保留。`)&&editSettings(current=>({...current,dailyTasks:current.dailyTasks.filter(item=>item.id!==task.id)}))}>刪除此項 🗑</button></div>
                        </div>}
                    </div>
                </article>
            })}</div>:<div className="daily-task-settings-empty"><strong>尚未建立每日任務</strong><p>設定固定任務後，系統才能計算完成率與連續達標天數。</p></div>}
            {graduatedTasks.length>0&&<section className="settings-graduated-habits"><header><div><h3>🎓 已養成習慣</h3><p>不再每日排定與發放星星；重新啟用後會從今天開始重新累積。</p></div><span>{graduatedTasks.length}</span></header>{graduatedTasks.map(habit=><article key={habit.definitionId}><span>{habit.icon}</span><div><strong>{habit.title}</strong><small>{habit.graduatedAt?`${habit.graduatedAt.slice(0,10).replaceAll("-","/")} 畢業`:"已畢業"}・歷史完成 {habit.totalCompleted} 次</small></div><button type="button" disabled={Boolean(taskBusy)} onClick={()=>void runHabitAction(habit.definitionId,"reactivate")}>重新啟用</button></article>)}</section>}
            {officialLibraryOpen&&<OfficialTaskLibrary familyChildren={data.children} currentChildId={cid} existingTasks={data.dailyTasks} favoriteIds={data.favoriteOfficialTaskIds} onFavoriteIdsChange={favoriteOfficialTaskIds=>editSettings(current=>({...current,favoriteOfficialTaskIds}))} onAdd={addOfficialTasks} onClose={()=>setOfficialLibraryOpen(false)}/>}
        </section></>}
        {settingsTab==="quickActions"&&<section className="settings-card wide quick-indicator-settings"><h2>✨ 常用快速指標</h2><p className="quick-indicator-help">加星與扣星分開排列；首頁會依這裡的順序顯示。</p><div className="template-type-groups">{renderTemplateGroup("star","加星指標","⭐")}{renderTemplateGroup("deduct","扣星指標","➖")}{renderTemplateGroup("special","特殊獎勵","🎁")}</div></section>}
        {settingsTab==="rewards"&&<section className="settings-card wide reward-settings">
            <header className="prize-heading">
                <h2>🎁 星星寶庫</h2>
                <button type="button" className="editor-add" onClick={addReward}>＋ 新增獎品</button>
            </header>
            <div className="reward-list-tools">
                <input type="search" aria-label="搜尋獎品" placeholder="搜尋獎品" value={rewardQuery}
                    onChange={event=>{setEditor(null);setRewardQuery(event.target.value)}}/>
                <select aria-label="獎品排序" value={rewardOrder}
                    onChange={event=>{setEditor(null);setRewardOrder(event.target.value as RewardOrder)}}>
                    <option value="custom">自訂順序</option>
                    <option value="costAsc">星數由少到多</option>
                    <option value="costDesc">星數由多到少</option>
                    <option value="newest">最新加入</option>
                </select>
            </div>
            <div className="reward-settings-list">
                {prizes.map((reward,index)=>{
                    const rowKey="reward-"+reward.id,open=editor?.key===rowKey;
                    return <article className="reward-settings-card compact-editor" key={reward.id}>
                        <SettingsSummary rowKey={rowKey} icon={reward.icon||"🎁"} image={reward.image} title={reward.name||"未命名獎品"}
                            value={reward.cost+" ★"} open={open} onToggle={()=>toggleEditor(rowKey,reward)}/>
                        <div className="editor-panel" id={"fields-"+rowKey} hidden={!open}>
                            {open&&<div className="reward-settings-fields"><div className="reward-media-field"><span className="reward-control-label">圖示／圖片</span>{renderRewardIconPicker(reward)}</div>
                                <label>獎品名稱<input data-editor-name="" value={reward.name} onChange={event=>editSettings(current=>({...current,rewards:current.rewards.map(item=>item.id===reward.id?{...item,name:event.target.value}:item)}))}/></label>
                                <label>需要星星<EditableIntegerInput value={reward.cost} onChange={cost=>editSettings(current=>({...current,rewards:current.rewards.map(item=>item.id===reward.id?{...item,cost}:item)}))} fieldKey={`reward-cost-${reward.id}`} resetSignal={integerResetSignal} onValidityChange={setIntegerValidity} unit="顆"/></label>
                                <div className="reward-settings-actions">
                                    {manualOrder && data.rewards.length>1 && <div className="template-order-actions">
                                        <button type="button" disabled={index===0} aria-label={"上移"+reward.name} onClick={()=>movePrize(reward.id,-1)}>↑ 上移</button>
                                        <button type="button" disabled={index===prizes.length-1} aria-label={"下移"+reward.name} onClick={()=>movePrize(reward.id,1)}>↓ 下移</button>
                                    </div>}
                                    <button type="button" className="reward-settings-delete" aria-label={"刪除獎品 "+reward.name}
                                        onClick={()=>{
                                            if(!confirm(`確定刪除「${reward.name}」？`))return;
                                            editSettings(current=>({...current,rewards:current.rewards.filter(item=>item.id!==reward.id)}));
                                            setEditor(null);
                                        }}>刪除此項 🗑</button>
                                </div>
                            </div>}
                        </div>
                    </article>
                })}
            </div>
            {!prizes.length&&<div className="reward-list-empty">{data.rewards.length ?
                <>找不到符合的獎品 <button type="button" onClick={()=>setRewardQuery("")}>清除搜尋</button></> :
                "目前還沒有獎品，可從上方新增。"}</div>}
        </section>}</div>;
    }
    function Settings() {
        const counts:Partial<Record<SettingsTabKey,number>>={children:data.children.length,dailyTasks:data.dailyTasks.length,quickActions:data.templates.length,rewards:data.rewards.length};
        function selectSettingsTab(next:SettingsTabKey){
            if(next===settingsTab)return;
            settingsTabScrollPositions.current[settingsTab]=window.scrollY;
            setEditor(null);
            setSettingsTab(next);
            window.history.pushState(window.history.state,"",`${window.location.pathname}${window.location.search}#${next}`);
        }
        function handleTabKeyDown(event:ReactKeyboardEvent<HTMLButtonElement>,current:SettingsTabKey){
            const currentIndex=SETTINGS_TABS.findIndex(item=>item.key===current);
            const targetIndex=event.key==="Home"?0:event.key==="End"?SETTINGS_TABS.length-1:event.key==="ArrowRight"?(currentIndex+1)%SETTINGS_TABS.length:event.key==="ArrowLeft"?(currentIndex-1+SETTINGS_TABS.length)%SETTINGS_TABS.length:-1;
            if(targetIndex<0)return;
            event.preventDefault();
            const next=SETTINGS_TABS[targetIndex].key;
            selectSettingsTab(next);
            window.requestAnimationFrame(()=>settingsTabButtonRefs.current[next]?.focus());
        }
        return <div className="family-settings-center" data-active-tab={settingsTab}>
            <p className="family-settings-intro">管理孩子、任務、獎勵與安全設定。</p>
            <div className="settings-tabs-shell">
                <div className="settings-tabs" role="tablist" aria-label="家庭設定分類">
                    {SETTINGS_TABS.map(item=><button type="button" role="tab" id={`settings-tab-${item.key}`} aria-controls="settings-active-panel" aria-selected={settingsTab===item.key} tabIndex={settingsTab===item.key?0:-1} className={settingsTab===item.key?"is-active":undefined} key={item.key} ref={element=>{settingsTabButtonRefs.current[item.key]=element||undefined}} onKeyDown={event=>handleTabKeyDown(event,item.key)} onClick={()=>selectSettingsTab(item.key)}><span aria-hidden="true">{item.icon}</span><span>{item.label}</span>{typeof counts[item.key]==="number"&&<small>{counts[item.key]}</small>}</button>)}
                </div>
            </div>
            {(settingsTab==="children"||settingsTab==="dailyTasks")&&<label className={`settings-tab-child-selector${settingsTab==="dailyTasks"?" is-compact":""}`}><span>{settingsTab==="children"?"目前編輯的孩子":"每日達標條件套用孩子"}</span><span className="settings-tab-child-control"><Avatar c={child}/><select value={cid} onChange={event=>requestChildChange(event.target.value,event.currentTarget)}>{data.children.map(childOption=><option value={childOption.id} key={childOption.id}>{childOption.name}</option>)}</select></span></label>}
            <div ref={settingsPanelRef} id="settings-active-panel" className="settings-active-panel" role="tabpanel" aria-labelledby={`settings-tab-${settingsTab}`}>
                {SettingsContent()}
            </div>
        </div>;
    }
}
function Avatar({ c }: {
    c: Child;
}) { return c.avatar!=="boy"&&c.avatar!=="girl" ? <img className="headshot" src={c.avatar} alt={c.name}/> : <span>{c.avatar === "girl" ? "👧🏻" : "👦🏻"}</span>; }
function Title({ text }: {
    text: string;
}) { return <div className="section-head"><h2>{text}</h2></div>; }
