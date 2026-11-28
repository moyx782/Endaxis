import { createEmptyProject } from '../../src/core/project/createProject';
import { createTimelineSampleScenario } from '../../src/ui/timeline/timelineSampleScenario';
import { expect, test } from './helpers';

test('导入双战技轴，核对 5 秒窗口、逐击状态、独立的释放与命中口径', async ({ page }) => {
  const project = createEmptyProject({ createdWith: 'browser-test' });
  const scenario = createTimelineSampleScenario();
  scenario.battle.durationFrames = 210;
  scenario.tracks[1] = null;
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
  await page.goto('/timeline');
  await page.locator('.project-file-input').setInputFiles({
    name: 'two-skills.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(project)),
  });
  const dialog = page.getByRole('dialog', { name: '导入项目内容' });
  await dialog.getByRole('radio', { name: '完整覆盖' }).click();
  await dialog.getByRole('button', { name: '确认完整覆盖' }).click();
  await expect(page.locator('.timeline-action-block')).toHaveCount(2);
  await page.getByRole('button', { name: '分析', exact: true }).click();
  const panel = page.locator('.output-window');
  await expect(panel.locator('.hit')).toHaveCount(3);
  await expect(panel.locator('small').first()).toContainText('[0, 150)f');
  await panel.locator('.hit summary').last().click();
  await expect(panel.locator('.hit[open]')).toContainText('buff_common_pulse_pulse_triggered');
  await panel.getByRole('spinbutton').fill('0.0333333');
  await expect(panel.locator('.hit')).toHaveCount(1);
  await expect(panel.locator('.metrics dd').last()).toHaveText('0');
  await panel.getByRole('combobox').selectOption('actualDamage');
  await panel.getByRole('spinbutton').fill('8');
  await expect(panel.getByRole('status')).toContainText('完整窗口');
  await panel.getByRole('spinbutton').fill('5');
  await expect(panel.locator('.hit')).toHaveCount(3);
});

test.describe('手机分析入口', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36',
    hasTouch: true,
    viewport: { width: 420, height: 850 },
  });
  test('从手机分析页打开窗口并显示空轴', async ({ page }) => {
    await page.goto('/timeline');
    await page.locator('.mobile-bottom-nav').getByRole('button', { name: '分析' }).click();
    await page.getByRole('button', { name: '最佳输出窗口' }).click();
    await expect(page.locator('.output-window')).toContainText('当前区间没有对敌伤害回执');
  });
});
