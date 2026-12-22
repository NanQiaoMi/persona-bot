import { useEffect, useState } from "react";

/** 深色 / 浅色主题，记在本机浏览器 */
export function useWorkspaceTheme() {
  const [theme, setTheme] = useState<"dark" | "light">("light");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = window.localStorage.getItem("personabot-theme");
    if (saved === "dark" || saved === "light") {
      document.documentElement.setAttribute("data-theme", saved);
      queueMicrotask(() => setTheme(saved));
    }
  }, []);

  const handleToggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", next);
    }
    if (typeof window !== "undefined") {
      window.localStorage.setItem("personabot-theme", next);
    }
  };

  return { handleToggleTheme, theme };
}
