"use client";

import { useState, useSyncExternalStore } from "react";
import {
  BACKGROUND_NOTIFY_MAX,
  DEFAULT_BACKGROUND_NOTIFY,
  notificationText,
  type BackgroundNotifySettings,
} from "@/lib/proactive/background-notify";

type Permission = NotificationPermission | "unsupported";

/** 局域网 http 地址不是安全环境，浏览器不给弹系统通知 */
const readPermission = (): Permission =>
  typeof window !== "undefined" && window.isSecureContext && "Notification" in window
    ? Notification.permission
    : "unsupported";

// 权限变化没有事件可订阅，每次渲染重新读一次
const noSubscribe = () => () => {};

const selectClass =
  "rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 py-1.5 text-xs text-[var(--text-primary)] focus-ring";
const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** 设置里的「后台提醒」。开关等随「保存配置」一起保存；通知权限由浏览器按网址单独记 */
export default function BackgroundNotifyFields({
  value = DEFAULT_BACKGROUND_NOTIFY,
  onChange,
}: {
  value?: BackgroundNotifySettings;
  onChange: (next: BackgroundNotifySettings) => void;
}) {
  const permission = useSyncExternalStore<Permission>(noSubscribe, readPermission, () => "unsupported");
  const [, rerender] = useState(0);
  const [testMsg, setTestMsg] = useState("");
  const patch = (next: Partial<BackgroundNotifySettings>) => onChange({ ...value, ...next });

  const askPermission = async () => {
    const result = await Notification.requestPermission();
    rerender((n) => n + 1);
    return result === "granted";
  };

  const toggle = async (enabled: boolean) => {
    if (enabled && permission === "default" && !(await askPermission())) return;
    patch({ enabled });
  };

  const sendTest = () => {
    try {
      const { title, body } = notificationText("PersonaBot", "以后 TA 来找你，就会这样提醒。", value.hideBody);
      new Notification(title, { body, icon: "/icon-192.png", tag: "personabot-test" });
      setTestMsg("已发出。没看到的话，请到系统设置里允许这个浏览器发通知，并关掉勿扰模式。");
    } catch {
      setTestMsg("这个浏览器弹不出系统通知。");
    }
  };

  const hourSelect = (label: string, key: "quietStart" | "quietEnd") => (
    <select
      aria-label={label}
      value={value[key]}
      onChange={(e) => patch({ [key]: Number(e.target.value) })}
      className={selectClass}
    >
      {HOURS.map((h) => (
        <option key={h} value={h}>
          {h} 点
        </option>
      ))}
    </select>
  );

  return (
    <div className="space-y-3 text-[var(--text-secondary)] leading-relaxed">
      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-3">
        <span>
          <span className="block font-medium text-[var(--text-primary)]">页面在后台时，TA 也能来找你</span>
          <span className="block text-[10.5px] text-[var(--text-muted)]">
            用系统通知提醒，点一下进入聊天。页面要开着，整个关掉就收不到。会多用一些模型额度。
          </span>
        </span>
        <input
          type="checkbox"
          checked={value.enabled}
          disabled={!value.enabled && (permission === "unsupported" || permission === "denied")}
          onChange={(e) => void toggle(e.target.checked)}
          className="h-4 w-4 shrink-0 accent-[#1683FF]"
        />
      </label>

      {permission === "unsupported" && (
        <p className="text-[var(--text-muted)]">
          当前地址或浏览器不支持系统通知（手机通过局域网访问时就是这样）。TA 的消息仍会在页面里显示未读。
        </p>
      )}
      {permission === "denied" && (
        <p className="text-[var(--text-muted)]">
          浏览器已禁止这个网址发通知。请在地址栏左侧的网站设置里改为允许，再刷新页面。
        </p>
      )}

      {value.enabled && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span>免打扰</span>
            {hourSelect("免打扰开始", "quietStart")}
            <span>到</span>
            {hourSelect("免打扰结束", "quietEnd")}
            <span className="text-[var(--text-muted)]">
              {value.quietStart === value.quietEnd ? "没有设免打扰；" : ""}凌晨 2 点到 7 点始终不发
            </span>
          </div>
          <label className="flex flex-wrap items-center gap-2">
            <span>每天最多</span>
            <select
              value={value.dailyMax}
              onChange={(e) => patch({ dailyMax: Number(e.target.value) })}
              className={selectClass}
            >
              {Array.from({ length: BACKGROUND_NOTIFY_MAX }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n} 条
                </option>
              ))}
            </select>
            <span className="text-[var(--text-muted)]">所有角色加起来算</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={value.hideBody}
              onChange={(e) => patch({ hideBody: e.target.checked })}
              className="h-4 w-4 accent-[#1683FF]"
            />
            通知里不显示消息内容
          </label>
          {permission === "default" && (
            <button type="button" onClick={() => void askPermission()} className={selectClass}>
              允许这个浏览器弹通知
            </button>
          )}
          {permission === "granted" && (
            <button type="button" onClick={sendTest} className={selectClass}>
              发一条试试
            </button>
          )}
          {testMsg && (
            <p role="status" className="text-[var(--text-muted)]">
              {testMsg}
            </p>
          )}
        </>
      )}
    </div>
  );
}
