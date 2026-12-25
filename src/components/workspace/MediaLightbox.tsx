"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LightboxMedia } from "./ChatMessageList";
import SaveSceneAssetButton from "./SaveSceneAssetButton";

const MIN_SCALE = 0.5;
const MAX_SCALE = 4;
const DOUBLE_CLICK_SCALE = 2.5;
const CHROME_IDLE_MS = 2800;

interface MediaLightboxProps {
  media: LightboxMedia;
  personaSlug: string;
  personaName: string;
  referenceImageUrl?: string;
  isRefiningReference?: boolean;
  onClose: () => void;
  onRefineReferencePortrait?: (url: string) => void;
  onSetReferencePhoto?: (url: string) => void;
}

function clampScale(value: number) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

/** 下载用的扩展名：先看真实格式（压缩过的旧图地址仍是 .png），再看 URL */
function extensionOf(url: string, mime?: string) {
  if (mime?.includes("png")) return "png";
  if (mime?.includes("jpeg")) return "jpg";
  if (mime?.includes("webp")) return "webp";
  if (mime?.includes("gif")) return "gif";
  const match = url.match(/\.(png|jpe?g|webp|gif)(?:[?#]|$)/i);
  return match ? match[1].toLowerCase().replace("jpeg", "jpg") : "png";
}

function downloadStamp() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
    d.getHours()
  )}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/**
 * 沉浸式图片查看器：
 * 图片占满视口，文字和按钮默认隐身；滚轮/双指/双击缩放，放大后拖拽平移，可保存原图。
 */
export default function MediaLightbox({
  media,
  personaSlug,
  personaName,
  referenceImageUrl,
  isRefiningReference = false,
  onClose,
  onRefineReferencePortrait,
  onSetReferencePhoto,
}: MediaLightboxProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const pinchRef = useRef<{
    dist: number;
    scale: number;
    ox: number;
    oy: number;
  } | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const lastWakeRef = useRef(0);
  const menuRef = useRef<HTMLDivElement>(null);

  const [scaleUi, setScaleUi] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [pinching, setPinching] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [captionOpen, setCaptionOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const showChrome = chromeVisible || menuOpen || captionOpen;

  const syncTransform = useCallback(() => {
    setScaleUi(scaleRef.current);
    setOffset({ ...offsetRef.current });
  }, []);

  const clampOffset = useCallback((next: { x: number; y: number }, scale: number) => {
    const el = stageRef.current;
    if (!el) return next;
    const rect = el.getBoundingClientRect();
    const maxX = Math.max(0, (rect.width * (scale - 1)) / 2);
    const maxY = Math.max(0, (rect.height * (scale - 1)) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, next.x)),
      y: Math.min(maxY, Math.max(-maxY, next.y)),
    };
  }, []);

  /** 以某个屏幕坐标为锚点缩放，避免放大后图片"跑走" */
  const zoomAt = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const el = stageRef.current;
      const current = scaleRef.current;
      const next = clampScale(current * factor);
      if (Math.abs(next - current) < 0.001) return;
      let cx = 0;
      let cy = 0;
      if (el && clientX !== undefined && clientY !== undefined) {
        const rect = el.getBoundingClientRect();
        cx = clientX - (rect.left + rect.width / 2);
        cy = clientY - (rect.top + rect.height / 2);
      }
      const ratio = next / current;
      const raw = {
        x: cx - (cx - offsetRef.current.x) * ratio,
        y: cy - (cy - offsetRef.current.y) * ratio,
      };
      scaleRef.current = next;
      offsetRef.current = clampOffset(raw, next);
      syncTransform();
    },
    [clampOffset, syncTransform]
  );

  const resetView = useCallback(() => {
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    syncTransform();
  }, [syncTransform]);

  const scheduleHide = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setChromeVisible(false), CHROME_IDLE_MS);
  }, []);

  const wakeChrome = useCallback(() => {
    lastWakeRef.current = Date.now();
    setChromeVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  // 顶部/底部控件在闲置后自动隐身；指针一动画又回来
  useEffect(() => {
    scheduleHide();
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [scheduleHide]);

  // 滚轮缩放（必须非 passive 才能阻止页面滚动）
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomAt(Math.exp(-event.deltaY * 0.0015), event.clientX, event.clientY);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // 键盘：Esc 关闭（菜单开着先收菜单），+ / - / 0 缩放
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (menuOpen) setMenuOpen(false);
        else onClose();
        return;
      }
      if (event.key === "+" || event.key === "=") zoomAt(1.25);
      if (event.key === "-") zoomAt(0.8);
      if (event.key === "0") resetView();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen, onClose, zoomAt, resetView]);

  // 菜单点外面收起
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [menuOpen]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 某些合成指针没有活动 pointerId，捕获失败也不影响手势
    }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        scale: scaleRef.current,
        ox: offsetRef.current.x,
        oy: offsetRef.current.y,
      };
      dragRef.current = null;
      setDragging(false);
      setPinching(true);
    } else if (pointersRef.current.size === 1 && scaleRef.current > 1.01) {
      dragRef.current = {
        x: event.clientX,
        y: event.clientY,
        ox: offsetRef.current.x,
        oy: offsetRef.current.y,
      };
      setDragging(true);
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    const pinch = pinchRef.current;
    if (pinch && pointersRef.current.size >= 2) {
      const [a, b] = [...pointersRef.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const next = clampScale(pinch.scale * (dist / pinch.dist));
      const ratio = next / pinch.scale;
      scaleRef.current = next;
      offsetRef.current = clampOffset({ x: pinch.ox * ratio, y: pinch.oy * ratio }, next);
      syncTransform();
      return;
    }

    const drag = dragRef.current;
    if (drag) {
      offsetRef.current = clampOffset(
        { x: drag.ox + (event.clientX - drag.x), y: drag.oy + (event.clientY - drag.y) },
        scaleRef.current
      );
      syncTransform();
    }
  };

  const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) {
      pinchRef.current = null;
      setPinching(false);
    }
    if (pointersRef.current.size === 0) {
      dragRef.current = null;
      setDragging(false);
    }
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (scaleRef.current > 1.01) resetView();
    else zoomAt(DOUBLE_CLICK_SCALE / scaleRef.current, event.clientX, event.clientY);
  };

  const handleSave = async () => {
    const safeName = (personaName || "personabot").replace(/[\\/:*?"<>|\s]+/g, "-");
    try {
      const res = await fetch(media.url);
      if (!res.ok) throw new Error("download failed");
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = `${safeName}-${downloadStamp()}.${extensionOf(media.url, blob.type)}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1600);
    } catch {
      window.open(media.url, "_blank", "noopener");
    }
  };

  const isRef = Boolean(referenceImageUrl && referenceImageUrl === media.url);
  const hasActions =
    media.kind === "photo" &&
    Boolean(onRefineReferencePortrait || onSetReferencePhoto || personaSlug);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={media.caption || "图片预览"}
      className="fixed inset-0 z-50 flex flex-col bg-black/90 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
      onPointerMove={() => {
        if (Date.now() - lastWakeRef.current > 350) wakeChrome();
      }}
    >
      <div
        className="absolute inset-0 flex items-center justify-center p-6 sm:p-10"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          ref={stageRef}
          className={`relative flex h-full w-full touch-none select-none items-center justify-center ${
            scaleUi > 1.01 ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in"
          }`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onDoubleClick={handleDoubleClick}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={media.url}
            alt={media.caption || "图片预览"}
            draggable={false}
            className="max-h-full max-w-full rounded-xl object-contain shadow-2xl will-change-transform"
            style={{
              transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scaleUi})`,
              transition: dragging || pinching ? "none" : "transform 0.16s ease-out",
            }}
          />
        </div>
      </div>

      {/* 顶部悬浮工具条：缩放 / 保存 / 更多 / 关闭 */}
      <div
        className={`absolute right-4 top-4 flex items-center gap-0.5 rounded-full border border-white/10 bg-black/55 px-1.5 py-1 text-white shadow-lg backdrop-blur-md transition-opacity duration-300 ${
          showChrome ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {isRef && (
          <span className="px-2 text-[10.5px] font-medium text-emerald-300/90">参考图</span>
        )}
        <button
          type="button"
          title="缩小"
          aria-label="缩小"
          onClick={() => zoomAt(0.8)}
          className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M5 12h14" />
          </svg>
        </button>
        <button
          type="button"
          title="重置为 100%"
          onClick={resetView}
          className="min-w-10 rounded-full px-1 py-0.5 text-center text-[11px] tabular-nums text-white/85 hover:bg-white/10"
        >
          {Math.round(scaleUi * 100)}%
        </button>
        <button
          type="button"
          title="放大"
          aria-label="放大"
          onClick={() => zoomAt(1.25)}
          className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        <span className="mx-0.5 h-4 w-px bg-white/15" aria-hidden="true" />
        <button
          type="button"
          title={saved ? "已保存" : "保存图片"}
          aria-label={saved ? "已保存" : "保存图片"}
          onClick={() => void handleSave()}
          className={`flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15 ${saved ? "text-emerald-300" : ""}`}
        >
          {saved ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 13l4 4L19 7" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3v12" />
              <path d="M7 10l5 5 5-5" />
              <path d="M4 19h16" />
            </svg>
          )}
        </button>
        {hasActions && (
          <div ref={menuRef} className="relative">
            <button
              type="button"
              title="更多操作"
              aria-label="更多操作"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
              className={`flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15 ${menuOpen ? "bg-white/15" : ""}`}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="1.6" />
                <circle cx="12" cy="12" r="1.6" />
                <circle cx="19" cy="12" r="1.6" />
              </svg>
            </button>
            {menuOpen && (
              <div className="absolute right-0 top-full mt-2 flex w-60 flex-col gap-1 rounded-2xl border border-white/10 bg-[#16161c]/95 p-2 text-[12px] text-white shadow-2xl backdrop-blur-xl">
                {onRefineReferencePortrait && (
                  <button
                    type="button"
                    disabled={isRefiningReference}
                    onClick={() => {
                      setMenuOpen(false);
                      void onRefineReferencePortrait(media.url);
                    }}
                    className="rounded-xl px-2.5 py-2 text-left font-medium hover:bg-white/10 disabled:opacity-50"
                  >
                    {isRefiningReference ? "✨ 正在提炼标准参考图…" : "✨ 提炼为标准参考图"}
                  </button>
                )}
                {onSetReferencePhoto && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      void onSetReferencePhoto(media.url);
                    }}
                    className="rounded-xl px-2.5 py-2 text-left font-medium hover:bg-white/10"
                  >
                    {isRef ? "✓ 已设为人物参考图" : "⭐ 设为参考图"}
                  </button>
                )}
                <div className="px-0.5 pt-0.5">
                  <SaveSceneAssetButton
                    key={media.url}
                    slug={personaSlug}
                    imageUrl={media.url}
                    defaultName={media.caption.slice(0, 14) || "固定场景"}
                    defaultDescription={media.caption}
                  />
                </div>
              </div>
            )}
          </div>
        )}
        <span className="mx-0.5 h-4 w-px bg-white/15" aria-hidden="true" />
        <button
          type="button"
          title="关闭"
          aria-label="关闭"
          onClick={onClose}
          className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      {/* 底部描述：默认一行，点开看全文；控件隐身时一起隐身 */}
      {media.caption && (
        <div
          className={`pointer-events-none absolute inset-x-0 bottom-0 flex justify-center bg-gradient-to-t from-black/70 via-black/35 to-transparent px-4 pb-4 pt-16 transition-opacity duration-300 ${
            showChrome ? "opacity-100" : "opacity-0"
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => setCaptionOpen((v) => !v)}
            className={`pointer-events-auto max-w-3xl rounded-xl px-3 py-1.5 text-left text-[12px] leading-relaxed text-white/85 hover:text-white ${
              captionOpen ? "" : "line-clamp-1"
            }`}
            title={captionOpen ? "收起描述" : "展开描述"}
          >
            {media.caption}
          </button>
        </div>
      )}
    </div>
  );
}
