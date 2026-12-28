# PersonaBot 演示视频（纯动画 · 踩点版）

用 Remotion 写的动画短片，约 51 秒，不依赖应用运行。配乐是代码合成的 120 BPM 电子流行曲，没有版权问题。所有切镜头、气泡弹出、字幕砸下都踩在鼓点上。团子用的是应用里真实的吉祥物轮廓和配色。

输出横版（B站）、竖版（抖音 / 小红书），以及两张封面。

## 节奏表（120 BPM，1 小节 = 2 秒）

| 段落 | 小节 | 内容 |
|---|---|---|
| hook | 3 | 凌晨两点，夏柚连发三条消息；大字「在催我打游戏」 |
| logo | 2 | 鼓点进入，团子飞入登场 |
| think | 3 | 内心戏：先偷听心声，再嘴硬安慰 |
| sulk | 3 | 「懒得理你」→「哦。」，那一小节音乐骤停、画面变灰；奶茶哄好后音乐回来 |
| photo | 2 | 鹿汐现拍现发（照片为 gpt-image-2.6 实际生成） |
| search | 2 | 陈野联网现查，毒舌推荐 |
| group | 3 | 群聊互相抬杠 |
| create | 2 | 一句话造室友，五步蒸馏逐个点亮，早早蹦出来 |
| memory | 2 | 共同记忆到时间，沈知意主动来问面试 |
| outro | 3 | 全员踩拍跳舞，最后一拍定格 |

## 目录

| 路径 | 作用 |
|---|---|
| `remotion/beat.ts` | **节拍网格**：段落和小节数，配乐与画面共用；调整节奏只改这里 |
| `remotion/scenes.tsx` | 10 个段落的动画与台词 |
| `remotion/kit.tsx` | 素材库：团子、背景、卡点字幕、聊天窗口、贴纸、转场 |
| `remotion/Video.tsx` | 总装：段落、甩屏转场、配乐 |
| `remotion/mascot-shapes.ts` | 吉祥物轮廓（摘自应用的 `mascot-palette.ts`） |
| `scripts/gen-music.ts` | 合成配乐，输出 `public/music.wav` |
| `scripts/gen-sfx.ts` | 合成气泡、通知、转场音效 |
| `scripts/render-all.ts` | 渲染全部成片到 `out/` |

## 用法

```bash
cd demo-video && npm install
```

- 预览和调整：`npm run studio`（首次需要先运行一次 `npm run music && npm run sfx`）
- 渲染全部（会先生成配乐和音效）：`npm run render`

## 注意

- **macOS 13**：新版 Remotion 的渲染器需要 macOS 15，所以固定在 4.0.400，并用系统 Chrome 渲染。
- **改了 `beat.ts`**（段落或小节数）之后要重新生成配乐，`npm run render` 会自动处理。
