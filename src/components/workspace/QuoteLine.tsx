import type { MessageQuote } from "@/lib/storage/types";

/** 气泡里被引用的那句 */
export default function QuoteLine({ quote, className = "" }: { quote: MessageQuote; className?: string }) {
  return (
    <div
      className={`mb-1.5 max-w-full truncate border-l-2 pl-2.5 text-[12px] ${className}`}
      title={`「${quote.name}：${quote.text}」`}
    >
      {`「${quote.name}：${quote.text}」`}
    </div>
  );
}
