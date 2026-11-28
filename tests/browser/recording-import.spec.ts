import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from './helpers';
const video = fileURLToPath(new URL('./fixtures/pc-hud.mp4', import.meta.url));

test('从 PC 录屏识别血条和连携变化，校正时间后导入为独立方案', async ({ page }) => {
  await page.goto('/state-simulation');
  await page.getByRole('button', { name: '载入四干员示例' }).click();
  await expect(page.getByRole('button', { name: '试放并比较' })).toBeVisible();
  await page.getByRole('button', { name: '从录屏导入' }).click();
  await page.getByLabel('选择本地视频').setInputFiles(video);
  await page.getByLabel('战斗起点（视频秒）').fill('0.2');
  await page.getByRole('button', { name: '扫描画面' }).click();
  await expect(page.locator('.events button')).toHaveCount(2);
  await expect(page.locator('.events button').first()).toContainText('0.40s / 疑似 Boss 血条');
  await page.getByRole('button', { name: /1.00s.*连携转入冷却/ }).click();
  await expect(page.getByRole('button', { name: '生成录屏方案并模拟' })).toBeDisabled();
  const at = page.getByLabel('回看时间（秒）');
  await at.fill('1.2');
  await at.press('Tab');
  await page.getByRole('button', { name: '确认此刻的技能' }).click();
  await page.getByRole('button', { name: '生成录屏方案并模拟' }).click();
  await expect(page.getByText(/已确认 1 次操作/)).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出仿真排轴' }).click();
  const project = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  expect(project.scenarios).toHaveLength(2);
  expect(project.scenarios[0].tracks[0].skillCasts.length).toBeGreaterThan(1);
  expect(project.scenarios[1].tracks[0].skillCasts).toMatchObject([
    { source: { skillGroupKey: 'comboSkill' }, placement: { startFrame: 30 } },
  ]);
  expect(project.scenarios[1].battle.durationFrames).toBe(54);
});

test('独立打开录屏页可自选干员并回看补录', async ({ page }) => {
  await page.goto('/state-simulation');
  await page.getByRole('button', { name: '从录屏导入' }).click();
  await page.getByLabel('选择本地视频').setInputFiles(video);
  await page.getByLabel('施放干员 1', { exact: true }).selectOption('perlica');
  await expect(page.getByLabel('施放干员', { exact: true })).toContainText('佩丽卡');
  await page.getByRole('button', { name: '确认此刻的技能' }).click();
  await page.getByRole('button', { name: '生成录屏方案并模拟' }).click();
  await expect(page.getByText(/已确认 1 次操作，模拟中 1 次起手/)).toBeVisible();
});

test('可以框选参考图标，定位到视频中首次稳定出现的位置', async ({ page }) => {
  await page.goto('/state-simulation');
  await page.getByRole('button', { name: '从录屏导入' }).click();
  await page.getByLabel('选择本地视频').setInputFiles(video);
  const at = page.getByLabel('回看时间（秒）');
  await at.fill('0.7');
  await at.press('Tab');
  await expect
    .poll(() =>
      page
        .locator('video')
        .evaluate(el => el instanceof HTMLVideoElement && !el.seeking && el.currentTime > 0.65),
    )
    .toBe(true);
  await page.getByLabel('扫描 PC 队伍栏和顶部血条').uncheck();
  await page.getByRole('button', { name: '框选参考图标' }).click();
  const box = (await page.locator('.overlay').boundingBox())!;
  await page.mouse.move(box.x + (218 / 640) * box.width, box.y + (7 / 360) * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + (250 / 640) * box.width, box.y + (19 / 360) * box.height);
  await page.mouse.up();
  await page.getByRole('button', { name: '扫描画面' }).click();
  await expect(page.locator('.events button')).toHaveText(['0.40s / 参考图标出现']);
});
