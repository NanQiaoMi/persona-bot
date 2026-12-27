/**
 * 浏览器检查用的环境：模拟网关 + 正式构建的应用 + 临时数据目录（退出时删掉）。
 * 不读写项目里的 exes/ 与 .data/，也不消耗模型调用。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APP_PORT, GATEWAY_PORT, GATEWAY_URL } from './ports.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'personabot-e2e-'));
const off = { enabled: false, dailyMax: 0 };
fs.mkdirSync(path.join(dataRoot, '.data'));
fs.writeFileSync(
  path.join(dataRoot, '.data', 'settings.json'),
  JSON.stringify({
    llmBaseUrl: `${GATEWAY_URL}/v1`,
    llmModel: 'mock',
    defaultThinkMode: false,
    defaultDeepSearch: false,
    backgroundLimits: { moments: off, world: off, memory: off, photoNote: off },
  })
);

const blocked = [];
/** 被应用中途断开的流式回复数，用来确认「停止」真的停了模型 */
let aborted = 0;
let replies = 0;
/** 最近一次回复用的模型和密钥，用来确认设置真的生效 */
let last = null;

const readBody = async (req) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
};

/** 回答里带上最后一句话和序号，方便认出是哪一次生成的；带图时说明收到了图 */
function answer(messages) {
  const last = messages.findLast((m) => m.role === 'user')?.content ?? '';
  const parts = Array.isArray(last) ? last : [{ type: 'text', text: last }];
  const text = parts.find((p) => p.type === 'text')?.text ?? '';
  const image = parts.some((p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/'));
  replies += 1;
  // 群聊里每行是「名字：内容」，只学最后那句话；带上名字会被当成点名，群友就一直互相接话
  const said = text.split('\n').at(-1).split('：').at(-1).replace(/第\d+次回答 /g, '');
  return { text, reply: `第${replies}次回答 ${image ? '看到图了 ' : ''}${said}` };
}

const gateway = http.createServer(async (req, res) => {
  const json = (data) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  const body = await readBody(req);
  if (req.url === '/blocked') {
    blocked.push(body);
    return json({});
  }
  if (req.url === '/stats') return json({ blocked, aborted, last });
  if (req.url === '/v1/models') return json({ data: [{ id: 'mock' }] });
  if (req.url !== '/v1/chat/completions') {
    res.writeHead(404);
    return res.end('{}');
  }
  const { stream, model, messages } = JSON.parse(body);
  if (!stream) {
    // 相处回顾里的一句话；其他后台整理一律回空
    const recap = JSON.stringify(messages).includes('回顾这个月的话');
    return json({ choices: [{ message: { content: recap ? '这个月你来得挺勤' : '{}' } }] });
  }

  last = { model, key: req.headers.authorization ?? '' };
  const { text, reply } = answer(messages);
  const send = (content) => res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  send(reply);
  if (!text.includes('慢慢说')) return res.end('data: [DONE]\n\n');
  // 一直不说完，直到对方断开
  const timer = setInterval(() => send('嗯'), 200);
  res.on('close', () => {
    clearInterval(timer);
    aborted += 1;
  });
});

gateway.listen(GATEWAY_PORT, '127.0.0.1', () => {
  const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(APP_PORT)], {
    cwd: path.dirname(here),
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_OPTIONS: `--import=${pathToFileURL(path.join(here, 'block-outside.mjs')).href}`,
      NEXT_TELEMETRY_DISABLED: '1',
      PERSONABOT_DATA_ROOT: dataRoot,
      LLM_BASE_URL: `${GATEWAY_URL}/v1`,
      // 留空而不是删掉：否则 Next 会从 .env 里补上你的真实配置
      LLM_API_KEY: '',
      LLM_MODEL: 'mock',
      IMAGE_MODEL: 'mock',
      TAVILY_API_KEY: '',
      SERPER_API_KEY: '',
      SEARCH_GATEWAY_URL: '',
      PERSONABOT_ACCESS_CODE: '',
    },
  });
  const stop = () => app.kill();
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  app.on('exit', (code) => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    process.exit(code ?? 0);
  });
});
