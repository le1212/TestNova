/** 缺陷环境枚举（OS / 浏览器 / 设备）与历史值兼容处理。 */

export type DefectEnvironmentOption = { value: string; label: string };

export const OS_OPTIONS: DefectEnvironmentOption[] = [
  { value: 'windows_11', label: 'Windows 11' },
  { value: 'windows_10', label: 'Windows 10' },
  { value: 'macos', label: 'macOS' },
  { value: 'ubuntu', label: 'Ubuntu' },
  { value: 'ios', label: 'iOS' },
  { value: 'android', label: 'Android' },
];

export const BROWSER_OPTIONS: DefectEnvironmentOption[] = [
  { value: 'chrome', label: 'Chrome' },
  { value: 'edge', label: 'Microsoft Edge' },
  { value: 'firefox', label: 'Firefox' },
  { value: 'safari', label: 'Safari' },
  { value: 'wechat_webview', label: '微信内置浏览器' },
  { value: 'desktop_client', label: '桌面客户端' },
];

export const DEVICE_OPTIONS: DefectEnvironmentOption[] = [
  { value: 'desktop', label: '桌面端' },
  { value: 'iphone', label: 'iPhone' },
  { value: 'android_phone', label: 'Android 手机' },
  { value: 'ipad', label: 'iPad' },
  { value: 'android_tablet', label: 'Android 平板' },
  { value: 'other', label: '其他设备' },
];

const ENVIRONMENT_OPTIONS = { os: OS_OPTIONS, browser: BROWSER_OPTIONS, device: DEVICE_OPTIONS };

/** 历史值不在枚举内时补一个「历史值」选项，避免编辑旧数据时被清空。 */
export function withLegacyOption(options: DefectEnvironmentOption[], current?: unknown): DefectEnvironmentOption[] {
  const value = String(current || '').trim();
  if (!value || options.some((option) => option.value === value)) return options;
  return [{ value, label: `${value} (历史值)` }, ...options];
}

export function environmentLabel(field: 'os' | 'browser' | 'device', value?: unknown): string {
  const text = String(value || '').trim();
  return ENVIRONMENT_OPTIONS[field].find((option) => option.value === text)?.label || text || '未填写';
}
