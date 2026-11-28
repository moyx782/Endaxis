import { readFile } from 'node:fs/promises';
import { createEmptyProject } from '../../src/core/project/createProject';
import { createTimelineSampleScenario } from '../../src/ui/timeline/timelineSampleScenario';
import { test, expect } from './helpers';

function fixture() {
  const project = createEmptyProject({ createdWith: 'browser' });
  const scenario = createTimelineSampleScenario();
  scenario.name = '状态试放测试';
  scenario.battle.durationFrames = 210;
  scenario.tracks[0]!.skillCasts = [0, 30].map((startFrame, i) => ({
    id: 'cast:' + i,
    source: {
      kind: 'operatorSkill',
      skillGroupKey: 'battleSkill',
      skillKey: 'chr_0004_pelica_normal_skill',
      action: 'battleSkill',
    },
    placement: { startFrame },
  }));
  project.scenarios = [scenario];
  project.activeScenarioId = scenario.id;
  return {
    name: 'source.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(project)),
  };
}

test('时间轴另开独立仿真页，采用、导出和撤销均保留原轴', async ({ page }) => {
  await page.goto('/timeline');
  await page.locator('.project-file-input').setInputFiles(fixture());
  const dialog = page.getByRole('dialog', { name: '导入项目内容' });
  await dialog.getByRole('radio', { name: '完整覆盖' }).click();
  await dialog.getByRole('button', { name: '确认完整覆盖' }).click();
  const blocks = await page.locator('.timeline-action-block').count();
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: '状态仿真' }).click();
  const tab = await popup;
  await expect(tab).toHaveURL(/state-simulation/);
  await expect(page).toHaveURL(/timeline/);
  await expect(tab.getByRole('heading', { name: '状态仿真' })).toBeVisible();
  await expect(tab.locator('.project select option:checked')).toHaveText('状态试放测试');
  await tab.getByRole('button', { name: '试放并比较' }).click();
  await expect(tab.locator('.recommendation')).toBeVisible();
  await tab.getByRole('button', { name: '采用并继续' }).first().click();
  await expect(tab.locator('.steps li')).toHaveCount(1);
  await expect(tab.getByRole('button', { name: '试放并比较' })).toBeVisible();
  const download = tab.waitForEvent('download');
  await tab.getByRole('button', { name: '导出仿真排轴' }).click();
  const downloaded = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  expect(downloaded.scenarios[0].tracks).not.toEqual(
    JSON.parse(fixture().buffer.toString()).scenarios[0].tracks,
  );
  await tab.getByRole('button', { name: '撤销上一步' }).click();
  await expect(tab.locator('.steps')).toHaveCount(0);
  await expect(page.locator('.timeline-action-block')).toHaveCount(blocks);
});

test('手机直接访问可导入文件并试算', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/state-simulation');
  await expect(page.getByRole('button', { name: '导入排轴文件' })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles(fixture());
  await page.getByRole('button', { name: '试放并比较' }).click();
  await expect(page.locator('.recommendation')).toBeVisible();
  expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('示例可直接进行连续两次状态决策', async ({ page }) => {
  await page.goto('/state-simulation');
  await page.getByRole('button', { name: '载入四干员示例' }).click();
  await page.getByRole('button', { name: '试放并比较' }).click();
  await expect(page.locator('.recommendation')).toContainText('202.64');
  await page.getByRole('button', { name: '采用并继续' }).first().click();
  await expect(page.locator('.steps li')).toHaveCount(1);
  await page.getByRole('button', { name: '试放并比较' }).click();
  await page.getByRole('button', { name: '采用并继续' }).first().click();
  await expect(page.locator('.steps li')).toHaveCount(2);
  const frames = await page.locator('.steps li small').allTextContents();
  expect(parseInt(frames[1]!)).toBeGreaterThan(parseInt(frames[0]!));
});
