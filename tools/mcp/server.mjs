import { constants } from 'node:fs';
import { link, mkdir, open, readdir, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workspace = resolve(process.argv[2] ?? join(root, '.local', 'timelines'));
await mkdir(workspace, { recursive: true });
const vite = await createServer({
  root,
  configFile: false,
  logLevel: 'silent',
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
const api = () => vite.ssrLoadModule('/tools/mcp/timeline.js');
const mcp = new McpServer(
  { name: 'endaxis', version: '1.0.0' },
  {
    instructions:
      '先查干员和技能，有原轴先读取并试跑基线。按用户想法迭代试跑，结合实际起手帧和三类诊断比较同等配置下的结果。强制释放可能仍造成伤害，检查诊断后再推荐。选定方案后另存 JSON。',
  },
);
const filename = z
  .string()
  .min(1)
  .refine(
    name =>
      basename(name) === name &&
      !name.includes('\\') &&
      !name.includes('\0') &&
      /\.json$/i.test(name),
    '填写排轴目录内的 JSON 文件名',
  );
async function load(name) {
  const file = await open(
    join(workspace, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await file.stat()).isFile()) throw new Error('需要普通 JSON 文件');
    return (await api()).parseProject(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
}
async function save(name, document) {
  const staging = join(workspace, '.' + randomUUID() + '.tmp');
  try {
    await writeFile(staging, document, { flag: 'wx', mode: 0o600 });
    await link(staging, join(workspace, name));
  } finally {
    await unlink(staging).catch(e => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
}
function tool(name, description, inputSchema, handler) {
  mcp.registerTool(name, { description, inputSchema }, async args => {
    try {
      const result = await handler(args);
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message ?? String(error) }] };
    }
  });
}
tool(
  'operator_catalog',
  '不传 query 列出干员；传中文名或 slug 查询技能组、单段技能及变体。可传原轴文件查询自定义干员。',
  { query: z.string().optional(), file: filename.optional() },
  async ({ query, file }) => (await api()).catalog(query, file ? await load(file) : undefined),
);
tool(
  'read_timeline',
  '不传文件名可列出排轴目录中的 JSON；传文件名读取各方案的配装、技能块、战斗条件与标记。',
  { file: filename.optional() },
  async ({ file }) => {
    if (file) return (await api()).inspectProject(await load(file));
    const entries = await readdir(workspace, { withFileTypes: true });
    return {
      workspace,
      files: entries
        .filter(entry => entry.isFile() && /\.json$/i.test(entry.name))
        .map(entry => entry.name)
        .sort(),
    };
  },
);
tool(
  'trial_timeline',
  '新建或从已有文件试排并调用编辑器模拟。无修改时跑基线。每秒 30 帧，轨道 0—3。返回实际起手、伤害及诊断。传 outputFile 可将本次试排另存为可导入的项目。',
  {
    file: filename.optional(),
    scenarioId: z.string().optional(),
    team: z
      .array(z.string())
      .min(1)
      .max(4)
      .optional()
      .describe(
        '仅新建时使用，按轨道顺序提供干员 slug。默认编辑器养成、无配装、初始终结技能量为零。',
      ),
    windowSeconds: z
      .number()
      .positive()
      .optional()
      .describe('计算最佳输出窗口；例如 5 秒。取最近整数帧，右端不包含。'),
    windowMeasure: z
      .enum(['value', 'actualDamage'])
      .optional()
      .describe('value 为结算伤害，actualDamage 为实际扣血。默认 value。'),
    durationFrames: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('仅新建时设置方案时长，省略时使用编辑器默认值。'),
    actions: z
      .array(
        z.object({
          trackIndex: z.number().int().min(0).max(3),
          startFrame: z.number().int(),
          skillGroupKey: z.string(),
          skillKey: z.string().optional(),
          variantKey: z.string().optional(),
        }),
      )
      .optional(),
    moves: z.array(z.object({ castId: z.string(), startFrame: z.number().int() })).optional(),
    removeCastIds: z.array(z.string()).optional(),
    outputFile: filename.optional(),
  },
  async args => {
    const { document, report } = await (
      await api()
    ).trial(args, args.file ? await load(args.file) : undefined);
    if (args.outputFile) await save(args.outputFile, document);
    return { ...report, outputPath: args.outputFile && join(workspace, args.outputFile) };
  },
);
tool(
  'state_skill_advice',
  '给出某个实际战斗状态下的下一步技能建议。先传文件查看已出现的状态，再传 stateId（可选 occurrence，从 1 开始）对比各干员的一次操作与维持原轴。',
  {
    file: filename,
    scenarioId: z.string().optional(),
    stateId: z.string().optional(),
    occurrence: z.number().int().positive().optional(),
  },
  async args => (await api()).stateAdvice(await load(args.file), args),
);
const transport = new StdioServerTransport();
await mcp.connect(transport);
process.stdin.once('end', () => {
  void vite.close();
});
