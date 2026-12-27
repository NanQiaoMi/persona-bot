import GrokWorkspace from "@/components/workspace/GrokWorkspace";

/** 页面拿到的 slug 是网址里编码过的样子；不还原的话，中文名的角色会查不到、一直停在加载中 */
function decodeSlug(slug: string): string {
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}

export default async function ChatPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <GrokWorkspace initialSlug={decodeSlug(slug)} />;
}
