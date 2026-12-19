"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefCallback } from "react";
import { createPortal } from "react-dom";
import { availableRelease, releaseKey, updateBlockReason, type Release } from "./pwa-update";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type NavigatorWithStandalone = Navigator & { standalone?: boolean };

const DISMISS_KEY = "star-diary-install-dismissed-at";
const DISMISS_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const APP_READY_EVENT = "star-diary:ready";
const MAX_SPLASH_MS = 300;

function isStandaloneMode() {
  return window.matchMedia("(display-mode: standalone)").matches || Boolean((navigator as NavigatorWithStandalone).standalone);
}

function installHelpDismissed() {
  const dismissedAt = Number(localStorage.getItem(DISMISS_KEY));
  return Number.isFinite(dismissedAt) && Date.now() - dismissedAt < DISMISS_FOR_MS;
}

// The normal journal provides a slot just below its toolbar. Other pages
// use the same notice above the page, without duplicating the buttons.
const UpdateTarget = createContext<RefCallback<HTMLDivElement> | null>(null);
export function PwaUpdateSlot() {
  const ref = useContext(UpdateTarget);
  return <div className="pwa-update-slot" ref={ref}/>;
}

const currentRelease = { version: __STAR_DIARY_VERSION__, build: __STAR_DIARY_BUILD_ID__ };

async function fetchRelease() {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("/api/version", {
      cache: "no-store", headers: { "cache-control": "no-cache" }, signal: controller.signal,
    });
    if (!response.ok) throw new Error("Version check unavailable");
    const value = await response.json();
    if (!value?.version) throw new Error("Missing version");
    return availableRelease(value, currentRelease);
  } finally { window.clearTimeout(timer); }
}

type UpdateProps = { release: Release; busy: boolean; error: string; onLater: () => void; onUpdate: () => void };
export function UpdateNotice({release,busy,error,onLater,onUpdate}: UpdateProps) {
  return <aside className="pwa-update-notice" aria-label="版本更新" data-no-pull-refresh>
    <div className="pwa-update-summary" role="status" aria-live="polite">
      <strong>星星日記有新版本</strong>
      <span>{release.version === currentRelease.version
        ? "v" + release.version + " 修訂版"
        : "v" + currentRelease.version + " → v" + release.version}</span>
    </div>
    <details className="pwa-update-notes">
      <summary>查看更新內容</summary>
      {release.notes.length ? <ul>{release.notes.map((note,i)=><li key={i}>{note}</li>)}</ul>
        : <p>這個版本沒有提供詳細說明。</p>}
    </details>
    {error && <p className="pwa-update-error" role="alert">{error}</p>}
    <div className="pwa-update-actions">
      <button type="button" disabled={busy} onClick={onLater}>稍後提醒</button>
      <button type="button" disabled={busy} onClick={onUpdate}>{busy?"更新中…":"立即更新"}</button>
    </div>
  </aside>;
}

