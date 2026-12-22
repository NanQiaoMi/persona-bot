"use client";

import { useState } from "react";
import AppMark from "@/components/brand/AppMark";

export default function AccessForm({
  nextPath,
  configured,
}: {
  nextPath: string;
  configured: boolean;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (data.success) {
        window.location.replace(nextPath);
        return;
      }
      setError(data.error || "验证失败，请重试");
      if (res.status === 401) setCode("");
    } catch {
      setError("连不上电脑，请确认手机和电脑在同一个 Wi-Fi");
    }
    setLoading(false);
  };

  return (
    <main className="min-h-dvh flex items-center justify-center px-5 py-10">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center text-center mb-6">
          <AppMark size={48} />
          <h1 className="mt-4 text-xl font-semibold text-[var(--text-primary)]">
            {configured ? "输入访问口令" : "只能在本机打开"}
          </h1>
          <p className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">
            {configured
              ? "口令显示在电脑启动 PersonaBot 的终端里，输一次记住 90 天。"
              : "要用手机访问，请在电脑上改用 npm run dev:lan 启动，再打开终端里显示的地址。"}
          </p>
        </div>
        {configured && (
          <form onSubmit={handleSubmit} className="space-y-3">
            <input
              type="password"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-label="访问口令"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "access-error" : undefined}
              autoComplete="current-password"
              autoFocus
              required
              placeholder="访问口令"
              className="w-full h-12 px-4 rounded-2xl text-base text-[var(--text-primary)] bg-[var(--surface-card)] border border-[var(--border-subtle)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-teal)]"
            />
            {error && (
              <p id="access-error" role="alert" className="text-sm text-red-500">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={loading || !code.trim()}
              className="w-full h-12 rounded-2xl text-base font-medium bg-[var(--text-primary)] text-[var(--surface-canvas)] disabled:opacity-40"
            >
              {loading ? "验证中…" : "进入"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
