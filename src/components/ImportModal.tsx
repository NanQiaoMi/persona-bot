"use client";

import ImportChatWizard from "@/components/persona/import/ImportChatWizard";

interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (result: { slug: string; name: string }) => void;
}

export default function ImportModal({
  isOpen,
  onClose,
  onSuccess,
}: ImportModalProps) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center md:p-4 bg-[var(--surface-overlay,rgba(15,15,20,0.45))] backdrop-blur-sm animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="导入聊天记录"
        className="w-full h-dvh md:h-auto md:max-h-[90dvh] md:max-w-2xl flex flex-col rounded-none md:rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-secondary)] text-[var(--text-primary)] shadow-[var(--popover-shadow,0_20px_50px_rgba(0,0,0,0.22))] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <ImportChatWizard
          variant="modal"
          onClose={onClose}
          onSuccess={onSuccess}
        />
      </div>
    </div>
  );
}
