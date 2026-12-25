"use client";

import { useEffect, useRef, useState } from "react";
import { thumbUrl } from "@/lib/media/thumb-url";
import { MY_MOMENT_LIMIT, type MyMomentView } from "@/lib/persona/moment-view";
import type { PersonaSummary } from "@/lib/storage/types";
import { PhotoError, uploadPhoto } from "@/lib/ui/photo";

const PILL =
  "h-8 pointer-coarse:h-10 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)]/90 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-interactive focus-ring cursor-pointer whitespace-nowrap inline-flex items-center disabled:opacity-50 disabled:cursor-default";
const NAME = "font-medium text-[#576b95] dark:text-[#8fb0e6]";

async function send(body: object) {
  const res = await fetch("/api/my-moments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!data?.success) throw new Error(data?.error || "没有成功，请再试一次");
  return data;
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** 我的朋友圈：发一条、选谁能看，看 TA 们的点赞和评论并回复 */
export default function MyMomentsPanel({
  personas,
  refreshKey,
  onClose,
}: {
  /** 可以选来看的角色（不含主控） */
  personas: PersonaSummary[];
  /** 变了就重新加载：有新的点赞或评论 */
  refreshKey: number;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [posts, setPosts] = useState<MyMomentView[] | null>(null);
  const [draft, setDraft] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  /** null 表示所有角色 */
  const [picked, setPicked] = useState<string[] | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [replyTo, setReplyTo] = useState<{ postId: string; slug: string; name: string } | null>(null);
  const [reply, setReply] = useState("");
  const [replying, setReplying] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    fetch("/api/my-moments", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (ignore) return;
        if (!data?.success) throw new Error("load failed");
        setPosts(data.posts);
      })
      .catch(() => {
        if (!ignore) setNotice({ text: "没加载出来，关掉再打开试试", error: true });
      });
    return () => {
      ignore = true;
    };
  }, [refreshKey]);

  const run = async (task: () => Promise<void>) => {
    setNotice(null);
    try {
      await task();
    } catch (err) {
      setNotice({ text: err instanceof Error && err.message ? err.message : "没有成功，请再试一次", error: true });
    }
  };

  const attach = async (file: File) => {
    setPhotoBusy(true);
    await run(async () => {
      try {
        setPhoto(await uploadPhoto(file));
      } catch (err) {
        throw err instanceof PhotoError ? err : new Error("照片没处理好，请再试一次");
      }
    });
    setPhotoBusy(false);
  };

  const publish = async () => {
    setPublishing(true);
    await run(async () => {
      const { post } = await send({ action: "publish", content: draft, imageUrl: photo, visibleTo: picked ?? "all" });
      setPosts((prev) => [post, ...(prev ?? [])]);
      setDraft("");
      setPhoto(null);
      setNotice({ text: "发出去了。能看到的人会陆续来看，开着页面就能收到" });
    });
    setPublishing(false);
  };

  const submitReply = async () => {
    if (!replyTo || !reply.trim() || replying) return;
    setReplying(true);
    await run(async () => {
      const { post, replied } = await send({ action: "reply", id: replyTo.postId, slug: replyTo.slug, content: reply });
      setPosts((prev) => prev && prev.map((p) => (p.id === post.id ? post : p)));
      setReply("");
      setReplyTo(null);
      if (!replied) setNotice({ text: `已回复，${replyTo.name} 这次没有接话` });
    });
    setReplying(false);
  };

  const remove = (id: string) =>
    run(async () => {
      await send({ action: "delete", id });
      setPosts((prev) => prev && prev.filter((p) => p.id !== id));
      setConfirmDelete(null);
      setNotice({ text: "已删除" });
    });

  const nameOf = (slug: string) => personas.find((p) => p.slug === slug)?.name ?? "已删除的角色";
  const toggle = (slug: string) =>
    setPicked((prev) => (prev ?? []).includes(slug) ? (prev ?? []).filter((s) => s !== slug) : [...(prev ?? []), slug]);

  return (
    <dialog
      ref={dialogRef}
      aria-label="我的朋友圈"
      onCancel={(e) => {
        // 选照片时点取消也会冒泡成 cancel，只认对话框自己的
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-transparent p-0 backdrop:bg-black/35 sm:m-auto sm:h-[min(760px,86dvh)] sm:w-[560px]"
    >
      <div className="flex h-full flex-col overflow-hidden bg-[var(--surface-card)] text-[var(--text-primary)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:rounded-[22px] sm:border sm:border-[var(--border-hairline)]">
        <div className="flex items-center gap-2 px-5 pt-4 pb-3">
          <h2 className="min-w-0 flex-1 text-[15px] font-semibold tracking-[-0.015em]">我的朋友圈</h2>
          <button type="button" className={PILL} onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-5">
          <textarea
            aria-label="朋友圈内容"
            value={draft}
            maxLength={MY_MOMENT_LIMIT}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            placeholder="这一刻的想法…"
            className="w-full resize-y rounded-[14px] border border-[var(--border-hairline)] bg-[var(--surface-panel,var(--bg-secondary))] px-4 py-3 text-[16px] sm:text-[13.5px] leading-relaxed placeholder:text-[var(--text-muted)] focus-ring"
          />
          {photo && (
            <div className="mt-2 flex items-end gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thumbUrl(photo)} alt="要发的照片" className="h-24 w-24 rounded-xl object-cover" />
              <button type="button" className={PILL} onClick={() => setPhoto(null)}>
                移除照片
              </button>
            </div>
          )}
          <fieldset className="mt-3">
            <legend className="text-[12px] text-[var(--text-muted)]">谁可以看</legend>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
              <label className="flex h-8 cursor-pointer items-center gap-1.5">
                <input type="radio" name="moment-audience" checked={picked === null} onChange={() => setPicked(null)} className="accent-[var(--accent-teal)]" />
                所有角色
              </label>
              <label className="flex h-8 cursor-pointer items-center gap-1.5">
                <input type="radio" name="moment-audience" checked={picked !== null} onChange={() => setPicked([])} className="accent-[var(--accent-teal)]" />
                只给选中的人看
              </label>
            </div>
            {picked && (
              <div className="mt-1 flex max-h-32 flex-wrap gap-x-4 gap-y-1 overflow-y-auto text-[13px]">
                {personas.map((p) => (
                  <label key={p.slug} className="flex h-8 cursor-pointer items-center gap-1.5">
                    <input type="checkbox" checked={picked.includes(p.slug)} onChange={() => toggle(p.slug)} className="h-4 w-4 accent-[var(--accent-teal)]" />
                    {p.name}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              aria-label="选择照片"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void attach(file);
              }}
            />
            <button type="button" className={PILL} disabled={photoBusy} onClick={() => fileRef.current?.click()}>
              {photoBusy ? "正在处理照片…" : photo ? "换一张照片" : "加一张照片"}
            </button>
            <button
              type="button"
              className={`${PILL} bg-[var(--text-primary)]! text-[var(--bg-primary)]!`}
              disabled={publishing || photoBusy || (!draft.trim() && !photo) || picked?.length === 0}
              onClick={() => void publish()}
            >
              {publishing ? "正在发…" : "发表"}
            </button>
            {picked?.length === 0 && <span className="text-[12px] text-[var(--text-muted)]">先选至少一个人</span>}
          </div>
          <p role={notice?.error ? "alert" : "status"} className={`mt-2 min-h-[18px] text-[12px] ${notice?.error ? "text-rose-500" : "text-[var(--text-muted)]"}`}>
            {notice?.text}
          </p>

          {!posts && !notice && <p className="py-8 text-center text-[13px] text-[var(--text-muted)]">正在加载…</p>}
          {posts?.length === 0 && <p className="py-8 text-center text-[13px] text-[var(--text-muted)]">还没发过。发一条，看看谁会来</p>}
          <ul>
            {posts?.map((post) => (
              <li key={post.id} className="border-t border-[var(--border-hairline)] py-4">
                {post.content && <p className="text-[13.5px] leading-relaxed whitespace-pre-wrap break-words">{post.content}</p>}
                {post.imageUrl && (
                  <a href={post.imageUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block rounded-xl focus-ring">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={thumbUrl(post.imageUrl)} alt="我发的照片" loading="lazy" className="max-h-56 max-w-full rounded-xl object-cover" />
                  </a>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--text-muted)]">
                  <span className="tabular-nums">{formatDay(post.createdAt)}</span>
                  <span>{post.visibleTo === "all" ? "所有角色可见" : `仅 ${post.visibleTo.map(nameOf).join("、")} 可见`}</span>
                  <span className="ml-auto flex items-center gap-2">
                    {confirmDelete === post.id ? (
                      <>
                        <button type="button" className={`${PILL} text-rose-500!`} onClick={() => void remove(post.id)}>
                          确认删除
                        </button>
                        <button type="button" className={PILL} onClick={() => setConfirmDelete(null)}>
                          取消
                        </button>
                      </>
                    ) : (
                      <button type="button" className={PILL} onClick={() => setConfirmDelete(post.id)}>
                        删除
                      </button>
                    )}
                  </span>
                </div>
                {(post.likes.length > 0 || post.comments.length > 0) && (
                  <div className="mt-2 space-y-1 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] px-3 py-2 text-[12.5px] leading-relaxed">
                    {post.likes.length > 0 && (
                      <p className="break-words">
                        <span className="text-rose-400" aria-label="点赞">♥</span> <span className={NAME}>{post.likes.map((l) => l.name).join("、")}</span>
                      </p>
                    )}
                    {post.comments.map((c) => {
                      const line = (
                        <>
                          <span className={NAME}>{c.authorName}</span>
                          {c.replyToName && (
                            <>
                              <span className="text-[var(--text-muted)]"> 回复 </span>
                              <span className={NAME}>{c.replyToName}</span>
                            </>
                          )}
                          <span className="text-[var(--text-muted)]">：</span>
                          {c.content}
                        </>
                      );
                      return c.isUser || !c.authorSlug ? (
                        <p key={c.id} className="break-words">{line}</p>
                      ) : (
                        <button
                          key={c.id}
                          type="button"
                          title={`回复 ${c.authorName}`}
                          onClick={() => {
                            setReplyTo({ postId: post.id, slug: c.authorSlug!, name: c.authorName });
                            setReply("");
                          }}
                          className="block w-full rounded text-left break-words hover:bg-[var(--bg-hover)] focus-ring cursor-pointer pointer-coarse:py-1.5"
                        >
                          {line}
                        </button>
                      );
                    })}
                  </div>
                )}
                {replyTo?.postId === post.id && (
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      autoFocus
                      aria-label={`回复 ${replyTo.name}`}
                      value={reply}
                      maxLength={200}
                      disabled={replying}
                      placeholder={`回复 ${replyTo.name}…`}
                      onChange={(e) => setReply(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void submitReply();
                        }
                      }}
                      className="h-9 min-w-0 flex-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-panel,var(--bg-secondary))] px-4 text-[16px] sm:text-[13px] focus-ring"
                    />
                    <button type="button" className={PILL} disabled={!reply.trim() || replying} onClick={() => void submitReply()}>
                      {replying ? "正在回复…" : "发送"}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
        <p className="border-t border-[var(--border-hairline)] px-5 py-3 text-[11.5px] text-[var(--text-muted)]">
          看不到的角色不会提起。删除后也不再提，但聊天里已经聊过的话还在
        </p>
      </div>
    </dialog>
  );
}
