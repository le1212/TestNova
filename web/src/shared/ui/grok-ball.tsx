import { useEffect, useRef } from 'react';
import { GrokBall as GrokBallLib, type GrokBallEngine } from '../../vendor/grok-ball';

/** grok-ball 内置情绪库中常用的小球表情 ID（web/src/vendor/grok-ball） */
export const GROK_EMOTION = {
  standby: '02', // 待机放空
  curious: '03', // 好奇
  happy: '10', // 开心
  confused: '20', // 困惑
  surprised: '13', // 惊讶
  shy: '14', // 害羞
  angry: '21', // 生气
  awaitInput: '35', // 等待输入
  taskReceived: '31', // 接收任务
  thinking: '30', // 思考中
  agentBusy: '32', // 处理中忙碌
  done: '33', // 任务完成
  error: '34', // 出错
  network: '36', // 联网加载
} as const;

/** Agent 对话流的 AI 头像表情规则见 features/ai/model/emotion.ts（业务语义不留在 shared/ui）。 */

/* 撸球彩蛋相关情绪调为丝滑节奏：关闭随机自旋/弹跳小动作、延长过渡、放慢眼环轮换与眨眼。
 * 通过引擎公开的 config 热改写实现，vendor 文件保持原样；失败时静默回退引擎默认节奏。 */
const PET_SMOOTH_IDS: string[] = [GROK_EMOTION.happy, GROK_EMOTION.shy, GROK_EMOTION.surprised, GROK_EMOTION.angry];
try {
  const configs = JSON.parse(GrokBallLib.config.exportConfig()) as Array<Record<string, unknown>>;
  GrokBallLib.config.importConfig(configs.map((raw) => (
    PET_SMOOTH_IDS.includes(raw?.id as string)
      ? { ...raw, antics: false, transition: 620, poolMs: [4000, 7000], blinkMs: [4500, 8000] }
      : raw
  )));
} catch {
  // 配置结构变化时忽略，使用引擎默认节奏
}

interface GrokBallProps {
  /** 表情 ID，见 GROK_EMOTION 与 vendor/grok-ball 内置情绪库 */
  emotion: string;
  /** 渲染尺寸（px），SVG 撑满容器 */
  size?: number;
  className?: string;
  /** 轻量模式：跳过彩带等特效，适合按钮内的小尺寸场景 */
  lite?: boolean;
  /** 无障碍描述；不传则对读屏隐藏 */
  label?: string;
  /** 开启后小球视线跟随鼠标移动（引擎 setGaze），适合空态等大尺寸场景 */
  gaze?: boolean;
}

export function GrokBall({ emotion, size = 64, className, lite = false, label, gaze = false }: GrokBallProps) {
  const holderRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GrokBallEngine | null>(null);
  const visibleRef = useRef(true);

  useEffect(() => {
    const holder = holderRef.current;
    if (!holder) return;
    const engine = GrokBallLib.create(holder, { emotion, lite, label });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
    // 仅在挂载时创建一次引擎；后续 emotion 变化走下方 effect
  }, []);

  // 离屏小球退出共享 rAF 时钟：长会话里几十条消息各挂一个球，全部常驻动画会拖垮滚动。
  // setActive(false) 时引擎会渲染静态姿态，可见后自动恢复动效，不改变「小球一直在动」的观感。
  useEffect(() => {
    const holder = holderRef.current;
    if (!holder || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = Boolean(entries[0]?.isIntersecting);
        visibleRef.current = visible;
        engineRef.current?.setActive(visible);
      },
      // 提前一个身位激活，滚入视野时已经在动，不会看到「刚启动」的一帧。
      { rootMargin: '120px' }
    );
    observer.observe(holder);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    engineRef.current?.setEmotion(emotion);
  }, [emotion]);

  useEffect(() => {
    if (!gaze) return;
    const holder = holderRef.current;
    if (!holder) return;

    // mousemove 触发极密集，逐次 getBoundingClientRect 会强制同步布局；这里只在滚动/缩放时刷新缓存。
    let rect = holder.getBoundingClientRect();
    const refreshRect = () => { rect = holder.getBoundingClientRect(); };
    const onMove = (event: MouseEvent) => {
      if (!visibleRef.current) return;
      const nx = (event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
      const ny = (event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
      // 引擎内部会收敛到 [-1,1] 并换算成眼环偏移
      engineRef.current?.setGaze(nx, ny);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('resize', refreshRect);
    window.addEventListener('scroll', refreshRect, { passive: true, capture: true });
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('resize', refreshRect);
      window.removeEventListener('scroll', refreshRect, { capture: true });
      engineRef.current?.clearGaze();
    };
  }, [gaze]);

  return (
    <div
      ref={holderRef}
      className={className}
      style={{ width: size, height: size, lineHeight: 0, flexShrink: 0 }}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
