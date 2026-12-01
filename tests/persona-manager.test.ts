import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PersonaManager } from '@/lib/persona/manager';
import { EmotionEngine } from '@/lib/emotion/engine';
import { createDefaultEmotionVector } from '@/lib/emotion/vector';

const MD = '# 测试角色\n温柔、爱笑';
const MINUTE = 60_000;

describe('PersonaManager', () => {
  let manager: PersonaManager;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
    // 每个用例用独立实例，不依赖模块级单例 personaManager 的状态
    manager = new PersonaManager();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('首次切换创建上下文并设为当前激活角色', async () => {
    const ctx = await manager.switchPersona('u1', 'lu-xi', '陆汐', MD);
    expect(ctx).toMatchObject({ slug: 'lu-xi', name: '陆汐' });
    expect(ctx.emotionEngine).toBeInstanceOf(EmotionEngine);
    expect(manager.getActivePersona('u1')).toBe(ctx);
  });

  it('传入已保存的情绪状态时从该状态恢复', async () => {
    const saved = { current: { ...createDefaultEmotionVector(), pleasure: 0.66, arousal: -0.2 } };
    const ctx = await manager.switchPersona('u1', 'lu-xi', '陆汐', MD, saved);
    expect(ctx.emotionEngine.getCurrentState()).toMatchObject({ pleasure: 0.66, arousal: -0.2 });
  });

  it('A → B → A：切回时从池里取回原来的上下文，情绪不丢', async () => {
    const a = await manager.switchPersona('u1', 'a', 'A', MD);
    await manager.switchPersona('u1', 'b', 'B', MD);
    const back = await manager.switchPersona('u1', 'a', 'A', MD);
    expect(back).toBe(a);
    expect(manager.getActivePersona('u1')).toBe(a);
  });

  it('对同一角色连续切换两次复用当前上下文，情绪不被重置、不进池', async () => {
    const first = await manager.switchPersona('u1', 'a', 'A', MD);
    first.emotionEngine.processEvent({ type: 'message', content: '太好了，谢谢你！', sender: 'user', timestamp: new Date() });
    const moodBefore = first.emotionEngine.getCurrentState();

    vi.advanceTimersByTime(MINUTE);
    const second = await manager.switchPersona('u1', 'a', 'A', MD);

    expect(second).toBe(first);
    expect(second.emotionEngine.getCurrentState()).toEqual(moodBefore);
    expect(second.lastActivity.getTime()).toBe(Date.now());
    expect(manager.getUserPersonas('u1')).toEqual(['a']);
  });

  it('不同用户切到同一 slug 时各自独立', async () => {
    const mine = await manager.switchPersona('u1', 'a', 'A', MD);
    const theirs = await manager.switchPersona('u2', 'a', 'A', MD);
    expect(theirs).not.toBe(mine);
  });

  it('getUserPersonas 列出激活和池里的角色，不重复，用户之间互不影响', async () => {
    await manager.switchPersona('u1', 'a', 'A', MD);
    await manager.switchPersona('u1', 'b', 'B', MD);
    await manager.switchPersona('u2', 'c', 'C', MD);

    expect(manager.getUserPersonas('u1')).toEqual(['b', 'a']);
    expect(manager.getUserPersonas('u2')).toEqual(['c']);
    expect(manager.getUserPersonas('nobody')).toEqual([]);
  });

  it('池满 10 个后淘汰最久未活动的角色', async () => {
    for (let i = 0; i <= 11; i++) {
      await manager.switchPersona('u1', `p${i}`, `P${i}`, MD);
      vi.advanceTimersByTime(MINUTE);
    }
    // 激活 p11；p0..p10 依次入池，第 11 个入池时 p0 被淘汰
    const list = manager.getUserPersonas('u1');
    expect(list).toHaveLength(11);
    expect(list[0]).toBe('p11');
    expect(list).not.toContain('p0');
    expect(list).toContain('p1');
  });

  it('cleanupInactive 清掉超时的池内角色，保留未超时的和当前激活的', async () => {
    await manager.switchPersona('u1', 'old', 'Old', MD);
    vi.advanceTimersByTime(40 * MINUTE);
    await manager.switchPersona('u1', 'recent', 'Recent', MD);
    vi.advanceTimersByTime(MINUTE);
    await manager.switchPersona('u1', 'active', 'Active', MD);

    manager.cleanupInactive(30);

    expect(manager.getUserPersonas('u1')).toEqual(['active', 'recent']);
    expect(manager.getActivePersona('u1')?.slug).toBe('active');
  });
});
