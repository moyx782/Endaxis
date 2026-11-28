import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it } from 'vitest';

it('从自然语言所用的中文目录解析技能，试跑两版并保留原轴', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'endaxis-mcp-'));
  const client = new Client({ name: 'test', version: '1' });
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        cwd: workspace,
        args: [fileURLToPath(new URL('./server.mjs', import.meta.url)), workspace],
      }),
    );
    const [operator] = await call('operator_catalog', { query: '佩丽卡' });
    expect(operator.groups.map(group => group.key)).toContain('battleSkill');
    const base = await call('trial_timeline', {
      team: [operator.slug],
      durationFrames: 210,
      actions: [0, 1].map(startFrame => ({
        trackIndex: 0,
        startFrame,
        skillGroupKey: 'battleSkill',
      })),
      outputFile: 'base.json',
    });
    expect(base.availabilityDiagnostics.flatMap(d => d.reasons)).toContain(
      'skillInterruptUnavailable',
    );
    const original = await readFile(join(workspace, 'base.json'), 'utf8');
    const next = await call('trial_timeline', {
      file: 'base.json',
      windowSeconds: 5,
      moves: [{ castId: base.casts[1].id, startFrame: 30 }],
      outputFile: 'next.json',
    });
    expect(next.outputWindow.frames).toBe(150);
    expect(next.outputWindow.total).toBe(
      next.outputWindow.hits.reduce((sum, hit) => sum + hit.value, 0),
    );
    const { states } = await call('state_skill_advice', { file: 'next.json' });
    expect(states.length).toBeGreaterThan(0);
    const advice = await call('state_skill_advice', { file: 'next.json', stateId: states[0].id });
    expect(advice.decisionFrame).toBe(states[0].intervals[0].start + 1);
    expect(advice.results.length).toBeGreaterThan(0);
    expect(next.availabilityDiagnostics).toEqual([]);
    expect(next.totalDamage).toBeGreaterThan(base.totalDamage);
    expect((await call('trial_timeline', { file: 'next.json' })).totalDamage).toBe(
      next.totalDamage,
    );
    expect(
      (await call('read_timeline', { file: 'next.json' })).scenarios[0].tracks[0].casts[1]
        .placement,
    ).toEqual({ startFrame: 30 });
    expect((await call('read_timeline', {})).files).toEqual(['base.json', 'next.json']);
    await expect(
      call('trial_timeline', { file: 'base.json', outputFile: 'base.json' }),
    ).rejects.toThrow();
    await expect(call('read_timeline', { file: '../base.json' })).rejects.toThrow();
    expect(await readFile(join(workspace, 'base.json'), 'utf8')).toBe(original);
  } finally {
    await client.close();
    await rm(workspace, { recursive: true, force: true });
  }
}, 90000);