export function PwaManager({children}:{children:ReactNode}) {
  const [showLaunchSplash,setShowLaunchSplash]=useState(true);
  const [installEvent,setInstallEvent]=useState<BeforeInstallPromptEvent|null>(null);
  const [showIosHelp,setShowIosHelp]=useState(false);
  const [target,setTarget]=useState<HTMLDivElement|null>(null);
  const [release,setRelease]=useState<Release|null>(null);
  const [dismissed,setDismissed]=useState("");
  const [updating,setUpdating]=useState(false);
  const [updateError,setUpdateError]=useState("");
  const registrationRef=useRef<ServiceWorkerRegistration|null>(null);
  const applyingRef=useRef(false);
  const updateReloadRequestedRef=useRef(false);
  const reloadTimer=useRef<number|undefined>(undefined);
  const checkSequence=useRef(0);
  const updateAvailable=release!==null && releaseKey(release)!==dismissed;

  const finishUpdate=useCallback(()=>{
    if(!updateReloadRequestedRef.current)return;
    updateReloadRequestedRef.current=false;
    window.clearTimeout(reloadTimer.current);
    // Edits can start after the button was pressed, while the worker is activating.
    const blocked=updateBlockReason(document);
    if(blocked){
      applyingRef.current=false;
      setUpdating(false);
      setUpdateError(blocked);
      return;
    }
    window.location.reload();
  },[]);

  useEffect(()=>{
    let frame=0;
    const finish=()=>{if(!frame)frame=window.requestAnimationFrame(()=>setShowLaunchSplash(false))};
    if(!isStandaloneMode()){
      const timer=window.setTimeout(finish,0);
      return()=>{window.clearTimeout(timer);window.cancelAnimationFrame(frame)};
    }
    window.addEventListener(APP_READY_EVENT,finish,{once:true});
    if(document.documentElement.dataset.starDiaryReady==="true")finish();
    const timer=window.setTimeout(finish,MAX_SPLASH_MS);
    return()=>{window.clearTimeout(timer);window.cancelAnimationFrame(frame);window.removeEventListener(APP_READY_EVENT,finish)};
  },[]);

  useEffect(()=>{
    const standalone=isStandaloneMode();
    const ios=/iphone|ipad|ipod/i.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
    const safari=/safari/i.test(navigator.userAgent)&&!/crios|fxios|edgios|opios/i.test(navigator.userAgent);
    if(!standalone&&ios&&safari&&!installHelpDismissed())window.setTimeout(()=>setShowIosHelp(true),0);

    const beforeInstall=(event:Event)=>{
      event.preventDefault();
      if(!isStandaloneMode()&&!installHelpDismissed())setInstallEvent(event as BeforeInstallPromptEvent);
    };
    const installed=()=>{setInstallEvent(null);setShowIosHelp(false);localStorage.removeItem(DISMISS_KEY)};
    window.addEventListener("beforeinstallprompt",beforeInstall);
    window.addEventListener("appinstalled",installed);

    const checkVersion=async()=>{
      if(applyingRef.current)return;
      const sequence=++checkSequence.current;
      try {
        const latest=await fetchRelease();
        if(sequence===checkSequence.current)setRelease(latest);
      } catch { /* Keep the last known release while offline. */ }
    };
    const controllerChanged=()=>{
      if(updateReloadRequestedRef.current)finishUpdate();
      else void checkVersion();
    };
    let disposed=false;
    const register=async()=>{
      try {
        const registration=await navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(__STAR_DIARY_BUILD_ID__)}`,{scope:"/"});
        if(!disposed)registrationRef.current=registration;
      } catch { /* The version check and normal page reload also work without a worker. */ }
    };
    if("serviceWorker" in navigator){
      navigator.serviceWorker.addEventListener("controllerchange",controllerChanged);
      if(document.readyState==="complete")void register();
      else window.addEventListener("load",register,{once:true});
    }
    const visibilityChanged=()=>{if(document.visibilityState==="visible")void checkVersion()};
    void checkVersion();
    document.addEventListener("visibilitychange",visibilityChanged);
    const timer=window.setInterval(checkVersion,60*60*1000);

    return()=>{
      disposed=true;
      ++checkSequence.current;
      window.removeEventListener("beforeinstallprompt",beforeInstall);
      window.removeEventListener("appinstalled",installed);
      window.removeEventListener("load",register);
      navigator.serviceWorker?.removeEventListener("controllerchange",controllerChanged);
      document.removeEventListener("visibilitychange",visibilityChanged);
      window.clearInterval(timer);
      window.clearTimeout(reloadTimer.current);
    };
  },[finishUpdate]);

  const dismissInstall=()=>{localStorage.setItem(DISMISS_KEY,String(Date.now()));setInstallEvent(null);setShowIosHelp(false)};
  const install=async()=>{if(!installEvent)return;await installEvent.prompt();const choice=await installEvent.userChoice;if(choice.outcome==="accepted")localStorage.removeItem(DISMISS_KEY);else localStorage.setItem(DISMISS_KEY,String(Date.now()));setInstallEvent(null)};
  const applyUpdate=async()=>{
    if(!release||applyingRef.current)return;
    const blocked=updateBlockReason(document);
    if(blocked){setUpdateError(blocked);return}
    applyingRef.current=true;
    ++checkSequence.current;
    setUpdating(true);
    setUpdateError("");
    try{
      // Revalidate online before reloading, including when this tab was left open overnight.
      const latest=await fetchRelease();
      if(!latest || releaseKey(latest)!==releaseKey(release)){
        setRelease(latest);
        applyingRef.current=false;
        setUpdating(false);
        return;
      }
      const waiting=registrationRef.current?.waiting;
      updateReloadRequestedRef.current=true;
      if(waiting && latest.build && new URL(waiting.scriptURL).searchParams.get("v")===latest.build){
        reloadTimer.current=window.setTimeout(finishUpdate,3500);
        waiting.postMessage({type:"SKIP_WAITING"});
      } else {
        // Navigations always use the network. The new page registers its own versioned worker.
        finishUpdate();
      }
    }catch{
      window.clearTimeout(reloadTimer.current);
      updateReloadRequestedRef.current=false;
      applyingRef.current=false;
      setUpdating(false);
      setUpdateError("暫時無法更新，請確認網路連線後再試。");
    }
  };
  const notice=updateAvailable && <UpdateNotice key={releaseKey(release)} release={release}
    busy={updating} error={updateError} onUpdate={()=>void applyUpdate()}
    onLater={()=>{setDismissed(releaseKey(release));setUpdateError("")}}/>;

  return <UpdateTarget.Provider value={setTarget}>
    {notice && (target ? createPortal(notice,target) : <div className="pwa-page-update">{notice}</div>)}
    {children}
    {showLaunchSplash&&<div className="pwa-launch-splash" aria-hidden="true">
      <div className="pwa-launch-brand">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/star-diary-logo.jpg" alt="" width={512} height={512}/>
      </div>
    </div>}
    <div className="pwa-manager">
      {!updateAvailable&&installEvent&&<aside className="pwa-notice pwa-install-notice" aria-label="安裝星星日記"><div><strong>安裝星星日記 App</strong><span>加入桌面後可全螢幕開啟，使用更快速。</span></div><div className="pwa-notice-actions"><button type="button" className="pwa-dismiss" onClick={dismissInstall}>稍後</button><button type="button" onClick={()=>void install()}>安裝 App</button></div></aside>}
      {!updateAvailable&&!installEvent&&showIosHelp&&<aside className="pwa-notice pwa-install-notice" aria-label="將星星日記加入 iPhone 主畫面"><div><strong>加入 iPhone 主畫面</strong><span>請點擊 Safari 的「分享」按鈕，再選擇「加入主畫面」。</span></div><button type="button" className="pwa-dismiss" onClick={dismissInstall}>知道了</button></aside>}
      <footer className="pwa-version" aria-label={`目前版本 ${__STAR_DIARY_VERSION__}`}>Version {__STAR_DIARY_VERSION__}</footer>
    </div>
  </UpdateTarget.Provider>;
}
